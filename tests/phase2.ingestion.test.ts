import dotenv from 'dotenv';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { PDFDocument } from 'pdf-lib';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BLUEPRINT_LIMITS, type KnowledgeDocument, type Member } from '../shared/types.ts';
import { validateAllowlistedConnectorUrl } from '../server/services/connectorService.ts';
import {
  DocumentParseError,
  parseStructuredJsonRecords,
  parseUploadedDocument,
} from '../server/services/documentParser.ts';
import {
  EmbeddingServiceError,
  generateEmbeddings,
} from '../server/services/embeddingService.ts';
import {
  generateSyntheticSampleFile,
  SYNTHETIC_INVENTORY_FIXTURE_RECORDS,
  SYNTHETIC_SAMPLE_CATALOG,
} from '../server/services/sampleGenerator.ts';

dotenv.config();

// ============================================================================
// In-memory Firestore test double for deterministic Express API integration tests
// ============================================================================
const store = new Map<string, Record<string, unknown>>();
let shouldFailEmbedding = false;

const TOKEN_USERS: Record<
  string,
  { uid: string; emailLower: string; emailVerified: boolean; displayName: string }
> = {
  'tok-admin': {
    uid: 'uid_admin',
    emailLower: 'kee8165.001@gmail.com',
    emailVerified: true,
    displayName: 'Alex Admin',
  },
  'tok-hr-owner': {
    uid: 'uid_hr_owner',
    emailLower: 'hr.owner@novatech.example',
    emailVerified: true,
    displayName: 'Hannah HR',
  },
  'tok-it-owner': {
    uid: 'uid_it_owner',
    emailLower: 'it.owner@novatech.example',
    emailVerified: true,
    displayName: 'Ian IT',
  },
  'tok-emp-hr': {
    uid: 'uid_emp_hr',
    emailLower: 'emp.hr@novatech.example',
    emailVerified: true,
    displayName: 'Emma HR Employee',
  },
  'tok-emp-it': {
    uid: 'uid_emp_it',
    emailLower: 'emp.it@novatech.example',
    emailVerified: true,
    displayName: 'Eli IT Employee',
  },
};

vi.mock('../server/firebaseAuth.ts', () => ({
  verifyFirebaseIdToken: vi.fn(async (token: string) => {
    const user = TOKEN_USERS[token];
    if (!user) throw new Error('Invalid token');
    return user;
  }),
}));

vi.mock('../server/firestoreRest.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/firestoreRest.ts')>();
  return {
    ...actual,
    getFirestoreDoc: vi.fn(async (_token: string, docPath: string) => {
      const clean = docPath.replace(/^\/+/, '');
      const doc = store.get(clean);
      return doc ? structuredClone(doc) : null;
    }),
    queryFirestoreCollection: vi.fn(
      async (
        _token: string,
        parentPath: string,
        collectionId: string,
        filters: Array<{ field: string; op: string; value: unknown }>
      ) => {
        const cleanParent = parentPath.replace(/^\/+|\/+$/g, '');
        const prefix = cleanParent ? `${cleanParent}/${collectionId}/` : `${collectionId}/`;
        const results: Record<string, unknown>[] = [];
        for (const [path, doc] of store.entries()) {
          if (!path.startsWith(prefix)) continue;
          const rest = path.slice(prefix.length);
          if (rest.includes('/')) continue;
          const matches = filters.every((f) => {
            if (f.op === 'EQUAL') return doc[f.field] === f.value;
            if (f.op === 'ARRAY_CONTAINS') {
              return Array.isArray(doc[f.field]) && (doc[f.field] as unknown[]).includes(f.value);
            }
            return true;
          });
          if (matches) results.push(structuredClone(doc));
        }
        return results;
      }
    ),
    commitFirestoreWrites: vi.fn(
      async (
        _token: string,
        writes: Array<{
          type: 'create' | 'update';
          path: string;
          fields: Record<string, unknown>;
          serverTimestamps?: string[];
        }>
      ) => {
        const now = new Date().toISOString();
        for (const w of writes) {
          const clean = w.path.replace(/^\/+/, '');
          const tsFields: Record<string, string> = {};
          for (const ts of w.serverTimestamps ?? []) {
            tsFields[ts] = now;
          }
          if (w.type === 'create') {
            if (store.has(clean)) {
              throw new actual.FirestoreRestError(409, 'CONFLICT', 'Already exists');
            }
            store.set(clean, structuredClone({ ...w.fields, ...tsFields }));
          } else {
            const existing = store.get(clean);
            if (!existing) {
              throw new actual.FirestoreRestError(404, 'NOT_FOUND', 'Not found');
            }
            store.set(clean, structuredClone({ ...existing, ...w.fields, ...tsFields }));
          }
        }
      }
    ),
  };
});

import express from 'express';
import { createApiRouter } from '../server/routes/api.ts';
import {
  cacheRecoveryFile,
  clearAllRecoveryFileCache,
  getPublishedRetrievableDocuments,
} from '../server/services/documentService.ts';

function seedOrgFixture() {
  store.clear();
  const now = new Date().toISOString();
  store.set('organizations/org_nova', {
    id: 'org_nova',
    name: 'Nova Technologies',
    active: true,
    createdBy: 'uid_admin',
    createdAt: now,
    updatedAt: now,
  });

  const depts = [
    { id: 'dept_hr', name: 'Human Resources' },
    { id: 'dept_it', name: 'IT Operations' },
    { id: 'dept_fin', name: 'Finance' },
  ];
  for (const d of depts) {
    store.set(`organizations/org_nova/departments/${d.id}`, {
      id: d.id,
      orgId: 'org_nova',
      name: d.name,
      description: '',
      active: true,
      createdBy: 'uid_admin',
      createdAt: now,
      updatedAt: now,
    });
  }

  const members: Member[] = [
    {
      uid: 'uid_admin',
      orgId: 'org_nova',
      verifiedEmail: 'kee8165.001@gmail.com',
      displayName: 'Alex Admin',
      role: 'ADMIN',
      departmentId: 'dept_it',
      ownerDepartmentIds: [],
      active: true,
      invitationId: '',
      createdAt: now,
      updatedAt: now,
    },
    {
      uid: 'uid_hr_owner',
      orgId: 'org_nova',
      verifiedEmail: 'hr.owner@novatech.example',
      displayName: 'Hannah HR',
      role: 'OWNER',
      departmentId: 'dept_hr',
      ownerDepartmentIds: ['dept_hr'],
      active: true,
      invitationId: 'inv_1',
      createdAt: now,
      updatedAt: now,
    },
    {
      uid: 'uid_it_owner',
      orgId: 'org_nova',
      verifiedEmail: 'it.owner@novatech.example',
      displayName: 'Ian IT',
      role: 'OWNER',
      departmentId: 'dept_it',
      ownerDepartmentIds: ['dept_it'],
      active: true,
      invitationId: 'inv_2',
      createdAt: now,
      updatedAt: now,
    },
    {
      uid: 'uid_emp_hr',
      orgId: 'org_nova',
      verifiedEmail: 'emp.hr@novatech.example',
      displayName: 'Emma HR Employee',
      role: 'EMPLOYEE',
      departmentId: 'dept_hr',
      ownerDepartmentIds: [],
      active: true,
      invitationId: 'inv_3',
      createdAt: now,
      updatedAt: now,
    },
    {
      uid: 'uid_emp_it',
      orgId: 'org_nova',
      verifiedEmail: 'emp.it@novatech.example',
      displayName: 'Eli IT Employee',
      role: 'EMPLOYEE',
      departmentId: 'dept_it',
      ownerDepartmentIds: [],
      active: true,
      invitationId: 'inv_4',
      createdAt: now,
      updatedAt: now,
    },
  ];

  for (const m of members) {
    store.set(`organizations/org_nova/members/${m.uid}`, m as unknown as Record<string, unknown>);
    store.set(`userDirectory/${m.uid}`, {
      uid: m.uid,
      orgId: 'org_nova',
      createdAt: now,
      updatedAt: now,
    });
  }
}

function deterministicTestEmbedder(texts: string[]) {
  if (shouldFailEmbedding) {
    return Promise.reject(
      new EmbeddingServiceError(429, 'GEMINI_QUOTA_EXCEEDED', 'Simulated transient quota limit', true)
    );
  }
  return Promise.resolve({
    model: 'gemini-embedding-2',
    dimensions: 768,
    vectors: texts.map((_, idx) =>
      Array.from({ length: 768 }, (__, j) => Number((((idx + 1) * (j + 1)) % 97) / 100))
    ),
  });
}

let server: http.Server;
let baseUrl: string;

async function apiJson(
  urlPath: string,
  options: { method?: string; token?: string; body?: unknown } = {}
) {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.token) headers['X-Firebase-Auth'] = options.token;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const json = (await res.json()) as Record<string, any>;
  return { status: res.status, json };
}

async function apiUpload(
  token: string,
  fileBuffer: Buffer,
  fileName: string,
  mimeType: string,
  fields: Record<string, string>
) {
  const form = new FormData();
  const blob = new Blob([new Uint8Array(fileBuffer)], { type: mimeType });
  form.append('file', blob, fileName);
  for (const [k, v] of Object.entries(fields)) {
    form.append(k, v);
  }
  const res = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    headers: { 'X-Firebase-Auth': token },
    body: form,
  });
  const json = (await res.json()) as Record<string, any>;
  return { status: res.status, json };
}

async function apiResumeWithFile(
  token: string,
  docId: string,
  fileBuffer: Buffer,
  fileName: string,
  mimeType: string
) {
  const form = new FormData();
  const blob = new Blob([new Uint8Array(fileBuffer)], { type: mimeType });
  form.append('file', blob, fileName);
  const res = await fetch(`${baseUrl}/api/documents/${encodeURIComponent(docId)}/resume`, {
    method: 'POST',
    headers: { 'X-Firebase-Auth': token },
    body: form,
  });
  const json = (await res.json()) as Record<string, any>;
  return { status: res.status, json };
}

beforeAll(async () => {
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use(
    '/api',
    createApiRouter({
      embedTexts: deterministicTestEmbedder,
    })
  );
  server = app.listen(0);
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  shouldFailEmbedding = false;
  clearAllRecoveryFileCache();
  seedOrgFixture();
});

// ============================================================================
// 1. Real Binary Document Parsing & Sample File Generation (NO MOCKS)
// ============================================================================
describe('Phase 2 Real Document Parsers & Synthetic Sample Generator', () => {
  it('generates and parses genuine PDF, DOCX, XLSX, EML, TXT, and JSON files with exact locators', async () => {
    expect(SYNTHETIC_SAMPLE_CATALOG.length).toBe(8);

    // Real PDF parsing with page number locator
    const pdfSample = await generateSyntheticSampleFile('employee-handbook');
    expect(pdfSample).not.toBeNull();
    const parsedPdf = await parseUploadedDocument(
      pdfSample!.buffer,
      pdfSample!.info.fileName,
      pdfSample!.contentType
    );
    expect(parsedPdf.sourceType).toBe('PDF');
    expect(parsedPdf.sourceMetadata.pageCount).toBe(2);
    expect(parsedPdf.chunks.length).toBeGreaterThanOrEqual(2);
    expect(parsedPdf.chunks[0].locator.page).toBe(1);
    expect(parsedPdf.chunks[0].text).toContain('Core collaboration hours');

    // Real DOCX parsing with heading & paragraph locators
    const docxSample = await generateSyntheticSampleFile('it-software-access-guide');
    const parsedDocx = await parseUploadedDocument(
      docxSample!.buffer,
      docxSample!.info.fileName,
      docxSample!.contentType
    );
    expect(parsedDocx.sourceType).toBe('DOCX');
    expect(parsedDocx.chunks[0].locator.section).toBeTruthy();
    expect(parsedDocx.chunks.map((c) => c.text).join('\n')).toContain('FIDO2 USB-C');

    // Real XLSX parsing preserving sheet names, column headers, row numbers, and typed numeric rows
    const xlsxSample = await generateSyntheticSampleFile('project-budget-2026');
    const parsedXlsx = await parseUploadedDocument(
      xlsxSample!.buffer,
      xlsxSample!.info.fileName,
      xlsxSample!.contentType
    );
    expect(parsedXlsx.sourceType).toBe('XLSX');
    expect(parsedXlsx.sourceMetadata.sheetNames).toContain('2026_Department_Budgets');
    expect(parsedXlsx.chunks[0].locator.sheet).toBe('2026_Department_Budgets');
    expect(parsedXlsx.chunks[0].locator.rowStart).toBe(2);
    expect(parsedXlsx.chunks[0].structuredRows.length).toBe(6);
    expect(parsedXlsx.chunks[0].structuredRows[0].AllocatedBudgetUSD).toBe(45000);
    expect(typeof parsedXlsx.chunks[0].structuredRows[0].AllocatedBudgetUSD).toBe('number');

    // Real EML parsing preserving sender, subject, date, plain text
    const emlSample = await generateSyntheticSampleFile('hr-benefits-announcement');
    const parsedEml = await parseUploadedDocument(
      emlSample!.buffer,
      emlSample!.info.fileName,
      emlSample!.contentType
    );
    expect(parsedEml.sourceType).toBe('EML');
    expect(parsedEml.chunks[0].locator.subject).toContain('Wellness');
    expect(parsedEml.chunks[0].locator.sender).toContain('novatech-demo.invalid');
    expect(parsedEml.chunks[0].text).toContain('$1,200 USD');

    // Real TXT parsing with line numbers
    const txtBuf = Buffer.from('Line one policy note.\n\nLine three details.', 'utf8');
    const parsedTxt = await parseUploadedDocument(txtBuf, 'notes.txt', 'text/plain');
    expect(parsedTxt.sourceType).toBe('TXT');
    expect(parsedTxt.chunks[0].locator.lineStart).toBe(1);
    expect(parsedTxt.chunks[0].locator.lineEnd).toBe(3);

    // Real JSON structured connector parsing
    const parsedJson = parseStructuredJsonRecords({
      systemName: 'Nova Inventory',
      connectorId: 'conn_nova_inventory',
      fileName: 'NovaTech_Internal_Inventory.json',
      records: SYNTHETIC_INVENTORY_FIXTURE_RECORDS,
      isSyntheticDemo: true,
      rawSizeBytes: 2048,
    });
    expect(parsedJson.sourceType).toBe('JSON_CONNECTOR');
    expect(parsedJson.chunks[0].locator.recordId).toContain('INV-1001');
    expect(parsedJson.chunks[0].structuredRows[0].unitCostUsd).toBe(2450);
  });

  it('rejects scanned / image-only PDFs with explicit OCR_REQUIRED error', async () => {
    const emptyPdf = await PDFDocument.create();
    emptyPdf.addPage([612, 792]); // blank page with zero text layer
    const bytes = Buffer.from(await emptyPdf.save());

    await expect(parseUploadedDocument(bytes, 'scanned_scan.pdf', 'application/pdf')).rejects.toMatchObject(
      {
        code: 'OCR_REQUIRED',
      }
    );
  });
});

// ============================================================================
// 2. Live Gemini gemini-embedding-2 Verification (768 dimensions)
// ============================================================================
describe('Phase 2 Live Gemini Embedding Model Verification', () => {
  it('generates real 768-dimensional embeddings via gemini-embedding-2', async () => {
    const hasKey = Boolean(
      process.env.GEMINI_API_KEY &&
        process.env.GEMINI_API_KEY.trim().length > 10 &&
        process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
    );
    expect(hasKey, 'GEMINI_API_KEY must be available for live embedding check').toBe(true);

    const res = await generateEmbeddings([
      'Nova Technologies full-time employees receive 12 annual paid leave days under Version 2.0.',
    ]);
    expect(res.model).toBe('gemini-embedding-2');
    expect(res.dimensions).toBe(BLUEPRINT_LIMITS.EMBEDDING_DIMENSIONS);
    expect(res.vectors.length).toBe(1);
    expect(res.vectors[0].length).toBe(768);
    expect(res.vectors[0].every((n) => typeof n === 'number' && Number.isFinite(n))).toBe(true);
  }, 20000);
});

// ============================================================================
// 3. Phase 2 Express API Acceptance & Security Tests
// ============================================================================
describe('Phase 2 Express API Lifecycle, RBAC, Audience, Supersession & Connector Tests', () => {
  it('enforces Upload -> Pending Approval -> Approve -> Publish, role guards, and Source Viewer access', async () => {
    const v1Sample = (await generateSyntheticSampleFile('hr-leave-policy-v1'))!;

    // Employee CANNOT upload
    const empUpload = await apiUpload('tok-emp-hr', v1Sample.buffer, v1Sample.info.fileName, v1Sample.contentType, {
      ownerDepartmentId: 'dept_hr',
      category: 'POLICY',
      audience: 'ORG',
    });
    expect(empUpload.status).toBe(403);

    // Admin CANNOT upload policies directly
    const adminUpload = await apiUpload('tok-admin', v1Sample.buffer, v1Sample.info.fileName, v1Sample.contentType, {
      ownerDepartmentId: 'dept_hr',
      category: 'POLICY',
      audience: 'ORG',
    });
    expect(adminUpload.status).toBe(403);

    // IT Owner CANNOT upload into HR department
    const crossDeptUpload = await apiUpload('tok-it-owner', v1Sample.buffer, v1Sample.info.fileName, v1Sample.contentType, {
      ownerDepartmentId: 'dept_hr',
      category: 'POLICY',
      audience: 'ORG',
    });
    expect(crossDeptUpload.status).toBe(403);

    // HR Owner uploads Leave Policy v1 -> lands in PENDING_APPROVAL
    const hrUpload = await apiUpload('tok-hr-owner', v1Sample.buffer, v1Sample.info.fileName, v1Sample.contentType, {
      title: 'Annual Leave Policy v1',
      ownerDepartmentId: 'dept_hr',
      category: 'POLICY',
      audience: 'ORG',
      policyKey: 'hr-leave-policy',
      version: '1.0',
      effectiveFrom: '2025-01-01',
    });
    expect(hrUpload.status).toBe(201);
    const docV1 = hrUpload.json.data.document as KnowledgeDocument;
    expect(docV1.status).toBe('PENDING_APPROVAL');
    expect(docV1.embeddingDimensions).toBe(768);
    expect(docV1.chunkCount).toBeGreaterThan(0);

    // Unapproved doc is HIDDEN from Employees in list and Source Viewer
    const empDocsBefore = await apiJson('/api/documents', { token: 'tok-emp-hr' });
    expect(empDocsBefore.status).toBe(200);
    expect(empDocsBefore.json.data.documents.length).toBe(0);

    const empSourceBefore = await apiJson(`/api/sources/${docV1.id}`, { token: 'tok-emp-hr' });
    expect(empSourceBefore.status).toBe(403);

    // Admin and Employee and IT Owner CANNOT approve HR doc
    expect((await apiJson(`/api/documents/${docV1.id}/approve`, { method: 'POST', token: 'tok-admin' })).status).toBe(403);
    expect((await apiJson(`/api/documents/${docV1.id}/approve`, { method: 'POST', token: 'tok-emp-hr' })).status).toBe(403);
    expect((await apiJson(`/api/documents/${docV1.id}/approve`, { method: 'POST', token: 'tok-it-owner' })).status).toBe(403);

    // Duplicate upload with same content & audience rejected (409)
    const dupUpload = await apiUpload('tok-hr-owner', v1Sample.buffer, v1Sample.info.fileName, v1Sample.contentType, {
      ownerDepartmentId: 'dept_hr',
      category: 'POLICY',
      audience: 'ORG',
    });
    expect(dupUpload.status).toBe(409);
    expect(dupUpload.json.error.code).toBe('DUPLICATE_DOCUMENT');

    // HR Owner approves and publishes v1
    const approveRes = await apiJson(`/api/documents/${docV1.id}/approve`, {
      method: 'POST',
      token: 'tok-hr-owner',
    });
    expect(approveRes.status).toBe(200);
    expect(approveRes.json.data.document.status).toBe('PUBLISHED');

    // Duplicate publish prevented (409)
    const dupApprove = await apiJson(`/api/documents/${docV1.id}/approve`, {
      method: 'POST',
      token: 'tok-hr-owner',
    });
    expect(dupApprove.status).toBe(409);
    expect(dupApprove.json.error.code).toBe('ALREADY_PUBLISHED');

    // Employee now sees published ORG doc and can open Source Viewer (without raw embeddings)
    const empDocsAfter = await apiJson('/api/documents', { token: 'tok-emp-hr' });
    expect(empDocsAfter.json.data.documents.length).toBe(1);

    const empSourceAfter = await apiJson(`/api/sources/${docV1.id}`, { token: 'tok-emp-hr' });
    expect(empSourceAfter.status).toBe(200);
    expect(empSourceAfter.json.data.chunks.length).toBeGreaterThan(0);
    expect(empSourceAfter.json.data.chunks[0].embedding).toBeUndefined();
    expect(empSourceAfter.json.data.chunks[0].locator.page).toBe(1);
  });

  it('supports future-dated Policy v2 scheduling, blocks conflicting replacements, and reconciles on effective date', async () => {
    const v1Sample = (await generateSyntheticSampleFile('hr-leave-policy-v1'))!;
    const v2Sample = (await generateSyntheticSampleFile('hr-leave-policy-v2'))!;

    const up1 = await apiUpload('tok-hr-owner', v1Sample.buffer, v1Sample.info.fileName, v1Sample.contentType, {
      title: 'Annual Leave Policy v1',
      ownerDepartmentId: 'dept_hr',
      category: 'POLICY',
      audience: 'ORG',
      policyKey: 'hr-leave-policy',
      version: '1.0',
      effectiveFrom: '2025-01-01',
    });
    const docV1 = up1.json.data.document as KnowledgeDocument;
    await apiJson(`/api/documents/${docV1.id}/approve`, { method: 'POST', token: 'tok-hr-owner' });

    // Upload v2 referencing v1 with a FUTURE effective date -> approval schedules v2 while keeping v1 active
    const up2 = await apiUpload('tok-hr-owner', v2Sample.buffer, v2Sample.info.fileName, v2Sample.contentType, {
      title: 'Annual Leave Policy v2',
      ownerDepartmentId: 'dept_hr',
      category: 'POLICY',
      audience: 'ORG',
      policyKey: 'hr-leave-policy',
      version: '2.0',
      effectiveFrom: '2099-01-01',
      supersedesId: docV1.id,
    });
    expect(up2.status).toBe(201);
    const docV2 = up2.json.data.document as KnowledgeDocument;

    // A competing second replacement targeting docV1 while docV2 is pending must be blocked (409)
    const competingBuf = Buffer.from('Competing draft Annual Leave Policy v2b.', 'utf8');
    const upCompeting = await apiUpload('tok-hr-owner', competingBuf, 'competing_v2b.txt', 'text/plain', {
      title: 'Competing Leave Policy v2b',
      ownerDepartmentId: 'dept_hr',
      category: 'POLICY',
      audience: 'ORG',
      policyKey: 'hr-leave-policy',
      version: '2.1',
      effectiveFrom: '2099-02-01',
      supersedesId: docV1.id,
    });
    expect(upCompeting.status).toBe(409);
    expect(upCompeting.json.error.code).toBe('CONFLICTING_REPLACEMENT');

    // Approve scheduled future-dated v2 -> v2 becomes PUBLISHED (scheduled), v1 remains PUBLISHED until 2099-01-01
    const scheduledApprove = await apiJson(`/api/documents/${docV2.id}/approve`, {
      method: 'POST',
      token: 'tok-hr-owner',
    });
    expect(scheduledApprove.status).toBe(200);
    expect(scheduledApprove.json.data.document.status).toBe('PUBLISHED');

    const storedV1BeforeEffective = store.get(`organizations/org_nova/documents/${docV1.id}`) as unknown as KnowledgeDocument;
    expect(storedV1BeforeEffective.status).toBe('PUBLISHED');

    // Employee retrieval before 2099-01-01 serves ONLY v1 (never future-dated v2)
    const empMember = store.get('organizations/org_nova/members/uid_emp_hr') as unknown as Member;
    const empAuth = {
      uid: 'uid_emp_hr',
      emailLower: 'emp.hr@novatech.example',
      emailVerified: true,
      displayName: 'Emma',
      idToken: 'tok-emp-hr',
    };
    const retrievableNow = await getPublishedRetrievableDocuments(empAuth, empMember);
    expect(retrievableNow.map((d) => d.id)).toEqual([docV1.id]);

    // When effectiveFrom arrives (evaluated at 2099-01-02), retrieval immediately switches to v2, and Owner access transitions v1 -> SUPERSEDED
    const futureNow = () => new Date('2099-01-02T12:00:00.000Z');
    const retrievableOnEffective = await getPublishedRetrievableDocuments(empAuth, empMember, { now: futureNow });
    expect(retrievableOnEffective.map((d) => d.id)).toEqual([docV2.id]);

    const ownerMember = store.get('organizations/org_nova/members/uid_hr_owner') as unknown as Member;
    await getPublishedRetrievableDocuments(
      {
        uid: 'uid_hr_owner',
        emailLower: 'hr.owner@novatech.example',
        emailVerified: true,
        displayName: 'Lavanya',
        idToken: 'tok-hr-owner',
      },
      ownerMember,
      { now: futureNow }
    );
    const storedV1AfterEffective = store.get(`organizations/org_nova/documents/${docV1.id}`) as unknown as KnowledgeDocument;
    expect(storedV1AfterEffective.status).toBe('SUPERSEDED');
    expect(storedV1AfterEffective.supersededById).toBe(docV2.id);
  });

  it('enforces DEPARTMENT and RESTRICTED audience isolation across documents and /api/sources/:id', async () => {
    const txtBuf = Buffer.from('Confidential HR executive compensation guideline.', 'utf8');

    const upRestricted = await apiUpload('tok-hr-owner', txtBuf, 'exec_comp.txt', 'text/plain', {
      title: 'Restricted HR Compensation Note',
      ownerDepartmentId: 'dept_hr',
      category: 'POLICY',
      audience: 'RESTRICTED',
      allowedUserIds: 'uid_emp_hr',
    });
    expect(upRestricted.status).toBe(201);
    const restrictedDoc = upRestricted.json.data.document as KnowledgeDocument;
    await apiJson(`/api/documents/${restrictedDoc.id}/approve`, {
      method: 'POST',
      token: 'tok-hr-owner',
    });

    // Authorized Employee (uid_emp_hr) CAN view
    expect((await apiJson(`/api/sources/${restrictedDoc.id}`, { token: 'tok-emp-hr' })).status).toBe(200);
    // Unauthorized Employee (uid_emp_it) CANNOT view
    expect((await apiJson(`/api/sources/${restrictedDoc.id}`, { token: 'tok-emp-it' })).status).toBe(403);
    // Admin NOT in allowedUserIds CANNOT view restricted departmental doc
    expect((await apiJson(`/api/sources/${restrictedDoc.id}`, { token: 'tok-admin' })).status).toBe(403);
    const adminDocs = await apiJson('/api/documents', { token: 'tok-admin' });
    expect(adminDocs.json.data.documents.some((d: KnowledgeDocument) => d.id === restrictedDoc.id)).toBe(false);
  });

  it('recovers FAILED embedding processing via retry without duplicates and handles scanned PDF OCR_REQUIRED', async () => {
    const txtBuf = Buffer.from('Transient embedding retry test policy document content.', 'utf8');
    shouldFailEmbedding = true;

    const failedUpload = await apiUpload('tok-hr-owner', txtBuf, 'retry_policy.txt', 'text/plain', {
      title: 'Retry Test Policy',
      ownerDepartmentId: 'dept_hr',
      category: 'POLICY',
      audience: 'ORG',
    });
    expect(failedUpload.status).toBe(201);
    const failedDoc = failedUpload.json.data.document as KnowledgeDocument;
    expect(failedDoc.status).toBe('FAILED');
    expect(failedDoc.errorCode).toBe('GEMINI_QUOTA_EXCEEDED');
    expect(failedDoc.chunkCount).toBe(1);

    // Retry succeeds cleanly once Gemini recovers
    shouldFailEmbedding = false;
    const retryRes = await apiJson(`/api/documents/${failedDoc.id}/retry`, {
      method: 'POST',
      token: 'tok-hr-owner',
    });
    expect(retryRes.status).toBe(200);
    expect(retryRes.json.data.document.status).toBe('PENDING_APPROVAL');
    expect(retryRes.json.data.document.stagingIndexGeneration).toBe(2);
    expect(retryRes.json.data.document.embeddingDimensions).toBe(768);

    // Second retry on now-pending doc is blocked (idempotent 409)
    const dupRetry = await apiJson(`/api/documents/${failedDoc.id}/retry`, {
      method: 'POST',
      token: 'tok-hr-owner',
    });
    expect(dupRetry.status).toBe(409);

    // Scanned empty PDF fails explicitly with OCR_REQUIRED
    const emptyPdf = await PDFDocument.create();
    emptyPdf.addPage([612, 792]);
    const scanUpload = await apiUpload(
      'tok-hr-owner',
      Buffer.from(await emptyPdf.save()),
      'scanned.pdf',
      'application/pdf',
      {
        title: 'Scanned PDF Test',
        ownerDepartmentId: 'dept_hr',
        category: 'POLICY',
        audience: 'ORG',
      }
    );
    expect(scanUpload.status).toBe(201);
    expect(scanUpload.json.data.document.status).toBe('FAILED');
    expect(scanUpload.json.data.document.errorCode).toBe('OCR_REQUIRED');
  });

  it('runs read-only JSON connector through PENDING_APPROVAL and enforces strict SSRF blocking', async () => {
    // SSRF guard rejects cloud metadata IP, localhost, and arbitrary URLs
    await expect(
      validateAllowlistedConnectorUrl('http://169.254.169.254/latest/meta-data/', 'https://example.com/feed.json')
    ).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });

    await expect(
      validateAllowlistedConnectorUrl('https://127.0.0.1/internal.json', 'https://127.0.0.1/internal.json')
    ).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });

    await expect(
      validateAllowlistedConnectorUrl('https://evil.example.com/feed.json', 'https://allowed.example.com/feed.json')
    ).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });

    // Non-admin blocked from connector import
    const ownerConn = await apiJson('/api/connectors/import', {
      method: 'POST',
      token: 'tok-it-owner',
      body: { sourceKind: 'SYNTHETIC_FIXTURE', departmentId: 'dept_it', audience: 'ORG' },
    });
    expect(ownerConn.status).toBe(403);

    // Admin runs synthetic inventory fixture -> enters PENDING_APPROVAL for IT Owner
    const importRes = await apiJson('/api/connectors/import', {
      method: 'POST',
      token: 'tok-admin',
      body: { sourceKind: 'SYNTHETIC_FIXTURE', departmentId: 'dept_it', audience: 'ORG' },
    });
    expect(importRes.status).toBe(201);
    const importedDoc = importRes.json.data.document as KnowledgeDocument;
    expect(importedDoc.status).toBe('PENDING_APPROVAL');
    expect(importedDoc.sourceType).toBe('JSON_CONNECTOR');
    expect(importRes.json.data.connector.lastSyncRecordCount).toBe(8);

    // Admin CANNOT approve the connector import; IT Owner approves it!
    expect((await apiJson(`/api/documents/${importedDoc.id}/approve`, { method: 'POST', token: 'tok-admin' })).status).toBe(403);
    const itApprove = await apiJson(`/api/documents/${importedDoc.id}/approve`, {
      method: 'POST',
      token: 'tok-it-owner',
    });
    expect(itApprove.status).toBe(200);
    expect(itApprove.json.data.document.status).toBe('PUBLISHED');

    // Downloadable synthetic demo files endpoint works for active members
    const sampleDownload = await fetch(`${baseUrl}/api/samples/project-budget-2026/download`, {
      headers: { 'X-Firebase-Auth': 'tok-hr-owner' },
    });
    expect(sampleDownload.status).toBe(200);
    expect(sampleDownload.headers.get('content-disposition')).toContain(
      'NovaTech_Project_Budget_2026.xlsx'
    );
    const buf = Buffer.from(await sampleDownload.arrayBuffer());
    expect(buf.length).toBeGreaterThan(1000);
  });

  it('Auth & Query Regression: enforces composite-index-free document queries, publishedAllowedUserIds invariant, and Admin Phase 2 access', async () => {
    const firestoreRest = await import('../server/firestoreRest.ts');
    const querySpy = vi.mocked(firestoreRest.queryFirestoreCollection);

    // 1. Restricted doc lifecycle verifies publishedAllowedUserIds stays [] until PUBLISHED, then clears on ARCHIVED
    const restrictedBuf = Buffer.from('Restricted HR comp policy v1 content.', 'utf8');
    const upRestricted = await apiUpload('tok-hr-owner', restrictedBuf, 'comp_v1.txt', 'text/plain', {
      title: 'Restricted Comp Policy v1',
      ownerDepartmentId: 'dept_hr',
      category: 'POLICY',
      audience: 'RESTRICTED',
      allowedUserIds: 'uid_emp_hr',
      policyKey: 'hr-restricted-comp',
      version: '1.0',
      effectiveFrom: '2025-01-01',
    });
    expect(upRestricted.status).toBe(201);
    const docR1 = upRestricted.json.data.document as KnowledgeDocument;
    expect(docR1.status).toBe('PENDING_APPROVAL');
    expect(docR1.publishedAllowedUserIds).toEqual([]);

    const approveR1 = await apiJson(`/api/documents/${docR1.id}/approve`, {
      method: 'POST',
      token: 'tok-hr-owner',
    });
    expect(approveR1.status).toBe(200);
    expect(approveR1.json.data.document.publishedAllowedUserIds).toEqual([
      'uid_emp_hr',
      'uid_hr_owner',
    ]);

    // 2. Verify GET /api/documents for Admin, Owner, and Employee NEVER combines ARRAY_CONTAINS with EQUAL filters
    querySpy.mockClear();
    for (const token of ['tok-admin', 'tok-hr-owner', 'tok-emp-hr', 'tok-emp-it']) {
      const res = await fetch(`${baseUrl}/api/documents`, {
        headers: {
          Accept: 'application/json',
          'X-Firebase-Auth': token,
          'X-ZBrain-Client': 'web',
        },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get('x-zbrain-server')).toBe('1');
    }

    for (const call of querySpy.mock.calls) {
      const filters = call[3] ?? [];
      const hasArrayContains = filters.some((f) => f.op === 'ARRAY_CONTAINS');
      const hasEqual = filters.some((f) => f.op === 'EQUAL');
      expect(
        hasArrayContains && hasEqual,
        `Composite index query detected on ${call[2]}: ${JSON.stringify(filters)}`
      ).toBe(false);
    }

    // 3. Archiving clears publishedAllowedUserIds back to []
    const archiveR1 = await apiJson(`/api/documents/${docR1.id}/archive`, {
      method: 'POST',
      token: 'tok-hr-owner',
    });
    expect(archiveR1.status).toBe(200);
    expect(archiveR1.json.data.document.status).toBe('ARCHIVED');
    expect(archiveR1.json.data.document.publishedAllowedUserIds).toEqual([]);

    // 4. Admin web SPA requests succeed across Connectors, Samples, and Authenticated Sample Download
    const adminConnectors = await fetch(`${baseUrl}/api/connectors`, {
      headers: { 'X-Firebase-Auth': 'tok-admin', 'X-ZBrain-Client': 'web' },
    });
    expect(adminConnectors.status).toBe(200);
    expect(adminConnectors.headers.get('x-zbrain-server')).toBe('1');

    const adminSamples = await fetch(`${baseUrl}/api/samples`, {
      headers: { 'X-Firebase-Auth': 'tok-admin', 'X-ZBrain-Client': 'web' },
    });
    expect(adminSamples.status).toBe(200);
    expect(adminSamples.headers.get('x-zbrain-server')).toBe('1');

    const adminSampleDownload = await fetch(`${baseUrl}/api/samples/employee-handbook/download`, {
      headers: { 'X-Firebase-Auth': 'tok-admin', 'X-ZBrain-Client': 'web' },
    });
    expect(adminSampleDownload.status).toBe(200);
    expect(adminSampleDownload.headers.get('x-zbrain-server')).toBe('1');

    // 5. Unauthorized web SPA action (Admin trying to approve HR doc) returns proxy-safe 422 + httpStatus: 403
    const webDenied = await fetch(`${baseUrl}/api/documents/${docR1.id}/approve`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'X-Firebase-Auth': 'tok-admin',
        'X-ZBrain-Client': 'web',
      },
    });
    expect(webDenied.status).toBe(422);
    expect(webDenied.headers.get('x-zbrain-server')).toBe('1');
    expect(webDenied.headers.get('x-zbrain-status')).toBe('403');
    const deniedJson = (await webDenied.json()) as { error: { code: string; httpStatus: number } };
    expect(deniedJson.error.httpStatus).toBe(403);
  });

  it('HR Owner Permission Regression: uploads NovaTech_HR_Leave_Policy_v1.pdf (HR, POLICY, ORG), lists, previews, approves, and enforces visibility', async () => {
    const samplePdf = await generateSyntheticSampleFile('hr-leave-policy-v1');
    if (!samplePdf) throw new Error('Expected hr-leave-policy-v1 sample fixture');
    expect(samplePdf.info.fileName).toBe('NovaTech_HR_Leave_Policy_v1.pdf');

    const up = await apiUpload(
      'tok-hr-owner',
      samplePdf.buffer,
      samplePdf.info.fileName,
      'application/pdf',
      {
        title: 'NovaTech HR Leave Policy v1',
        ownerDepartmentId: 'dept_hr',
        category: 'POLICY',
        audience: 'ORG',
        version: '1.0',
        effectiveFrom: '2026-01-01',
      }
    );
    expect(up.status).toBe(201);
    const doc = up.json.data.document as KnowledgeDocument;
    expect(doc.status).toBe('PENDING_APPROVAL');
    expect(doc.sourceType).toBe('PDF');
    expect(doc.ownerDepartmentId).toBe('dept_hr');
    expect(doc.audience).toBe('ORG');
    expect(doc.embeddingDimensions).toBe(768);
    expect(doc.chunkCount).toBeGreaterThanOrEqual(1);

    // HR Owner sees pending document in Knowledge Hub and Source Viewer
    const hrList = await apiJson('/api/documents', { token: 'tok-hr-owner' });
    expect(hrList.status).toBe(200);
    expect(hrList.json.data.documents.some((d: KnowledgeDocument) => d.id === doc.id)).toBe(true);

    const hrSource = await apiJson(`/api/sources/${doc.id}`, { token: 'tok-hr-owner' });
    expect(hrSource.status).toBe(200);
    expect(hrSource.json.data.chunks.length).toBeGreaterThanOrEqual(1);

    // Employees and other-department Owners cannot see PENDING_APPROVAL HR document
    const empBefore = await apiJson('/api/documents', { token: 'tok-emp-it' });
    expect(empBefore.json.data.documents.some((d: KnowledgeDocument) => d.id === doc.id)).toBe(false);
    expect((await apiJson(`/api/sources/${doc.id}`, { token: 'tok-emp-it' })).status).toBe(403);
    expect((await apiJson(`/api/sources/${doc.id}`, { token: 'tok-it-owner' })).status).toBe(403);

    // HR Owner approves -> becomes PUBLISHED and visible org-wide to employees
    const approveRes = await apiJson(`/api/documents/${doc.id}/approve`, {
      method: 'POST',
      token: 'tok-hr-owner',
    });
    expect(approveRes.status).toBe(200);
    expect(approveRes.json.data.document.status).toBe('PUBLISHED');

    const empAfter = await apiJson('/api/documents', { token: 'tok-emp-it' });
    expect(empAfter.json.data.documents.some((d: KnowledgeDocument) => d.id === doc.id)).toBe(true);
    expect((await apiJson(`/api/sources/${doc.id}`, { token: 'tok-emp-it' })).status).toBe(200);
  });

  it('Mid-pipeline Firestore write error cleans up to FAILED without double-writing chunks or blocking re-upload', async () => {
    const firestoreRest = await import('../server/firestoreRest.ts');
    const commitMock = vi.mocked(firestoreRest.commitFirestoreWrites);
    const originalImpl = commitMock.getMockImplementation()!;

    let chunkWriteAttempts = 0;
    commitMock.mockImplementation(async (token, writes) => {
      const isChunkBatch = writes.some((w) => w.path.includes('/chunks/'));
      if (isChunkBatch) {
        chunkWriteAttempts += 1;
        if (chunkWriteAttempts === 1) {
          throw new firestoreRest.FirestoreRestError(
            403,
            'ORG_ACCESS_DENIED',
            'You do not have permission to access this organisation resource.',
            false,
            'commit'
          );
        }
      }
      return originalImpl(token, writes);
    });

    try {
      const samplePdf = await generateSyntheticSampleFile('hr-leave-policy-v1');
      if (!samplePdf) throw new Error('Expected hr-leave-policy-v1 sample fixture');
      const failedAttempt = await apiUpload(
        'tok-hr-owner',
        samplePdf.buffer,
        samplePdf.info.fileName,
        'application/pdf',
        {
          title: 'NovaTech HR Leave Policy Cleanup Test',
          ownerDepartmentId: 'dept_hr',
          category: 'POLICY',
          audience: 'ORG',
        }
      );
      expect(failedAttempt.status).toBe(403);
      expect(failedAttempt.json.error.code).toBe('ORG_ACCESS_DENIED');
      // Chunk batch must NOT be retried under the embedding catch block
      expect(chunkWriteAttempts).toBe(1);

      // Verify cleanup transitioned the document to FAILED (no stranded PROCESSING orphan)
      const storedDocs = Array.from(store.entries())
        .filter(([k]) => k.startsWith('organizations/org_nova/documents/') && !k.includes('/chunks/'))
        .map(([, v]) => v as unknown as KnowledgeDocument);
      expect(storedDocs.length).toBe(1);
      expect(storedDocs[0].status).toBe('FAILED');
      expect(storedDocs[0].errorCode).toBe('ORG_ACCESS_DENIED');

      // Re-uploading the exact same file succeeds cleanly (no permanent 409 DUPLICATE_DOCUMENT lock)
      const secondAttempt = await apiUpload(
        'tok-hr-owner',
        samplePdf.buffer,
        samplePdf.info.fileName,
        'application/pdf',
        {
          title: 'NovaTech HR Leave Policy Cleanup Test',
          ownerDepartmentId: 'dept_hr',
          category: 'POLICY',
          audience: 'ORG',
        }
      );
      expect(secondAttempt.status).toBe(201);
      expect(secondAttempt.json.data.document.status).toBe('PENDING_APPROVAL');
    } finally {
      commitMock.mockImplementation(originalImpl);
    }
  });

  it('Stale incomplete PROCESSING document (>2 min old) does not permanently block HR Owner re-upload', async () => {
    const samplePdf = await generateSyntheticSampleFile('hr-leave-policy-v1');
    if (!samplePdf) throw new Error('Expected hr-leave-policy-v1 sample fixture');
    const crypto = await import('node:crypto');
    const contentHash = crypto.createHash('sha256').update(samplePdf.buffer).digest('hex');
    const staleIso = new Date(Date.now() - 5 * 60 * 1000).toISOString();

    store.set('organizations/org_nova/documents/doc_stale_orphan', {
      id: 'doc_stale_orphan',
      orgId: 'org_nova',
      title: 'Stale Orphan HR Leave Policy',
      category: 'POLICY',
      sourceType: 'PDF',
      fileName: samplePdf.info.fileName,
      ownerDepartmentId: 'dept_hr',
      responsibleOwnerId: 'uid_hr_owner',
      audience: 'ORG',
      allowedUserIds: [],
      publishedAllowedUserIds: [],
      policyKey: '',
      version: '1.0',
      effectiveFrom: '2026-01-01',
      effectiveTo: '',
      supersedesId: '',
      supersededById: '',
      status: 'PROCESSING',
      contentHash,
      operationId: 'op_stale_1',
      activeIndexGeneration: 0,
      stagingIndexGeneration: 1,
      chunkCount: 0,
      embeddingModel: '',
      embeddingDimensions: 0,
      sourceMetadata: { sizeBytes: samplePdf.buffer.length },
      errorCode: '',
      errorMessage: '',
      rejectionReason: '',
      createdBy: 'uid_hr_owner',
      approvedBy: '',
      createdAt: staleIso,
      updatedAt: staleIso,
    });

    const uploadRes = await apiUpload(
      'tok-hr-owner',
      samplePdf.buffer,
      samplePdf.info.fileName,
      'application/pdf',
      {
        title: 'NovaTech HR Leave Policy v1 Fresh',
        ownerDepartmentId: 'dept_hr',
        category: 'POLICY',
        audience: 'ORG',
      }
    );
    expect(uploadRes.status).toBe(201);
    expect(uploadRes.json.data.document.status).toBe('PENDING_APPROVAL');
  });

  it('Complete Document Lifecycle: Upload New Version without archiving, failed/rejected safety, atomic supersession, version history, Archive separation, Published edit guardrails, and RBAC denial', async () => {
    const v1Sample = (await generateSyntheticSampleFile('hr-leave-policy-v1'))!;
    const v2Sample = (await generateSyntheticSampleFile('hr-leave-policy-v2'))!;
    const empMember = store.get('organizations/org_nova/members/uid_emp_hr') as unknown as Member;
    const empAuth = {
      uid: 'uid_emp_hr',
      emailLower: 'emp.hr@novatech.example',
      emailVerified: true,
      displayName: 'Emma',
      idToken: 'tok-emp-hr',
    };

    // 1. HR Owner uploads v1 (WITHOUT a policyKey — verifying real-world docs without policyKey can still be replaced cleanly)
    const upV1 = await apiUpload(
      'tok-hr-owner',
      v1Sample.buffer,
      v1Sample.info.fileName,
      v1Sample.contentType,
      {
        title: 'NovaTech HR Leave Policy',
        ownerDepartmentId: 'dept_hr',
        category: 'POLICY',
        audience: 'ORG',
        version: '1.0',
        effectiveFrom: '2025-01-01',
      }
    );
    expect(upV1.status).toBe(201);
    const v1 = upV1.json.data.document as KnowledgeDocument;
    expect(v1.status).toBe('PENDING_APPROVAL');
    expect(v1.policyKey).toBe('');

    // 2. HR Owner approves & publishes v1
    const pubV1 = await apiJson(`/api/documents/${v1.id}/approve`, {
      method: 'POST',
      token: 'tok-hr-owner',
    });
    expect(pubV1.status).toBe(200);
    expect(pubV1.json.data.document.status).toBe('PUBLISHED');
    expect(pubV1.json.data.document.activeIndexGeneration).toBe(1);

    // Published Edit Details guardrails: title/effectiveTo allowed, version/supersedesId/effectiveFrom blocked (409), Admin audience blocked (403)
    const allowedEdit = await apiJson(`/api/documents/${v1.id}`, {
      method: 'PATCH',
      token: 'tok-hr-owner',
      body: { title: 'NovaTech HR Leave Policy (Active)' },
    });
    expect(allowedEdit.status).toBe(200);
    expect(allowedEdit.json.data.document.title).toBe('NovaTech HR Leave Policy (Active)');

    const blockedVersionEdit = await apiJson(`/api/documents/${v1.id}`, {
      method: 'PATCH',
      token: 'tok-hr-owner',
      body: { version: '2.0' },
    });
    expect(blockedVersionEdit.status).toBe(409);
    expect(blockedVersionEdit.json.error.code).toBe('PUBLISHED_VERSION_IMMUTABLE');

    const blockedEffectiveEdit = await apiJson(`/api/documents/${v1.id}`, {
      method: 'PATCH',
      token: 'tok-hr-owner',
      body: { effectiveFrom: '2026-06-01' },
    });
    expect(blockedEffectiveEdit.status).toBe(409);
    expect(blockedEffectiveEdit.json.error.code).toBe('USE_NEW_VERSION_FOR_APPLICABILITY');

    const adminAudienceEdit = await apiJson(`/api/documents/${v1.id}`, {
      method: 'PATCH',
      token: 'tok-admin',
      body: { audience: 'DEPARTMENT' },
    });
    expect(adminAudienceEdit.status).toBe(403);
    expect(adminAudienceEdit.json.error.code).toBe('FORBIDDEN');

    // 3. Failed replacement upload (scanned empty PDF referencing v1) MUST NOT deactivate v1
    const emptyPdf = await PDFDocument.create();
    emptyPdf.addPage([612, 792]);
    const failedReplacement = await apiUpload(
      'tok-hr-owner',
      Buffer.from(await emptyPdf.save()),
      'NovaTech_HR_Leave_Policy_v2_scanned.pdf',
      'application/pdf',
      {
        title: 'NovaTech HR Leave Policy',
        ownerDepartmentId: 'dept_hr',
        category: 'POLICY',
        audience: 'ORG',
        version: '2.0',
        effectiveFrom: '2026-01-01',
        supersedesId: v1.id,
      }
    );
    expect(failedReplacement.status).toBe(201);
    expect(failedReplacement.json.data.document.status).toBe('FAILED');
    expect(failedReplacement.json.data.document.errorCode).toBe('OCR_REQUIRED');
    expect(
      (store.get(`organizations/org_nova/documents/${v1.id}`) as unknown as KnowledgeDocument).status
    ).toBe('PUBLISHED');

    // 4. Rejected replacement upload referencing v1 MUST NOT deactivate v1
    const rejectedDraftUpload = await apiUpload(
      'tok-hr-owner',
      Buffer.from('Draft leave policy v2 with incorrect accrual numbers.', 'utf8'),
      'leave_draft_v2.txt',
      'text/plain',
      {
        title: 'NovaTech HR Leave Policy',
        ownerDepartmentId: 'dept_hr',
        category: 'POLICY',
        audience: 'ORG',
        version: '2.0',
        effectiveFrom: '2026-01-01',
        supersedesId: v1.id,
      }
    );
    expect(rejectedDraftUpload.status).toBe(201);
    const rejectedDraft = rejectedDraftUpload.json.data.document as KnowledgeDocument;
    const rejectRes = await apiJson(`/api/documents/${rejectedDraft.id}/reject`, {
      method: 'POST',
      token: 'tok-hr-owner',
      body: { reason: 'Accrual cap numbers require HR director correction.' },
    });
    expect(rejectRes.status).toBe(200);
    expect(rejectRes.json.data.document.status).toBe('REJECTED');
    expect(
      (store.get(`organizations/org_nova/documents/${v1.id}`) as unknown as KnowledgeDocument).status
    ).toBe('PUBLISHED');

    // 5. HR Owner uploads valid v2 via Upload New Version WITHOUT archiving v1
    const upV2 = await apiUpload(
      'tok-hr-owner',
      v2Sample.buffer,
      v2Sample.info.fileName,
      v2Sample.contentType,
      {
        title: 'NovaTech HR Leave Policy',
        ownerDepartmentId: 'dept_hr',
        category: 'POLICY',
        audience: 'ORG',
        version: '2.0',
        effectiveFrom: '2026-01-01',
        supersedesId: v1.id,
      }
    );
    expect(upV2.status).toBe(201);
    const v2 = upV2.json.data.document as KnowledgeDocument;
    expect(v2.status).toBe('PENDING_APPROVAL');
    expect(v2.supersedesId).toBe(v1.id);

    // 6. While v2 is PENDING_APPROVAL, v1 remains PUBLISHED and is the ONLY active retrievable version
    const retrievableBeforeV2 = await getPublishedRetrievableDocuments(empAuth, empMember);
    expect(retrievableBeforeV2.map((d) => d.id)).toEqual([v1.id]);

    // 7. HR Owner approves & publishes v2 -> atomically publishes v2 and marks v1 SUPERSEDED (activeIndexGeneration == 0)
    const pubV2 = await apiJson(`/api/documents/${v2.id}/approve`, {
      method: 'POST',
      token: 'tok-hr-owner',
    });
    expect(pubV2.status).toBe(200);
    expect(pubV2.json.data.document.status).toBe('PUBLISHED');
    expect(pubV2.json.data.document.activeIndexGeneration).toBe(1);

    const v1AfterSupersede = store.get(
      `organizations/org_nova/documents/${v1.id}`
    ) as unknown as KnowledgeDocument;
    expect(v1AfterSupersede.status).toBe('SUPERSEDED');
    expect(v1AfterSupersede.supersededById).toBe(v2.id);
    expect(v1AfterSupersede.activeIndexGeneration).toBe(0);
    expect(v1AfterSupersede.publishedAllowedUserIds).toEqual([]);

    // Retrievable corpus now contains ONLY v2 (v1 excluded)
    const retrievableAfterV2 = await getPublishedRetrievableDocuments(empAuth, empMember);
    expect(retrievableAfterV2.map((d) => d.id)).toEqual([v2.id]);

    // 8. Version History endpoint returns full lineage for HR Owner (v2 -> v1), including superseded predecessor
    const ownerHistory = await apiJson(`/api/documents/${v2.id}/history`, {
      token: 'tok-hr-owner',
    });
    expect(ownerHistory.status).toBe(200);
    const ownerVersionIds = (ownerHistory.json.data.versions as KnowledgeDocument[]).map((d) => d.id);
    expect(ownerVersionIds).toContain(v2.id);
    expect(ownerVersionIds).toContain(v1.id);

    // Employee history only exposes PUBLISHED entries (cannot view PENDING/REJECTED/FAILED/SUPERSEDED non-published items)
    const empHistory = await apiJson(`/api/documents/${v2.id}/history`, {
      token: 'tok-emp-hr',
    });
    expect(empHistory.status).toBe(200);
    expect((empHistory.json.data.versions as KnowledgeDocument[]).every((d) => d.status === 'PUBLISHED')).toBe(
      true
    );

    // 9. Archive is separated from Supersession: archiving already-SUPERSEDED v1 returns 409 ALREADY_SUPERSEDED
    const archiveSuperseded = await apiJson(`/api/documents/${v1.id}/archive`, {
      method: 'POST',
      token: 'tok-hr-owner',
    });
    expect(archiveSuperseded.status).toBe(409);
    expect(archiveSuperseded.json.error.code).toBe('ALREADY_SUPERSEDED');

    // 10. Unauthorized roles CANNOT archive, edit, approve, reject, or upload HR documents
    expect(
      (await apiJson(`/api/documents/${v2.id}/archive`, { method: 'POST', token: 'tok-emp-hr' })).status
    ).toBe(403);
    expect(
      (await apiJson(`/api/documents/${v2.id}`, { method: 'PATCH', token: 'tok-emp-hr', body: { title: 'Hack' } })).status
    ).toBe(403);
    expect(
      (await apiJson(`/api/documents/${v2.id}/archive`, { method: 'POST', token: 'tok-it-owner' })).status
    ).toBe(403);
    expect(
      (await apiJson(`/api/documents/${v2.id}`, { method: 'PATCH', token: 'tok-it-owner', body: { title: 'CrossDept' } })).status
    ).toBe(403);
    expect(
      (await apiJson(`/api/documents/${v2.id}/archive`, { method: 'POST', token: 'tok-admin' })).status
    ).toBe(403);

    // 11. Authorised HR Knowledge Owner archives published v2 -> ARCHIVED, activeIndexGeneration == 0, removed from retrieval, history & chunks preserved
    const archiveV2 = await apiJson(`/api/documents/${v2.id}/archive`, {
      method: 'POST',
      token: 'tok-hr-owner',
    });
    expect(archiveV2.status).toBe(200);
    expect(archiveV2.json.data.document.status).toBe('ARCHIVED');
    expect(archiveV2.json.data.document.activeIndexGeneration).toBe(0);

    const retrievableAfterArchive = await getPublishedRetrievableDocuments(empAuth, empMember);
    expect(retrievableAfterArchive).toEqual([]);

    // Chunks and document record remain intact (never physically deleted) and HR Owner can still inspect history & source
    const hrArchivedSource = await apiJson(`/api/sources/${v2.id}`, { token: 'tok-hr-owner' });
    expect(hrArchivedSource.status).toBe(200);
    expect(hrArchivedSource.json.data.chunks.length).toBeGreaterThan(0);

    const hrArchivedHistory = await apiJson(`/api/documents/${v2.id}/history`, { token: 'tok-hr-owner' });
    expect(hrArchivedHistory.status).toBe(200);
    expect((hrArchivedHistory.json.data.versions as KnowledgeDocument[]).map((d) => d.id)).toContain(v1.id);
    expect((hrArchivedHistory.json.data.versions as KnowledgeDocument[]).map((d) => d.id)).toContain(v2.id);
  });

  it('Interrupted UPLOADED & Stale PROCESSING Recovery: reselect file on existing record without duplicates, direct cache resume, active PROCESSING lock, Cancel Upload, duplicate prevention, and RBAC denial', async () => {
    const v1Sample = (await generateSyntheticSampleFile('hr-leave-policy-v1'))!;
    const v2Sample = (await generateSyntheticSampleFile('hr-leave-policy-v2'))!;
    const crypto = await import('node:crypto');
    const v1Hash = crypto.createHash('sha256').update(v1Sample.buffer).digest('hex');
    const v2Hash = crypto.createHash('sha256').update(v2Sample.buffer).digest('hex');
    const pastIso = new Date(Date.now() - 10 * 60 * 1000).toISOString();

    const makeStrandedDoc = (overrides: Partial<KnowledgeDocument> & { id: string }): Record<string, unknown> => ({
      orgId: 'org_nova',
      title: 'NovaTech HR Leave Policy v1',
      category: 'POLICY',
      sourceType: 'PDF',
      fileName: v1Sample.info.fileName,
      ownerDepartmentId: 'dept_hr',
      responsibleOwnerId: 'uid_hr_owner',
      audience: 'ORG',
      allowedUserIds: [],
      publishedAllowedUserIds: [],
      policyKey: 'hr-leave-policy',
      version: '1.0',
      effectiveFrom: '2025-01-01',
      effectiveTo: '',
      supersedesId: '',
      supersededById: '',
      status: 'UPLOADED',
      contentHash: v1Hash,
      operationId: 'op_stranded_1',
      activeIndexGeneration: 0,
      stagingIndexGeneration: 0,
      chunkCount: 0,
      embeddingModel: '',
      embeddingDimensions: 0,
      sourceMetadata: { sizeBytes: v1Sample.buffer.length },
      errorCode: '',
      errorMessage: '',
      rejectionReason: '',
      createdBy: 'uid_hr_owner',
      approvedBy: '',
      createdAt: pastIso,
      updatedAt: pastIso,
      ...overrides,
    });

    // 1. Seed a historically stranded UPLOADED record (zero chunks, no cached file)
    const strandedV1Id = 'doc_stranded_hr_v1';
    store.set(`organizations/org_nova/documents/${strandedV1Id}`, makeStrandedDoc({ id: strandedV1Id }));

    // Unauthorized roles CANNOT inspect recovery, resume, or cancel HR documents
    for (const token of ['tok-emp-hr', 'tok-it-owner', 'tok-admin']) {
      expect((await apiJson(`/api/documents/${strandedV1Id}/recovery`, { token })).status).toBe(403);
      expect(
        (await apiJson(`/api/documents/${strandedV1Id}/resume`, { method: 'POST', token })).status
      ).toBe(403);
      expect(
        (await apiJson(`/api/documents/${strandedV1Id}/cancel`, { method: 'POST', token })).status
      ).toBe(403);
    }

    // Recovery status tells HR Owner that file re-selection is required
    const recoveryCheck = await apiJson(`/api/documents/${strandedV1Id}/recovery`, {
      token: 'tok-hr-owner',
    });
    expect(recoveryCheck.status).toBe(200);
    expect(recoveryCheck.json.data.recovery.recoveryMode).toBe('RESELECT_FILE');
    expect(recoveryCheck.json.data.recovery.hasRecoverableContent).toBe(false);
    expect(recoveryCheck.json.data.recovery.hasStagedChunks).toBe(false);
    expect(recoveryCheck.json.data.recovery.hasCachedFile).toBe(false);

    // Calling /resume WITHOUT reselecting the file returns 422 REUPLOAD_FILE_REQUIRED and NEVER marks PENDING_APPROVAL/PUBLISHED
    const resumeNoFile = await apiJson(`/api/documents/${strandedV1Id}/resume`, {
      method: 'POST',
      token: 'tok-hr-owner',
    });
    expect(resumeNoFile.status).toBe(422);
    expect(resumeNoFile.json.error.code).toBe('REUPLOAD_FILE_REQUIRED');
    expect(
      (store.get(`organizations/org_nova/documents/${strandedV1Id}`) as unknown as KnowledgeDocument).status
    ).toBe('UPLOADED');

    // Reselecting the original PDF recovers the EXACT SAME documentId to PENDING_APPROVAL with 768-dim chunks and ZERO duplicates
    const resumeV1 = await apiResumeWithFile(
      'tok-hr-owner',
      strandedV1Id,
      v1Sample.buffer,
      v1Sample.info.fileName,
      v1Sample.contentType
    );
    expect(resumeV1.status).toBe(200);
    expect(resumeV1.json.data.document.id).toBe(strandedV1Id);
    expect(resumeV1.json.data.document.status).toBe('PENDING_APPROVAL');
    expect(resumeV1.json.data.document.chunkCount).toBeGreaterThanOrEqual(1);
    expect(resumeV1.json.data.document.embeddingDimensions).toBe(768);
    expect(resumeV1.json.data.document.stagingIndexGeneration).toBe(1);

    const allDocIdsAfterResume = Array.from(store.keys()).filter(
      (k) => k.startsWith('organizations/org_nova/documents/') && !k.includes('/chunks/')
    );
    expect(allDocIdsAfterResume).toEqual([`organizations/org_nova/documents/${strandedV1Id}`]);

    // HR Owner approves & publishes the recovered v1 document
    const publishRecovered = await apiJson(`/api/documents/${strandedV1Id}/approve`, {
      method: 'POST',
      token: 'tok-hr-owner',
    });
    expect(publishRecovered.status).toBe(200);
    expect(publishRecovered.json.data.document.status).toBe('PUBLISHED');

    // 2. Duplicate prevention during recovery + clean Cancel Upload on duplicate stranded record
    const dupStrandedId = 'doc_stranded_hr_dup';
    store.set(
      `organizations/org_nova/documents/${dupStrandedId}`,
      makeStrandedDoc({ id: dupStrandedId, title: 'Duplicate Stranded v1' })
    );
    const dupResume = await apiResumeWithFile(
      'tok-hr-owner',
      dupStrandedId,
      v1Sample.buffer,
      v1Sample.info.fileName,
      v1Sample.contentType
    );
    expect(dupResume.status).toBe(409);
    expect(dupResume.json.error.code).toBe('DUPLICATE_DOCUMENT');

    const cancelDup = await apiJson(`/api/documents/${dupStrandedId}/cancel`, {
      method: 'POST',
      token: 'tok-hr-owner',
    });
    expect(cancelDup.status).toBe(200);
    expect(cancelDup.json.data.document.status).toBe('ARCHIVED');
    expect(cancelDup.json.data.document.errorCode).toBe('UPLOAD_CANCELLED');
    expect(cancelDup.json.data.document.activeIndexGeneration).toBe(0);

    // Verify audit log recorded DOCUMENT_UPLOAD_CANCELLED
    const cancelAudits = Array.from(store.entries())
      .filter(([k]) => k.startsWith('organizations/org_nova/auditLogs/'))
      .map(([, v]) => v as Record<string, unknown>)
      .filter((a) => a.action === 'DOCUMENT_UPLOAD_CANCELLED' && a.targetId === dupStrandedId);
    expect(cancelAudits.length).toBe(1);

    // 3. Direct resume from server transient recovery cache (no file re-upload required!)
    const cachedV2Id = 'doc_cached_hr_v2';
    store.set(
      `organizations/org_nova/documents/${cachedV2Id}`,
      makeStrandedDoc({
        id: cachedV2Id,
        title: 'NovaTech HR Leave Policy v2',
        fileName: v2Sample.info.fileName,
        contentHash: v2Hash,
        version: '2.0',
        effectiveFrom: '2026-01-01',
        supersedesId: strandedV1Id,
      })
    );
    cacheRecoveryFile('org_nova', cachedV2Id, {
      buffer: v2Sample.buffer,
      originalname: v2Sample.info.fileName,
      mimetype: v2Sample.contentType,
    });

    const cachedRecovery = await apiJson(`/api/documents/${cachedV2Id}/recovery`, {
      token: 'tok-hr-owner',
    });
    expect(cachedRecovery.status).toBe(200);
    expect(cachedRecovery.json.data.recovery.recoveryMode).toBe('DIRECT_RESUME');
    expect(cachedRecovery.json.data.recovery.hasRecoverableContent).toBe(true);

    const directResume = await apiJson(`/api/documents/${cachedV2Id}/resume`, {
      method: 'POST',
      token: 'tok-hr-owner',
    });
    expect(directResume.status).toBe(200);
    expect(directResume.json.data.document.id).toBe(cachedV2Id);
    expect(directResume.json.data.document.status).toBe('PENDING_APPROVAL');
    expect(directResume.json.data.document.chunkCount).toBeGreaterThanOrEqual(1);
    expect(directResume.json.data.document.embeddingDimensions).toBe(768);

    // 4. Active PROCESSING (<90s) blocks /resume and /cancel (409 PROCESSING_IN_PROGRESS), while stale PROCESSING (>90s) allows both
    const activeProcId = 'doc_active_processing';
    const freshIso = new Date().toISOString();
    store.set(
      `organizations/org_nova/documents/${activeProcId}`,
      makeStrandedDoc({
        id: activeProcId,
        title: 'Active Processing Policy',
        fileName: 'active.txt',
        sourceType: 'TXT',
        contentHash: 'a'.repeat(64),
        status: 'PROCESSING',
        stagingIndexGeneration: 1,
        createdAt: freshIso,
        updatedAt: freshIso,
      })
    );

    const activeResume = await apiJson(`/api/documents/${activeProcId}/resume`, {
      method: 'POST',
      token: 'tok-hr-owner',
    });
    expect(activeResume.status).toBe(409);
    expect(activeResume.json.error.code).toBe('PROCESSING_IN_PROGRESS');

    const activeCancel = await apiJson(`/api/documents/${activeProcId}/cancel`, {
      method: 'POST',
      token: 'tok-hr-owner',
    });
    expect(activeCancel.status).toBe(409);
    expect(activeCancel.json.error.code).toBe('PROCESSING_IN_PROGRESS');

    // Stale PROCESSING (>90s) recovers cleanly via file reselection and increments stagingIndexGeneration monotonically
    const staleProcId = 'doc_stale_processing';
    const staleProcBuf = Buffer.from('Stale processing recovery verified HR guideline text.', 'utf8');
    store.set(
      `organizations/org_nova/documents/${staleProcId}`,
      makeStrandedDoc({
        id: staleProcId,
        title: 'Stale Processing Policy',
        fileName: 'stale_guideline.txt',
        sourceType: 'TXT',
        contentHash: crypto.createHash('sha256').update(staleProcBuf).digest('hex'),
        status: 'PROCESSING',
        stagingIndexGeneration: 1,
        createdAt: pastIso,
        updatedAt: pastIso,
      })
    );

    const staleRecoveryInfo = await apiJson(`/api/documents/${staleProcId}/recovery`, {
      token: 'tok-hr-owner',
    });
    expect(staleRecoveryInfo.status).toBe(200);
    expect(staleRecoveryInfo.json.data.recovery.isStaleProcessing).toBe(true);
    expect(staleRecoveryInfo.json.data.recovery.recoveryMode).toBe('RESELECT_FILE');

    const staleResume = await apiResumeWithFile(
      'tok-hr-owner',
      staleProcId,
      staleProcBuf,
      'stale_guideline.txt',
      'text/plain'
    );
    expect(staleResume.status).toBe(200);
    expect(staleResume.json.data.document.id).toBe(staleProcId);
    expect(staleResume.json.data.document.status).toBe('PENDING_APPROVAL');
    expect(staleResume.json.data.document.stagingIndexGeneration).toBe(2);
  });

  it('Frozen 3-role shared/authorization contract enforces strict role, department, and active membership boundaries', async () => {
    const authz = await import('../shared/authorization.ts');

    const adminMember: Member = {
      uid: 'uid_admin',
      orgId: 'org_nova',
      verifiedEmail: 'admin@novatech.example',
      displayName: 'Admin',
      role: 'ADMIN',
      departmentId: 'dept_general',
      ownerDepartmentIds: [],
      active: true,
      invitationId: '',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const hrOwner: Member = {
      uid: 'uid_hr_owner',
      orgId: 'org_nova',
      verifiedEmail: 'richard@novatech.example',
      displayName: 'Richard',
      role: 'OWNER',
      departmentId: 'dept_hr',
      ownerDepartmentIds: ['dept_hr'],
      active: true,
      invitationId: 'inv_1',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const inactiveHrOwner: Member = { ...hrOwner, active: false };
    const employee: Member = {
      uid: 'uid_emp',
      orgId: 'org_nova',
      verifiedEmail: 'emp@novatech.example',
      displayName: 'Emma',
      role: 'EMPLOYEE',
      departmentId: 'dept_hr',
      ownerDepartmentIds: [],
      active: true,
      invitationId: 'inv_2',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const hrUploadedDoc: KnowledgeDocument = {
      id: 'doc_hr_uploaded',
      orgId: 'org_nova',
      title: 'HR Leave Policy',
      category: 'POLICY',
      sourceType: 'PDF',
      fileName: 'NovaTech_HR_Leave_Policy_v1.pdf',
      ownerDepartmentId: 'dept_hr',
      responsibleOwnerId: 'uid_hr_owner',
      audience: 'ORG',
      allowedUserIds: [],
      publishedAllowedUserIds: [],
      policyKey: 'hr-leave-policy',
      version: '1.0',
      effectiveFrom: '2026-01-01',
      effectiveTo: '',
      supersedesId: '',
      supersededById: '',
      status: 'UPLOADED',
      contentHash: 'a'.repeat(64),
      operationId: 'op_1',
      activeIndexGeneration: 0,
      stagingIndexGeneration: 0,
      chunkCount: 0,
      embeddingModel: '',
      embeddingDimensions: 0,
      sourceMetadata: { sizeBytes: 1024, mimeType: 'application/pdf' },
      errorCode: '',
      errorMessage: '',
      rejectionReason: '',
      createdBy: 'uid_hr_owner',
      approvedBy: '',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const itUploadedDoc: KnowledgeDocument = {
      ...hrUploadedDoc,
      id: 'doc_it_uploaded',
      ownerDepartmentId: 'dept_it',
      createdBy: 'uid_it_owner',
    };
    const adminConnectorDoc: KnowledgeDocument = {
      ...hrUploadedDoc,
      id: 'doc_conn',
      sourceType: 'JSON_CONNECTOR',
      createdBy: 'uid_admin',
    };

    // Richard (active HR OWNER) can manage/run/cancel/archive HR docs, never IT docs
    expect(authz.canManageDepartmentDocument(hrOwner, hrUploadedDoc)).toBe(true);
    expect(authz.canRunDocumentPipeline(hrOwner, hrUploadedDoc)).toBe(true);
    expect(authz.canCancelIncompleteUpload(hrOwner, hrUploadedDoc)).toBe(true);
    expect(authz.canManageDepartmentDocument(hrOwner, itUploadedDoc)).toBe(false);
    expect(authz.canRunDocumentPipeline(hrOwner, itUploadedDoc)).toBe(false);

    // Inactive owner loses all access immediately
    expect(authz.canManageDepartmentDocument(inactiveHrOwner, hrUploadedDoc)).toBe(false);
    expect(authz.canRunDocumentPipeline(inactiveHrOwner, hrUploadedDoc)).toBe(false);

    // Admin cannot approve/archive/edit departmental PDFs, can only run/edit own JSON_CONNECTOR
    expect(authz.canManageDepartmentDocument(adminMember, hrUploadedDoc)).toBe(false);
    expect(authz.canRunDocumentPipeline(adminMember, hrUploadedDoc)).toBe(false);
    expect(authz.canEditDocumentMetadata(adminMember, hrUploadedDoc)).toBe(false);
    expect(authz.canArchiveDocument(adminMember, hrUploadedDoc)).toBe(false);
    expect(authz.canRunDocumentPipeline(adminMember, adminConnectorDoc)).toBe(true);
    expect(authz.canEditDocumentMetadata(adminMember, adminConnectorDoc)).toBe(true);
    expect(authz.canArchiveDocument(adminMember, adminConnectorDoc)).toBe(false);

    // Employee has zero management/pipeline permissions and only reads PUBLISHED matching docs
    expect(authz.canManageDepartmentDocument(employee, hrUploadedDoc)).toBe(false);
    expect(authz.canMemberViewDocument(employee, hrUploadedDoc)).toBe(false);
    expect(authz.canMemberViewDocument(employee, { ...hrUploadedDoc, status: 'PUBLISHED' })).toBe(true);
  });

  it('Stale PROCESSING recovery completes full lifecycle to PUBLISHED and supports clean Cancel Upload to ARCHIVED', async () => {
    const v1Sample = (await generateSyntheticSampleFile('hr-leave-policy-v1'))!;
    const crypto = await import('node:crypto');
    const v1Hash = crypto.createHash('sha256').update(v1Sample.buffer).digest('hex');
    const staleIso = new Date(Date.now() - 5 * 60 * 1000).toISOString();

    const makeStaleProc = (id: string, title: string, contentHash: string): Record<string, unknown> => ({
      id,
      orgId: 'org_nova',
      title,
      category: 'POLICY',
      sourceType: 'PDF',
      fileName: v1Sample.info.fileName,
      ownerDepartmentId: 'dept_hr',
      responsibleOwnerId: 'uid_hr_owner',
      audience: 'ORG',
      allowedUserIds: [],
      publishedAllowedUserIds: [],
      policyKey: '',
      version: '1.0',
      effectiveFrom: '2026-01-01',
      effectiveTo: '',
      supersedesId: '',
      supersededById: '',
      status: 'PROCESSING',
      contentHash,
      operationId: `op_${id}`,
      activeIndexGeneration: 0,
      stagingIndexGeneration: 1,
      chunkCount: 0,
      embeddingModel: '',
      embeddingDimensions: 0,
      sourceMetadata: { sizeBytes: v1Sample.buffer.length, mimeType: 'application/pdf' },
      errorCode: '',
      errorMessage: '',
      rejectionReason: '',
      createdBy: 'uid_hr_owner',
      approvedBy: '',
      createdAt: staleIso,
      updatedAt: staleIso,
    });

    // 1. Stale PROCESSING doc (chunkCount=0, stagingIndexGeneration=1) resumes with reselected PDF -> PENDING_APPROVAL -> PUBLISHED
    const resumeDocId = 'doc_stale_proc_publish';
    store.set(
      `organizations/org_nova/documents/${resumeDocId}`,
      makeStaleProc(resumeDocId, 'Leave_Policy_v1', v1Hash)
    );

    const resumed = await apiResumeWithFile(
      'tok-hr-owner',
      resumeDocId,
      v1Sample.buffer,
      v1Sample.info.fileName,
      v1Sample.contentType
    );
    expect(resumed.status).toBe(200);
    expect(resumed.json.data.document.status).toBe('PENDING_APPROVAL');
    expect(resumed.json.data.document.stagingIndexGeneration).toBe(2);
    expect(resumed.json.data.document.chunkCount).toBeGreaterThanOrEqual(1);

    const approved = await apiJson(`/api/documents/${resumeDocId}/approve`, {
      method: 'POST',
      token: 'tok-hr-owner',
    });
    expect(approved.status).toBe(200);
    expect(approved.json.data.document.status).toBe('PUBLISHED');
    expect(approved.json.data.document.activeIndexGeneration).toBe(2);

    // 2. Stale PROCESSING doc can also be cleanly cancelled -> ARCHIVED
    const cancelDocId = 'doc_stale_proc_cancel';
    store.set(
      `organizations/org_nova/documents/${cancelDocId}`,
      makeStaleProc(cancelDocId, 'Leave_Policy_v1_Cancel', 'b'.repeat(64))
    );

    const cancelled = await apiJson(`/api/documents/${cancelDocId}/cancel`, {
      method: 'POST',
      token: 'tok-hr-owner',
    });
    expect(cancelled.status).toBe(200);
    expect(cancelled.json.data.document.status).toBe('ARCHIVED');
    expect(cancelled.json.data.document.errorCode).toBe('UPLOAD_CANCELLED');
    expect(cancelled.json.data.document.activeIndexGeneration).toBe(0);
  });
});


