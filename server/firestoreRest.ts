import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getServerConfig } from './config.ts';

export class FirestoreRestError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly retryable: boolean;
  public readonly operation?: string;

  constructor(
    status: number,
    code: string,
    message: string,
    retryable = false,
    operation?: string
  ) {
    super(message);
    this.name = 'FirestoreRestError';
    this.status = status;
    this.code = code;
    this.retryable = retryable;
    this.operation = operation;
  }
}

type FirestoreValue =
  | { stringValue: string }
  | { booleanValue: boolean }
  | { integerValue: string }
  | { doubleValue: number }
  | { timestampValue: string }
  | { nullValue: null }
  | { arrayValue: { values?: FirestoreValue[] } }
  | { mapValue: { fields?: Record<string, FirestoreValue> } };

interface FirestoreDocumentRaw {
  name?: string;
  fields?: Record<string, FirestoreValue>;
  createTime?: string;
  updateTime?: string;
}

export interface CommitWrite {
  type: 'create' | 'update';
  path: string;
  fields: Record<string, unknown>;
  serverTimestamps?: string[];
  updateMask?: string[];
}

export interface QueryFilter {
  field: string;
  op: 'EQUAL' | 'NOT_EQUAL' | 'IN' | 'ARRAY_CONTAINS';
  value: unknown;
}

function getBaseUrls() {
  const config = getServerConfig();
  if (!config.firebase?.projectId || !config.firebase?.firestoreDatabaseId) {
    throw new FirestoreRestError(
      503,
      'FIREBASE_NOT_CONFIGURED',
      'Database configuration is not available.',
      false
    );
  }
  const dbPath = `projects/${config.firebase.projectId}/databases/${config.firebase.firestoreDatabaseId}`;
  const docRoot = `${dbPath}/documents`;
  const apiBase = `https://firestore.googleapis.com/v1/${docRoot}`;
  return { dbPath, docRoot, apiBase };
}

export function encodeValue(val: unknown): FirestoreValue {
  if (val === null || val === undefined) {
    return { nullValue: null };
  }
  if (typeof val === 'string') {
    return { stringValue: val };
  }
  if (typeof val === 'boolean') {
    return { booleanValue: val };
  }
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) {
      return { integerValue: '0' };
    }
    if (Number.isInteger(val)) {
      return { integerValue: String(val) };
    }
    return { doubleValue: val };
  }
  if (val instanceof Date) {
    return { timestampValue: val.toISOString() };
  }
  if (Array.isArray(val)) {
    if (val.length === 0) {
      return { arrayValue: {} };
    }
    return {
      arrayValue: {
        values: val.map((item) => encodeValue(item)),
      },
    };
  }
  if (typeof val === 'object') {
    const fields: Record<string, FirestoreValue> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v !== undefined) {
        fields[k] = encodeValue(v);
      }
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

export function decodeValue(val: FirestoreValue | undefined): unknown {
  if (!val) return undefined;
  if ('stringValue' in val) return val.stringValue;
  if ('booleanValue' in val) return val.booleanValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return val.doubleValue;
  if ('timestampValue' in val) return val.timestampValue;
  if ('nullValue' in val) return null;
  if ('arrayValue' in val) {
    return (val.arrayValue.values ?? []).map((item) => decodeValue(item));
  }
  if ('mapValue' in val) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val.mapValue.fields ?? {})) {
      out[k] = decodeValue(v);
    }
    return out;
  }
  return undefined;
}

export function decodeDocument<T = Record<string, unknown>>(doc: FirestoreDocumentRaw): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc.fields ?? {})) {
    out[k] = decodeValue(v);
  }
  return out as T;
}

function encodeFields(obj: Record<string, unknown>): Record<string, FirestoreValue> {
  const fields: Record<string, FirestoreValue> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      fields[k] = encodeValue(v);
    }
  }
  return fields;
}

function describeDeniedContext(context: string): string {
  if (context.includes('/chunks/')) {
    return 'saving or reading searchable document chunks';
  }
  if (context.includes('/documents/') && context.startsWith('COMMIT [update:')) {
    return 'updating the document record';
  }
  if (context.includes('/documents/') && context.startsWith('COMMIT [create:')) {
    return 'creating the document record';
  }
  if (context.includes('/documents') && context.startsWith('QUERY ')) {
    return 'listing permitted organisation documents';
  }
  if (context.includes('/documents/') && context.startsWith('GET ')) {
    return 'reading this document';
  }
  if (context.includes('/auditLogs/')) {
    return 'recording an organisation audit entry';
  }
  if (context.includes('/members/')) {
    return 'accessing organisation membership records';
  }
  if (context.includes('/departments')) {
    return 'accessing organisation departments';
  }
  if (context.includes('/connectors')) {
    return 'accessing internal system connectors';
  }
  if (context.includes('/qaLogs')) {
    return 'recording or reading Q&A activity logs';
  }
  if (context.includes('/escalations')) {
    return 'updating or viewing question escalations';
  }
  if (context.includes('/savedAnswers')) {
    return 'managing your saved answers';
  }
  if (context.includes('invitations')) {
    return 'accessing organisation invitations';
  }
  return 'accessing this organisation resource';
}

export function appendDevPermissionDiagnostic(line: string): void {
  if (process.env.NODE_ENV === 'production') return;
  try {
    const entry = `${new Date().toISOString()} ${line}\n`;
    fs.appendFileSync(path.join(os.tmpdir(), 'zbrain-firestore-403.log'), entry, {
      encoding: 'utf8',
      mode: 0o600,
    });
  } catch {
    // Non-fatal diagnostic sink
  }
}

async function mapHttpError(res: Response, context: string): Promise<FirestoreRestError> {
  let statusText = res.statusText;
  let firestoreStatus = 'FIRESTORE_ERROR';
  try {
    const parsed = (await res.json()) as {
      error?: { status?: string; message?: string };
    };
    if (parsed?.error?.status) firestoreStatus = parsed.error.status;
    if (parsed?.error?.message) statusText = parsed.error.message;
  } catch {
    // keep default statusText
  }

  const logLine = `[Z-Brain Firestore] ${context} failed (http=${res.status}, status=${firestoreStatus}, detail=${statusText.slice(0, 180)})`;
  console.error(logLine);

  if (res.status === 401) {
    return new FirestoreRestError(401, 'UNAUTHENTICATED', 'Authentication token is invalid or expired.', false, context);
  }
  if (res.status === 403 || firestoreStatus === 'PERMISSION_DENIED') {
    appendDevPermissionDiagnostic(logLine);
    const actionLabel = describeDeniedContext(context);
    return new FirestoreRestError(
      403,
      'ORG_ACCESS_DENIED',
      `Permission denied while ${actionLabel}. Only an active member with the required role and department authority can perform this action.`,
      false,
      context
    );
  }
  if (res.status === 404 || firestoreStatus === 'NOT_FOUND') {
    return new FirestoreRestError(404, 'NOT_FOUND', 'Requested resource was not found.', false, context);
  }
  if (res.status === 409 || firestoreStatus === 'ALREADY_EXISTS' || firestoreStatus === 'ABORTED') {
    return new FirestoreRestError(409, 'CONFLICT', 'Resource state conflict. Please refresh and try again.', true, context);
  }
  if (res.status === 429 || firestoreStatus === 'RESOURCE_EXHAUSTED') {
    return new FirestoreRestError(
      429,
      'QUOTA_EXCEEDED',
      'Database daily free-tier quota exceeded. Quota resets daily at midnight Pacific.',
      false,
      context
    );
  }
  return new FirestoreRestError(
    503,
    'DATABASE_UNAVAILABLE',
    `Database service temporarily unavailable (${statusText}).`,
    true,
    context
  );
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = 10000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') {
      throw new FirestoreRestError(503, 'DATABASE_TIMEOUT', 'Database request timed out.', true);
    }
    throw new FirestoreRestError(503, 'DATABASE_NETWORK_ERROR', 'Unable to reach database service.', true);
  } finally {
    clearTimeout(timer);
  }
}

export async function getFirestoreDoc<T>(idToken: string, docPath: string): Promise<T | null> {
  const { apiBase } = getBaseUrls();
  const cleanPath = docPath.replace(/^\/+/, '');
  const res = await fetchWithTimeout(`${apiBase}/${cleanPath}`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${idToken}`,
      Accept: 'application/json',
    },
  });

  if (res.status === 404) {
    return null;
  }
  if (!res.ok) {
    throw await mapHttpError(res, `GET ${cleanPath}`);
  }
  const raw = (await res.json()) as FirestoreDocumentRaw;
  return decodeDocument<T>(raw);
}

export async function queryFirestoreCollection<T>(
  idToken: string,
  parentPath: string,
  collectionId: string,
  filters: QueryFilter[],
  limitCount = 100
): Promise<T[]> {
  const { apiBase } = getBaseUrls();
  const cleanParent = parentPath.replace(/^\/+|\/+$/g, '');
  const queryUrl = cleanParent ? `${apiBase}/${cleanParent}:runQuery` : `${apiBase}:runQuery`;

  const fieldFilters = filters.map((f) => ({
    fieldFilter: {
      field: { fieldPath: f.field },
      op: f.op,
      value: encodeValue(f.value),
    },
  }));

  const whereClause =
    fieldFilters.length === 0
      ? undefined
      : fieldFilters.length === 1
        ? fieldFilters[0]
        : {
            compositeFilter: {
              op: 'AND',
              filters: fieldFilters,
            },
          };

  const body = {
    structuredQuery: {
      from: [{ collectionId }],
      ...(whereClause ? { where: whereClause } : {}),
      limit: Math.min(Math.max(limitCount, 1), 200),
    },
  };

  const res = await fetchWithTimeout(queryUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    throw await mapHttpError(res, `QUERY ${cleanParent || 'root'}/${collectionId}`);
  }

  const rows = (await res.json()) as Array<{ document?: FirestoreDocumentRaw }>;
  const results: T[] = [];
  for (const row of rows) {
    if (row.document?.fields) {
      results.push(decodeDocument<T>(row.document));
    }
  }
  return results;
}

export async function commitFirestoreWrites(idToken: string, writes: CommitWrite[]): Promise<void> {
  const { docRoot, apiBase } = getBaseUrls();
  const formattedWrites = writes.map((w) => {
    const cleanPath = w.path.replace(/^\/+/, '');
    const fullDocName = `${docRoot}/${cleanPath}`;
    const updateTransforms = (w.serverTimestamps ?? []).map((fieldPath) => ({
      fieldPath,
      setToServerValue: 'REQUEST_TIME',
    }));

    const payload: Record<string, unknown> = {
      update: {
        name: fullDocName,
        fields: encodeFields(w.fields),
      },
      currentDocument: w.type === 'create' ? { exists: false } : { exists: true },
    };

    if (w.type === 'update' && w.updateMask && w.updateMask.length > 0) {
      payload.updateMask = { fieldPaths: w.updateMask };
    }
    if (updateTransforms.length > 0) {
      payload.updateTransforms = updateTransforms;
    }

    return payload;
  });

  const res = await fetchWithTimeout(`${apiBase}:commit`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ writes: formattedWrites }),
  });

  if (!res.ok) {
    if (res.status === 403) {
      const shapeSummary = formattedWrites
        .map((fw, idx) => {
          const w = writes[idx];
          const upd = (fw.update as { fields?: Record<string, FirestoreValue> })?.fields ?? {};
          const fieldShapes = Object.entries(upd)
            .map(([k, v]) => `${k}:${Object.keys(v)[0] ?? 'unknown'}`)
            .join(',');
          return `{type:${w.type},path:${w.path},fields:[${fieldShapes}],mask:[${(w.updateMask ?? []).join(',')}],transforms:[${(w.serverTimestamps ?? []).join(',')}]}`;
        })
        .join('; ');
      const wireDiag = `[Z-Brain FirestoreWire403] ${shapeSummary}`;
      console.error(wireDiag);
      appendDevPermissionDiagnostic(wireDiag);
    }
    const summaryPaths = writes.map((w) => `${w.type}:${w.path}`).join(', ');
    throw await mapHttpError(res, `COMMIT [${summaryPaths}]`);
  }
}

export async function deleteFirestoreDoc(idToken: string, docPath: string): Promise<void> {
  const { apiBase } = getBaseUrls();
  const cleanPath = docPath.replace(/^\/+/, '');
  const res = await fetchWithTimeout(`${apiBase}/${cleanPath}`, {
    method: 'DELETE',
    headers: {
      Authorization: `Bearer ${idToken}`,
      Accept: 'application/json',
    },
  });

  if (res.status === 404) {
    return;
  }
  if (!res.ok) {
    throw await mapHttpError(res, `DELETE ${cleanPath}`);
  }
}

