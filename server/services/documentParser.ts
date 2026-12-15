import ExcelJS from 'exceljs';
import mammoth from 'mammoth';
import { simpleParser } from 'mailparser';
import path from 'node:path';
import {
  BLUEPRINT_LIMITS,
  type ChunkLocator,
  type DocumentSourceType,
  type SourceMetadata,
  type StructuredRow,
  type StructuredRowValue,
} from '../../shared/types.ts';

export class DocumentParseError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly retryable: boolean;

  constructor(status: number, code: string, message: string, retryable = false) {
    super(message);
    this.name = 'DocumentParseError';
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }
}

export interface ParsedChunkDraft {
  chunkIndex: number;
  text: string;
  locator: ChunkLocator;
  structuredRows: StructuredRow[];
}

export interface ParsedDocumentResult {
  sourceType: DocumentSourceType;
  inferredTitle: string;
  chunks: ParsedChunkDraft[];
  sourceMetadata: SourceMetadata;
}

const TARGET_MIN_WORDS = 300;
const TARGET_MAX_WORDS = 520;
const OVERLAP_WORDS = 45;

/** Sanitizes extracted text to safe plain text without executable HTML/script payloads or control bytes. */
export function sanitizePlainText(input: string): string {
  return input
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    // Strip HTML script/style blocks if any slipped through email/HTML
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    // Strip ASCII control characters except tab and newline
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function detectSourceType(fileName: string, mimeType = ''): DocumentSourceType {
  const ext = path.extname(fileName).toLowerCase();
  if (ext === '.pdf' || mimeType === 'application/pdf') return 'PDF';
  if (
    ext === '.docx' ||
    mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    return 'DOCX';
  }
  if (
    ext === '.xlsx' ||
    mimeType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  ) {
    return 'XLSX';
  }
  if (ext === '.eml' || mimeType === 'message/rfc822') return 'EML';
  if (ext === '.txt' || mimeType === 'text/plain') return 'TXT';
  if (ext === '.json' || mimeType === 'application/json') return 'JSON_CONNECTOR';

  throw new DocumentParseError(
    400,
    'UNSUPPORTED_FILE_TYPE',
    'Unsupported file format. Upload PDF, DOCX, XLSX, EML, or TXT files (or import JSON via Internal System Connectors).'
  );
}

export function inferTitleFromFileName(fileName: string): string {
  const base = path.basename(fileName, path.extname(fileName));
  const cleaned = base
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, BLUEPRINT_LIMITS.DOC_TITLE_MAX) || 'Untitled Document';
}

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

function splitLongParagraph(paragraph: string, maxWords: number, overlapWords: number): string[] {
  const words = paragraph.split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) return [paragraph];
  const segments: string[] = [];
  let start = 0;
  while (start < words.length) {
    const end = Math.min(start + maxWords, words.length);
    segments.push(words.slice(start, end).join(' '));
    if (end >= words.length) break;
    start = Math.max(0, end - overlapWords);
  }
  return segments;
}

interface TextUnit {
  text: string;
  section?: string;
  paragraphIndex: number;
  lineStart?: number;
  lineEnd?: number;
}

function chunkTextUnits(
  units: TextUnit[],
  makeLocator: (unitSlice: TextUnit[], chunkOrdinal: number) => ChunkLocator
): ParsedChunkDraft[] {
  const chunks: ParsedChunkDraft[] = [];
  let currentUnits: TextUnit[] = [];
  let currentWords = 0;

  const flush = () => {
    if (currentUnits.length === 0) return;
    const text = currentUnits
      .map((u) => u.text)
      .join('\n\n')
      .trim();
    if (!text) {
      currentUnits = [];
      currentWords = 0;
      return;
    }
    if (text.length > BLUEPRINT_LIMITS.MAX_CHUNK_TEXT_LENGTH) {
      throw new DocumentParseError(
        400,
        'CHUNK_TOO_LARGE',
        'A section of this document exceeds the maximum chunk text length. Please split the source into smaller sections.'
      );
    }
    chunks.push({
      chunkIndex: chunks.length,
      text,
      locator: makeLocator(currentUnits, chunks.length),
      structuredRows: [],
    });
  };

  for (const unit of units) {
    const unitWords = countWords(unit.text);
    if (unitWords === 0) continue;

    // If a single paragraph is very long, split it cleanly with word overlap
    if (unitWords > TARGET_MAX_WORDS) {
      if (currentUnits.length > 0) {
        flush();
        currentUnits = [];
        currentWords = 0;
      }
      const pieces = splitLongParagraph(unit.text, TARGET_MAX_WORDS, OVERLAP_WORDS);
      for (const piece of pieces) {
        const subUnit: TextUnit = { ...unit, text: piece };
        chunks.push({
          chunkIndex: chunks.length,
          text: piece.slice(0, BLUEPRINT_LIMITS.MAX_CHUNK_TEXT_LENGTH),
          locator: makeLocator([subUnit], chunks.length),
          structuredRows: [],
        });
      }
      continue;
    }

    const sectionChanged =
      currentUnits.length > 0 &&
      unit.section &&
      currentUnits[currentUnits.length - 1].section &&
      unit.section !== currentUnits[currentUnits.length - 1].section &&
      currentWords >= Math.floor(TARGET_MIN_WORDS * 0.4);

    if (
      currentUnits.length > 0 &&
      (currentWords + unitWords > TARGET_MAX_WORDS || sectionChanged)
    ) {
      const prevTail = currentUnits[currentUnits.length - 1];
      flush();

      // Modest prose overlap when continuing within the same section
      if (!sectionChanged && prevTail) {
        const prevWords = prevTail.text.split(/\s+/).filter(Boolean);
        if (prevWords.length > 10) {
          const tailExcerpt = prevWords.slice(-Math.min(OVERLAP_WORDS, prevWords.length)).join(' ');
          currentUnits = [{ ...prevTail, text: tailExcerpt }, unit];
          currentWords = countWords(tailExcerpt) + unitWords;
          continue;
        }
      }
      currentUnits = [unit];
      currentWords = unitWords;
    } else {
      currentUnits.push(unit);
      currentWords += unitWords;
    }
  }

  flush();
  return chunks;
}

function enforceChunkBounds(chunks: ParsedChunkDraft[]): ParsedChunkDraft[] {
  if (chunks.length === 0) {
    throw new DocumentParseError(
      400,
      'EMPTY_DOCUMENT',
      'No readable text or structured records could be extracted from this file.'
    );
  }
  if (chunks.length > BLUEPRINT_LIMITS.MAX_CHUNKS_PER_FILE) {
    throw new DocumentParseError(
      400,
      'MAX_CHUNKS_EXCEEDED',
      `This file produces ${chunks.length} chunks, which exceeds the maximum of ${BLUEPRINT_LIMITS.MAX_CHUNKS_PER_FILE} chunks per file. Split the document into smaller files rather than truncating content.`
    );
  }
  return chunks.map((chunk, idx) => ({
    ...chunk,
    chunkIndex: idx,
  }));
}

function isPasswordProtectedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = 'name' in err ? String((err as { name?: unknown }).name ?? '') : '';
  const msg = err instanceof Error ? err.message : String(err);
  return /password|encrypted|passwordexception|cipher/i.test(`${name} ${msg}`);
}

async function parsePdfBuffer(
  buffer: Buffer,
  fileName: string,
  mimeType: string
): Promise<ParsedDocumentResult> {
  // Dynamically import pdfjs-dist legacy ESM build for Node 22 compatibility
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const uint8 = new Uint8Array(buffer);

  const loadingTask = pdfjs.getDocument({
    data: uint8,
    useSystemFonts: true,
    disableFontFace: true,
    verbosity: 0,
  });

  let pdfDoc: Awaited<typeof loadingTask.promise>;
  try {
    pdfDoc = await loadingTask.promise;
  } catch (err) {
    if (isPasswordProtectedError(err)) {
      throw new DocumentParseError(
        422,
        'PASSWORD_PROTECTED',
        'This PDF is password-protected or encrypted. Remove password protection and upload an unlocked copy.'
      );
    }
    throw new DocumentParseError(
      400,
      'CORRUPT_PDF',
      `Unable to read PDF structure (${err instanceof Error ? err.message.slice(0, 120) : 'invalid PDF'}).`
    );
  }

  const pageCount = pdfDoc.numPages;
  const allChunks: ParsedChunkDraft[] = [];
  let totalNonWhitespaceChars = 0;

  try {
    for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
      const page = await pdfDoc.getPage(pageNum);
      const textContent = await page.getTextContent();

      // Reconstruct readable lines by grouping text items using their vertical Y position
      const lines: string[] = [];
      let currentLine = '';
      let lastY: number | null = null;

      for (const item of textContent.items) {
        if (!('str' in item)) continue;
        const str = item.str;
        const transform = Array.isArray(item.transform) ? item.transform : [];
        const y: number | null =
          typeof transform[5] === 'number' ? Math.round(transform[5]) : lastY;

        if (lastY !== null && y !== null && Math.abs(y - lastY) > 4) {
          if (currentLine.trim()) lines.push(currentLine.trim());
          currentLine = str;
        } else {
          currentLine +=
            currentLine && str && !currentLine.endsWith(' ') && !str.startsWith(' ')
              ? ` ${str}`
              : str;
        }
        if (y !== null) lastY = y;
      }
      if (currentLine.trim()) lines.push(currentLine.trim());

      const pageText = sanitizePlainText(lines.join('\n'));
      totalNonWhitespaceChars += pageText.replace(/\s+/g, '').length;
      if (!pageText) continue;

      const paragraphs = pageText
        .split(/\n{2,}/)
        .map((p) => p.trim())
        .filter(Boolean);

      const units: TextUnit[] = paragraphs.map((text, idx) => ({
        text,
        paragraphIndex: idx + 1,
      }));

      const pageChunks = chunkTextUnits(units, (slice) => {
        const pStart = slice[0]?.paragraphIndex ?? 1;
        const pEnd = slice[slice.length - 1]?.paragraphIndex ?? pStart;
        return {
          type: 'PDF',
          label: `Page ${pageNum}`,
          page: pageNum,
          paragraphStart: pStart,
          paragraphEnd: pEnd,
        };
      });

      allChunks.push(...pageChunks);
    }
  } finally {
    await loadingTask.destroy();
  }

  if (totalNonWhitespaceChars < 10) {
    throw new DocumentParseError(
      422,
      'OCR_REQUIRED',
      'This PDF contains no extractable text layer (likely a scanned image PDF). OCR is not enabled on the free tier—please upload a text-searchable PDF, DOCX, or TXT version.'
    );
  }

  return {
    sourceType: 'PDF',
    inferredTitle: inferTitleFromFileName(fileName),
    chunks: enforceChunkBounds(allChunks),
    sourceMetadata: {
      sizeBytes: buffer.length,
      mimeType: mimeType || 'application/pdf',
      pageCount,
    },
  };
}

async function parseDocxBuffer(
  buffer: Buffer,
  fileName: string,
  mimeType: string
): Promise<ParsedDocumentResult> {
  let html = '';
  try {
    const result = await mammoth.convertToHtml({ buffer });
    html = result.value || '';
  } catch (err) {
    if (isPasswordProtectedError(err)) {
      throw new DocumentParseError(
        422,
        'PASSWORD_PROTECTED',
        'This DOCX document is password-protected or encrypted. Remove encryption and upload an unlocked copy.'
      );
    }
    throw new DocumentParseError(
      400,
      'CORRUPT_DOCX',
      `Unable to read DOCX file (${err instanceof Error ? err.message.slice(0, 120) : 'invalid archive'}).`
    );
  }

  // Extract heading hierarchy and paragraph blocks from mammoth's semantic HTML output
  const blockRegex = /<(h[1-6]|p|li|tr)[^>]*>([\s\S]*?)<\/\1>/gi;
  const units: TextUnit[] = [];
  let currentHeading = 'Overview';
  let inferredTitle = inferTitleFromFileName(fileName);
  let titleCaptured = false;
  let paragraphCounter = 0;

  let match: RegExpExecArray | null;
  while ((match = blockRegex.exec(html)) !== null) {
    const tag = match[1].toLowerCase();
    const clean = sanitizePlainText(
      match[2]
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&nbsp;/g, ' ')
    );
    if (!clean) continue;

    if (tag.startsWith('h')) {
      currentHeading = clean.slice(0, 100);
      if (tag === 'h1' && !titleCaptured && clean.length >= 3) {
        inferredTitle = clean.slice(0, BLUEPRINT_LIMITS.DOC_TITLE_MAX);
        titleCaptured = true;
      }
      paragraphCounter += 1;
      units.push({
        text: `[Section: ${currentHeading}]`,
        section: currentHeading,
        paragraphIndex: paragraphCounter,
      });
    } else {
      paragraphCounter += 1;
      units.push({
        text: clean,
        section: currentHeading,
        paragraphIndex: paragraphCounter,
      });
    }
  }

  // Fallback to raw text extraction if HTML structure had no standard tags
  if (units.length === 0) {
    const rawResult = await mammoth.extractRawText({ buffer });
    const clean = sanitizePlainText(rawResult.value || '');
    if (clean) {
      clean.split(/\n{2,}/).forEach((para, idx) => {
        if (para.trim()) {
          units.push({
            text: para.trim(),
            section: 'Document Body',
            paragraphIndex: idx + 1,
          });
        }
      });
    }
  }

  const chunks = chunkTextUnits(units, (slice) => {
    const section = slice[0]?.section || 'Document Body';
    const pStart = slice[0]?.paragraphIndex ?? 1;
    const pEnd = slice[slice.length - 1]?.paragraphIndex ?? pStart;
    return {
      type: 'DOCX',
      label: `${section} (Paragraph ${pStart === pEnd ? pStart : `${pStart}-${pEnd}`})`,
      section,
      paragraphStart: pStart,
      paragraphEnd: pEnd,
    };
  });

  return {
    sourceType: 'DOCX',
    inferredTitle,
    chunks: enforceChunkBounds(chunks),
    sourceMetadata: {
      sizeBytes: buffer.length,
      mimeType:
        mimeType || 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    },
  };
}

function extractSafeCellValue(cell: ExcelJS.Cell): StructuredRowValue {
  const val = cell.value;
  if (val === null || val === undefined) return null;
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : null;
  }
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') return sanitizePlainText(val);
  if (val instanceof Date) return val.toISOString().slice(0, 10);

  if (typeof val === 'object') {
    // Formula cell: read cached result ONLY (never execute formulas or macros)
    if ('result' in val) {
      const res = (val as { result?: unknown }).result;
      if (typeof res === 'number' && Number.isFinite(res)) return res;
      if (typeof res === 'boolean') return res;
      if (typeof res === 'string') return sanitizePlainText(res);
      if (res instanceof Date) return res.toISOString().slice(0, 10);
      return null;
    }
    // Rich text cell
    if ('richText' in val && Array.isArray((val as { richText?: unknown[] }).richText)) {
      const parts = (val as { richText: Array<{ text?: string }> }).richText
        .map((r) => r.text ?? '')
        .join('');
      return sanitizePlainText(parts);
    }
    // Hyperlink cell
    if ('text' in val && typeof (val as { text?: unknown }).text === 'string') {
      return sanitizePlainText((val as { text: string }).text);
    }
  }
  return sanitizePlainText(String(val));
}

function columnNumberToLetter(col: number): string {
  let n = col;
  let result = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    result = String.fromCharCode(65 + rem) + result;
    n = Math.floor((n - 1) / 26);
  }
  return result || 'A';
}

async function parseXlsxBuffer(
  buffer: Buffer,
  fileName: string,
  mimeType: string
): Promise<ParsedDocumentResult> {
  const workbook = new ExcelJS.Workbook();
  try {
    // exceljs expects Uint8Array/Buffer compatible input
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch (err) {
    if (isPasswordProtectedError(err)) {
      throw new DocumentParseError(
        422,
        'PASSWORD_PROTECTED',
        'This XLSX workbook is password-protected or encrypted. Remove workbook encryption and upload an unlocked copy.'
      );
    }
    throw new DocumentParseError(
      400,
      'CORRUPT_XLSX',
      `Unable to read XLSX spreadsheet (${err instanceof Error ? err.message.slice(0, 120) : 'invalid workbook'}).`
    );
  }

  const sheetNames: string[] = [];
  const allChunks: ParsedChunkDraft[] = [];
  const ROWS_PER_CHUNK = 25;

  for (const worksheet of workbook.worksheets) {
    const sheetName = sanitizePlainText(worksheet.name) || 'Sheet1';
    sheetNames.push(sheetName);

    // Find first non-empty row as header row
    let headerRowNumber = 0;
    const headers: Array<{ colIndex: number; colLetter: string; name: string }> = [];

    worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      if (headerRowNumber !== 0) return;
      const candidateHeaders: Array<{ colIndex: number; colLetter: string; name: string }> = [];
      row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
        const val = extractSafeCellValue(cell);
        if (val !== null && String(val).trim() !== '') {
          candidateHeaders.push({
            colIndex: colNumber,
            colLetter: columnNumberToLetter(colNumber),
            name: String(val).trim().slice(0, 60),
          });
        }
      });
      if (candidateHeaders.length > 0) {
        headerRowNumber = rowNumber;
        headers.push(...candidateHeaders);
      }
    });

    if (headerRowNumber === 0 || headers.length === 0) continue;

    interface ExtractedDataRow {
      rowNumber: number;
      record: StructuredRow;
      summaryLine: string;
    }
    const dataRows: ExtractedDataRow[] = [];

    worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      if (rowNumber <= headerRowNumber) return;
      const record: StructuredRow = { _rowNumber: rowNumber };
      const parts: string[] = [];
      let hasValue = false;

      for (const h of headers) {
        const cell = row.getCell(h.colIndex);
        const val = extractSafeCellValue(cell);
        record[h.name] = val;
        if (val !== null && val !== '') {
          hasValue = true;
          parts.push(`${h.name} (${h.colLetter}${rowNumber}): ${val}`);
        }
      }

      if (hasValue) {
        dataRows.push({
          rowNumber,
          record,
          summaryLine: `Row ${rowNumber}: ${parts.join(' | ')}`,
        });
      }
    });

    const columnLabels = headers.map((h) => `${h.colLetter}:${h.name}`);
    const headerSummary = `Sheet: ${sheetName}\nColumns: ${headers.map((h) => `${h.name} (${h.colLetter})`).join(', ')}`;

    for (let i = 0; i < dataRows.length; i += ROWS_PER_CHUNK) {
      const slice = dataRows.slice(i, i + ROWS_PER_CHUNK);
      const rowStart = slice[0].rowNumber;
      const rowEnd = slice[slice.length - 1].rowNumber;
      const text = `${headerSummary}\n${slice.map((r) => r.summaryLine).join('\n')}`.slice(
        0,
        BLUEPRINT_LIMITS.MAX_CHUNK_TEXT_LENGTH
      );

      allChunks.push({
        chunkIndex: allChunks.length,
        text,
        locator: {
          type: 'XLSX',
          label: `Sheet "${sheetName}", Rows ${rowStart}-${rowEnd}`,
          sheet: sheetName,
          rowStart,
          rowEnd,
          columns: columnLabels.slice(0, 20),
        },
        structuredRows: slice.map((r) => r.record),
      });
    }
  }

  return {
    sourceType: 'XLSX',
    inferredTitle: inferTitleFromFileName(fileName),
    chunks: enforceChunkBounds(allChunks),
    sourceMetadata: {
      sizeBytes: buffer.length,
      mimeType:
        mimeType || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      sheetNames,
    },
  };
}

async function parseEmlBuffer(
  buffer: Buffer,
  fileName: string,
  mimeType: string
): Promise<ParsedDocumentResult> {
  let parsed: Awaited<ReturnType<typeof simpleParser>>;
  try {
    parsed = await simpleParser(buffer);
  } catch (err) {
    throw new DocumentParseError(
      400,
      'CORRUPT_EML',
      `Unable to parse EML email message (${err instanceof Error ? err.message.slice(0, 120) : 'invalid RFC822 message'}).`
    );
  }

  const subject = sanitizePlainText(parsed.subject || '') || inferTitleFromFileName(fileName);
  const firstFrom = parsed.from?.value?.[0];
  const rawSender = firstFrom
    ? firstFrom.name && firstFrom.address
      ? `${firstFrom.name} (${firstFrom.address})`
      : firstFrom.address || firstFrom.name || 'Unknown Sender'
    : parsed.from?.text || 'Unknown Sender';
  const sender = sanitizePlainText(rawSender).slice(0, 160);
  const sentDate = parsed.date ? parsed.date.toISOString().slice(0, 10) : '';

  const rawBody =
    typeof parsed.text === 'string' && parsed.text.trim()
      ? parsed.text
      : typeof parsed.html === 'string'
        ? parsed.html
        : '';

  const cleanBody = sanitizePlainText(rawBody);
  if (!cleanBody) {
    throw new DocumentParseError(
      400,
      'EMPTY_EML',
      'Email file contains no readable plain-text or HTML body.'
    );
  }

  const headerPrefix = `Subject: ${subject}\nFrom: ${sender}${sentDate ? `\nDate: ${sentDate}` : ''}`;
  const paragraphs = cleanBody
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  const units: TextUnit[] = [
    { text: headerPrefix, section: subject, paragraphIndex: 0 },
    ...paragraphs.map((text, idx) => ({
      text,
      section: subject,
      paragraphIndex: idx + 1,
    })),
  ];

  const chunks = chunkTextUnits(units, (slice) => {
    const pStart = slice[0]?.paragraphIndex ?? 0;
    const pEnd = slice[slice.length - 1]?.paragraphIndex ?? pStart;
    return {
      type: 'EML',
      label: `Email: "${subject.slice(0, 60)}" (${sender.slice(0, 40)}${sentDate ? `, ${sentDate}` : ''})`,
      subject: subject.slice(0, 140),
      sender,
      sentDate,
      paragraphStart: pStart,
      paragraphEnd: pEnd,
    };
  });

  return {
    sourceType: 'EML',
    inferredTitle: subject.slice(0, BLUEPRINT_LIMITS.DOC_TITLE_MAX),
    chunks: enforceChunkBounds(chunks),
    sourceMetadata: {
      sizeBytes: buffer.length,
      mimeType: mimeType || 'message/rfc822',
      sender,
      subject: subject.slice(0, 140),
      sentDate,
    },
  };
}

function parseTxtBuffer(
  buffer: Buffer,
  fileName: string,
  mimeType: string
): ParsedDocumentResult {
  const raw = buffer.toString('utf8');
  const normalized = sanitizePlainText(raw);
  if (!normalized) {
    throw new DocumentParseError(400, 'EMPTY_TXT', 'Text file is empty.');
  }

  const lines = normalized.split('\n');
  const units: TextUnit[] = [];
  let blockLines: string[] = [];
  let blockStart = 1;
  let paraIdx = 0;

  const pushBlock = (endLine: number) => {
    const joined = blockLines.join('\n').trim();
    if (!joined) {
      blockLines = [];
      return;
    }
    paraIdx += 1;
    units.push({
      text: joined,
      paragraphIndex: paraIdx,
      lineStart: blockStart,
      lineEnd: endLine,
    });
    blockLines = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1;
    if (lines[i].trim() === '') {
      if (blockLines.length > 0) {
        pushBlock(lineNum - 1);
      }
      blockStart = lineNum + 1;
    } else {
      if (blockLines.length === 0) blockStart = lineNum;
      blockLines.push(lines[i]);
    }
  }
  if (blockLines.length > 0) {
    pushBlock(lines.length);
  }

  const chunks = chunkTextUnits(units, (slice) => {
    const lineStart = slice[0]?.lineStart ?? 1;
    const lineEnd = slice[slice.length - 1]?.lineEnd ?? lineStart;
    return {
      type: 'TXT',
      label: `Lines ${lineStart}-${lineEnd}`,
      lineStart,
      lineEnd,
    };
  });

  return {
    sourceType: 'TXT',
    inferredTitle: inferTitleFromFileName(fileName),
    chunks: enforceChunkBounds(chunks),
    sourceMetadata: {
      sizeBytes: buffer.length,
      mimeType: mimeType || 'text/plain',
    },
  };
}

export interface JsonConnectorInputRecord {
  recordId: string;
  [key: string]: unknown;
}

/**
 * Parses validated structured JSON connector records into schema-preserving chunks
 * with exact systemName + recordId locators and typed structuredRows for Phase 3 arithmetic.
 */
export function parseStructuredJsonRecords(input: {
  systemName: string;
  connectorId: string;
  fileName: string;
  records: JsonConnectorInputRecord[];
  isSyntheticDemo: boolean;
  rawSizeBytes: number;
}): ParsedDocumentResult {
  if (!Array.isArray(input.records) || input.records.length === 0) {
    throw new DocumentParseError(
      400,
      'EMPTY_CONNECTOR_PAYLOAD',
      'Connector payload contained zero records.'
    );
  }

  const RECORDS_PER_CHUNK = 12;
  const chunks: ParsedChunkDraft[] = [];

  for (let i = 0; i < input.records.length; i += RECORDS_PER_CHUNK) {
    const slice = input.records.slice(i, i + RECORDS_PER_CHUNK);
    const structuredRows: StructuredRow[] = [];
    const lines: string[] = [
      `System: ${sanitizePlainText(input.systemName)}`,
      ...(input.isSyntheticDemo
        ? ['Notice: Synthetic Nova Technologies demonstration system records.']
        : []),
    ];

    const recordIds: string[] = [];

    for (const rawRec of slice) {
      const recId = sanitizePlainText(String(rawRec.recordId || `rec_${i}`)).slice(0, 64);
      recordIds.push(recId);

      const cleanRow: StructuredRow = {};
      const fieldPairs: string[] = [];
      for (const [key, val] of Object.entries(rawRec)) {
        const cleanKey = sanitizePlainText(key).slice(0, 50);
        if (!cleanKey) continue;
        let typedVal: StructuredRowValue = null;
        if (typeof val === 'number' && Number.isFinite(val)) {
          typedVal = val;
        } else if (typeof val === 'boolean') {
          typedVal = val;
        } else if (val !== null && val !== undefined) {
          typedVal = sanitizePlainText(
            typeof val === 'object' ? JSON.stringify(val) : String(val)
          ).slice(0, 240);
        }
        cleanRow[cleanKey] = typedVal;
        fieldPairs.push(`${cleanKey}: ${typedVal ?? 'N/A'}`);
      }
      structuredRows.push(cleanRow);
      lines.push(`Record [${recId}]: ${fieldPairs.join(' | ')}`);
    }

    const firstId = recordIds[0] || 'record';
    const lastId = recordIds[recordIds.length - 1] || firstId;
    const rangeLabel = firstId === lastId ? firstId : `${firstId} .. ${lastId}`;

    chunks.push({
      chunkIndex: chunks.length,
      text: lines.join('\n').slice(0, BLUEPRINT_LIMITS.MAX_CHUNK_TEXT_LENGTH),
      locator: {
        type: 'JSON_CONNECTOR',
        label: `${input.systemName} — Records ${rangeLabel}`,
        systemName: sanitizePlainText(input.systemName).slice(0, 100),
        recordId: rangeLabel.slice(0, 120),
      },
      structuredRows,
    });
  }

  return {
    sourceType: 'JSON_CONNECTOR',
    inferredTitle: sanitizePlainText(input.systemName).slice(0, BLUEPRINT_LIMITS.DOC_TITLE_MAX),
    chunks: enforceChunkBounds(chunks),
    sourceMetadata: {
      sizeBytes: input.rawSizeBytes,
      mimeType: 'application/json',
      connectorId: input.connectorId,
      connectorName: input.systemName,
      recordCount: input.records.length,
      isSyntheticDemo: input.isSyntheticDemo,
      lastSyncedAt: new Date().toISOString(),
    },
  };
}

/**
 * Main file parsing entrypoint enforcing size, type, non-empty text, and chunk bounds.
 */
export async function parseUploadedDocument(
  buffer: Buffer,
  fileName: string,
  mimeType = ''
): Promise<ParsedDocumentResult> {
  if (!buffer || buffer.length === 0) {
    throw new DocumentParseError(400, 'EMPTY_FILE', 'Uploaded file is empty.');
  }
  if (buffer.length > BLUEPRINT_LIMITS.MAX_FILE_BYTES) {
    throw new DocumentParseError(
      400,
      'FILE_TOO_LARGE',
      'File exceeds the maximum allowed size of 5 MB.'
    );
  }

  const sourceType = detectSourceType(fileName, mimeType);
  if (sourceType === 'JSON_CONNECTOR') {
    throw new DocumentParseError(
      400,
      'USE_CONNECTOR_IMPORT',
      'Structured JSON records must be imported via Internal System Connectors.'
    );
  }

  switch (sourceType) {
    case 'PDF':
      return parsePdfBuffer(buffer, fileName, mimeType);
    case 'DOCX':
      return parseDocxBuffer(buffer, fileName, mimeType);
    case 'XLSX':
      return parseXlsxBuffer(buffer, fileName, mimeType);
    case 'EML':
      return parseEmlBuffer(buffer, fileName, mimeType);
    case 'TXT':
      return parseTxtBuffer(buffer, fileName, mimeType);
    default:
      throw new DocumentParseError(400, 'UNSUPPORTED_FILE_TYPE', 'Unsupported file type.');
  }
}
