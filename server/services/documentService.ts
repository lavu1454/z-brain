import crypto from 'node:crypto';
import {
  BLUEPRINT_LIMITS,
  type Department,
  type DocumentAudience,
  type DocumentCategory,
  type DocumentChunk,
  type DocumentRecoveryStatus,
  type DocumentStatus,
  type KnowledgeDocument,
  type Member,
  type SourceChunkView,
  type SourceMetadata,
  type SourceViewerPayload,
} from '../../shared/types.ts';
import {
  canEditDocumentMetadata,
  canMemberReadByAudience,
  canMemberReadChunks,
  canMemberViewDocument,
  canRunDocumentPipeline,
  canUploadToDepartment,
  isOwnerOfDepartment,
} from '../../shared/authorization.ts';
import {
  appendDevPermissionDiagnostic,
  commitFirestoreWrites,
  FirestoreRestError,
  getFirestoreDoc,
  queryFirestoreCollection,
  type CommitWrite,
  type QueryFilter,
} from '../firestoreRest.ts';
import type { RequestAuthContext } from '../middleware/auth.ts';
import {
  DocumentParseError,
  parseUploadedDocument,
  type ParsedChunkDraft,
  type ParsedDocumentResult,
} from './documentParser.ts';
import {
  EmbeddingServiceError,
  generateEmbeddings,
  type EmbedTextsFn,
} from './embeddingService.ts';

export class DocumentServiceError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly retryable: boolean;

  constructor(status: number, code: string, message: string, retryable = false) {
    super(message);
    this.name = 'DocumentServiceError';
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }
}

export interface DocumentStoreAdapter {
  getDoc: <T>(idToken: string, docPath: string) => Promise<T | null>;
  queryCollection: <T>(
    idToken: string,
    parentPath: string,
    collectionId: string,
    filters: QueryFilter[],
    limitCount?: number
  ) => Promise<T[]>;
  commit: (idToken: string, writes: CommitWrite[]) => Promise<void>;
}

export interface DocumentServiceDeps {
  store?: DocumentStoreAdapter;
  embedTexts?: EmbedTextsFn;
  now?: () => Date;
}

const defaultStore: DocumentStoreAdapter = {
  getDoc: getFirestoreDoc,
  queryCollection: queryFirestoreCollection,
  commit: commitFirestoreWrites,
};

function getDeps(deps?: DocumentServiceDeps): Required<DocumentServiceDeps> {
  return {
    store: deps?.store ?? defaultStore,
    embedTexts: deps?.embedTexts ?? generateEmbeddings,
    now: deps?.now ?? (() => new Date()),
  };
}

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

// Transient, memory-bounded recovery cache for recently uploaded files (no paid Cloud Storage needed).
// Evicts automatically once PENDING_APPROVAL/ARCHIVED is reached or after 30 minutes.
interface CachedRecoveryFile {
  buffer: Buffer;
  originalname: string;
  mimetype: string;
  storedAtMs: number;
}

const RECOVERY_CACHE_MAX_ENTRIES = 10;
const RECOVERY_CACHE_TTL_MS = 30 * 60 * 1000;
const recoveryFileCache = new Map<string, CachedRecoveryFile>();

function recoveryCacheKey(orgId: string, docId: string): string {
  return `${orgId}:${docId}`;
}

function pruneRecoveryCache(nowMs: number): void {
  for (const [key, entry] of recoveryFileCache.entries()) {
    if (nowMs - entry.storedAtMs > RECOVERY_CACHE_TTL_MS) {
      recoveryFileCache.delete(key);
    }
  }
  while (recoveryFileCache.size > RECOVERY_CACHE_MAX_ENTRIES) {
    const oldestKey = recoveryFileCache.keys().next().value;
    if (!oldestKey) break;
    recoveryFileCache.delete(oldestKey);
  }
}

export function cacheRecoveryFile(
  orgId: string,
  docId: string,
  file: { buffer: Buffer; originalname: string; mimetype: string },
  nowMs = Date.now()
): void {
  const key = recoveryCacheKey(orgId, docId);
  recoveryFileCache.delete(key);
  recoveryFileCache.set(key, {
    buffer: file.buffer,
    originalname: file.originalname,
    mimetype: file.mimetype,
    storedAtMs: nowMs,
  });
  pruneRecoveryCache(nowMs);
}

export function getCachedRecoveryFile(
  orgId: string,
  docId: string,
  nowMs = Date.now()
): { buffer: Buffer; originalname: string; mimetype: string } | null {
  const key = recoveryCacheKey(orgId, docId);
  const entry = recoveryFileCache.get(key);
  if (!entry) return null;
  if (nowMs - entry.storedAtMs > RECOVERY_CACHE_TTL_MS) {
    recoveryFileCache.delete(key);
    return null;
  }
  return {
    buffer: entry.buffer,
    originalname: entry.originalname,
    mimetype: entry.mimetype,
  };
}

export function clearCachedRecoveryFile(orgId: string, docId: string): void {
  recoveryFileCache.delete(recoveryCacheKey(orgId, docId));
}

export function clearAllRecoveryFileCache(): void {
  recoveryFileCache.clear();
}

async function withBoundedTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  onTimeout: () => Error
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(onTimeout()), timeoutMs);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const REQUIRED_DOCUMENT_SCHEMA_KEYS = [
  'id',
  'orgId',
  'title',
  'category',
  'sourceType',
  'fileName',
  'ownerDepartmentId',
  'responsibleOwnerId',
  'audience',
  'allowedUserIds',
  'publishedAllowedUserIds',
  'policyKey',
  'version',
  'effectiveFrom',
  'effectiveTo',
  'supersedesId',
  'supersededById',
  'status',
  'contentHash',
  'operationId',
  'activeIndexGeneration',
  'stagingIndexGeneration',
  'chunkCount',
  'embeddingModel',
  'embeddingDimensions',
  'sourceMetadata',
  'errorCode',
  'errorMessage',
  'rejectionReason',
  'createdBy',
  'approvedBy',
  'createdAt',
  'updatedAt',
] as const;

const ALLOWED_DOCUMENT_SCHEMA_KEYS = new Set<string>([
  ...REQUIRED_DOCUMENT_SCHEMA_KEYS,
  'approvedAt',
]);

function findDocumentRuleViolations(doc: KnowledgeDocument): string[] {
  const issues: string[] = [];
  const raw = doc as unknown as Record<string, unknown>;
  const validCategories = new Set([
    'POLICY',
    'GUIDE',
    'TRAINING',
    'ANNOUNCEMENT',
    'FINANCIAL',
    'SYSTEM_RECORD',
    'APPROVED_QA',
  ]);
  const validSourceTypes = new Set([
    'PDF',
    'DOCX',
    'XLSX',
    'EML',
    'TXT',
    'JSON_CONNECTOR',
    'APPROVED_QA',
  ]);
  const validAudiences = new Set(['ORG', 'DEPARTMENT', 'RESTRICTED']);
  const validStatuses = new Set([
    'UPLOADED',
    'PROCESSING',
    'PENDING_APPROVAL',
    'PUBLISHED',
    'FAILED',
    'REJECTED',
    'SUPERSEDED',
    'ARCHIVED',
  ]);
  if (typeof doc.id !== 'string' || doc.id.length < 1 || doc.id.length > 128) issues.push('id');
  if (typeof doc.orgId !== 'string' || doc.orgId.length < 1 || doc.orgId.length > 128) issues.push('orgId');
  if (typeof doc.title !== 'string' || doc.title.length < 2 || doc.title.length > 160) issues.push('title');
  if (!validCategories.has(doc.category)) issues.push('category');
  if (!validSourceTypes.has(doc.sourceType)) issues.push('sourceType');
  if (typeof doc.fileName !== 'string' || doc.fileName.length < 1 || doc.fileName.length > 200) issues.push('fileName');
  if (typeof doc.ownerDepartmentId !== 'string' || doc.ownerDepartmentId.length < 1 || doc.ownerDepartmentId.length > 128) issues.push('ownerDepartmentId');
  if (typeof doc.responsibleOwnerId !== 'string' || doc.responsibleOwnerId.length > 128) issues.push('responsibleOwnerId');
  if (!validAudiences.has(doc.audience)) issues.push('audience');
  if (!Array.isArray(doc.allowedUserIds) || doc.allowedUserIds.length > 50) issues.push('allowedUserIds');
  if (!Array.isArray(raw.publishedAllowedUserIds) || raw.publishedAllowedUserIds.length > 50) issues.push('publishedAllowedUserIds');
  if (doc.audience !== 'RESTRICTED' && Array.isArray(doc.allowedUserIds) && doc.allowedUserIds.length > 0) issues.push('allowedUserIds_nonRestricted');
  const pubAllowed = Array.isArray(raw.publishedAllowedUserIds) ? raw.publishedAllowedUserIds : [];
  if (doc.status === 'PUBLISHED' && doc.audience === 'RESTRICTED') {
    if (JSON.stringify(pubAllowed) !== JSON.stringify(doc.allowedUserIds)) issues.push('publishedAllowedUserIds_mirror');
  } else if (pubAllowed.length !== 0) {
    issues.push('publishedAllowedUserIds_nonZero');
  }
  if (typeof doc.policyKey !== 'string' || doc.policyKey.length > 80) issues.push('policyKey');
  if (typeof doc.version !== 'string' || doc.version.length < 1 || doc.version.length > 40) issues.push('version');
  if (typeof doc.effectiveFrom !== 'string' || doc.effectiveFrom.length !== 10) issues.push('effectiveFrom');
  if (typeof doc.effectiveTo !== 'string' || (doc.effectiveTo.length !== 0 && doc.effectiveTo.length !== 10)) issues.push('effectiveTo');
  if (typeof doc.supersedesId !== 'string' || doc.supersedesId.length > 128) issues.push('supersedesId');
  if (typeof doc.supersededById !== 'string' || doc.supersededById.length > 128) issues.push('supersededById');
  if (!validStatuses.has(doc.status)) issues.push('status');
  if (typeof doc.contentHash !== 'string' || doc.contentHash.length !== 64) issues.push('contentHash');
  if (typeof doc.operationId !== 'string' || doc.operationId.length < 1 || doc.operationId.length > 128) issues.push('operationId');
  if (!Number.isInteger(doc.activeIndexGeneration) || doc.activeIndexGeneration < 0 || doc.activeIndexGeneration > 1000) issues.push('activeIndexGeneration');
  if (!Number.isInteger(doc.stagingIndexGeneration) || doc.stagingIndexGeneration < 0 || doc.stagingIndexGeneration > 1000) issues.push('stagingIndexGeneration');
  if (!Number.isInteger(doc.chunkCount) || doc.chunkCount < 0 || doc.chunkCount > 100) issues.push('chunkCount');
  if (typeof doc.embeddingModel !== 'string' || doc.embeddingModel.length > 80) issues.push('embeddingModel');
  if (!Number.isInteger(doc.embeddingDimensions) || (doc.embeddingDimensions !== 0 && doc.embeddingDimensions !== 768)) issues.push('embeddingDimensions');
  if (!doc.sourceMetadata || typeof doc.sourceMetadata !== 'object' || Object.keys(doc.sourceMetadata).length > 20) issues.push('sourceMetadata');
  if (typeof doc.errorCode !== 'string' || doc.errorCode.length > 80) issues.push('errorCode');
  if (typeof doc.errorMessage !== 'string' || doc.errorMessage.length > 400) issues.push('errorMessage');
  if (typeof doc.rejectionReason !== 'string' || doc.rejectionReason.length > 400) issues.push('rejectionReason');
  if (typeof doc.createdBy !== 'string' || doc.createdBy.length < 1 || doc.createdBy.length > 128) issues.push('createdBy');
  if (typeof doc.approvedBy !== 'string' || doc.approvedBy.length > 128) issues.push('approvedBy');
  if ('approvedAt' in raw && typeof raw.approvedAt !== 'string') issues.push('approvedAt');
  if (typeof doc.createdAt !== 'string' || doc.createdAt.length === 0) issues.push('createdAt');
  if (typeof doc.updatedAt !== 'string' || doc.updatedAt.length === 0) issues.push('updatedAt');
  return issues;
}

async function logDocumentPermissionDiagnostic(
  stage: string,
  member: Member,
  doc: KnowledgeDocument | null,
  err: unknown,
  opts?: {
    store?: DocumentStoreAdapter;
    idToken?: string;
    docPath?: string;
    writeFieldsKeys?: string[];
    updateMask?: string[];
  }
): Promise<void> {
  if (!(err instanceof FirestoreRestError) || err.status !== 403) return;
  let liveDoc = doc;
  if (opts?.store && opts.idToken && opts.docPath) {
    try {
      const fresh = await opts.store.getDoc<KnowledgeDocument>(opts.idToken, opts.docPath);
      if (fresh) liveDoc = fresh;
    } catch {
      // Keep fallback snapshot
    }
  }
  const rawObj = (liveDoc ?? {}) as unknown as Record<string, unknown>;
  const presentKeys = Object.keys(rawObj);
  const missingKeys = liveDoc
    ? REQUIRED_DOCUMENT_SCHEMA_KEYS.filter((k) => !(k in rawObj))
    : [];
  const extraKeys = liveDoc
    ? presentKeys.filter((k) => !ALLOWED_DOCUMENT_SCHEMA_KEYS.has(k))
    : [];
  const schemaIssues = liveDoc ? findDocumentRuleViolations(liveDoc) : [];
  const metaKeysList =
    liveDoc?.sourceMetadata && typeof liveDoc.sourceMetadata === 'object'
      ? Object.keys(liveDoc.sourceMetadata)
      : [];
  const metaValueTypes =
    liveDoc?.sourceMetadata && typeof liveDoc.sourceMetadata === 'object'
      ? Object.entries(liveDoc.sourceMetadata)
          .map(([k, v]) => {
            if (typeof v === 'number') return `${k}:${Number.isInteger(v) ? 'int' : 'float'}`;
            if (Array.isArray(v)) return `${k}:array(${v.length})`;
            return `${k}:${typeof v}`;
          })
          .join(',')
      : '';
  const summary = [
    `[Z-Brain Doc403] stage=${stage}`,
    `role=${member.role}`,
    `active=${String(member.active)}`,
    `memberDept=${member.departmentId}`,
    `ownerDepts=[${(member.ownerDepartmentIds ?? []).join(',')}]`,
    liveDoc ? `docId=${liveDoc.id}` : 'docId=none',
    liveDoc ? `docDept=${liveDoc.ownerDepartmentId}` : '',
    liveDoc ? `docStatus=${liveDoc.status}` : '',
    liveDoc ? `docAudience=${liveDoc.audience}` : '',
    liveDoc ? `stagingGen=${String(liveDoc.stagingIndexGeneration)}` : '',
    liveDoc ? `activeGen=${String(liveDoc.activeIndexGeneration)}` : '',
    liveDoc ? `chunkCount=${String(liveDoc.chunkCount)}` : '',
    liveDoc ? `embDim=${String(liveDoc.embeddingDimensions)}` : '',
    liveDoc ? `sourceType=${String(liveDoc.sourceType)}` : '',
    liveDoc ? `approvedByLen=${String(liveDoc.approvedBy ?? '').length}` : '',
    liveDoc ? `hasApprovedAt=${String('approvedAt' in rawObj)}` : '',
    liveDoc ? `hasCreatedAt=${String(Boolean(liveDoc.createdAt))}` : '',
    liveDoc ? `hasUpdatedAt=${String(Boolean(liveDoc.updatedAt))}` : '',
    liveDoc ? `policyKeyLen=${String(liveDoc.policyKey ?? '').length}` : '',
    liveDoc ? `versionLen=${String(liveDoc.version ?? '').length}` : '',
    liveDoc ? `supersedesLen=${String(liveDoc.supersedesId ?? '').length}` : '',
    liveDoc ? `supersededByLen=${String(liveDoc.supersededById ?? '').length}` : '',
    liveDoc ? `createdByEqUid=${String(liveDoc.createdBy === member.uid)}` : '',
    liveDoc ? `opIdLen=${String(liveDoc.operationId ?? '').length}` : '',
    liveDoc ? `fileNameLen=${String(liveDoc.fileName ?? '').length}` : '',
    liveDoc ? `effectiveFrom=${String(liveDoc.effectiveFrom ?? '')}` : '',
    liveDoc ? `effectiveTo=${String(liveDoc.effectiveTo ?? '')}` : '',
    liveDoc ? `hashLen=${String(liveDoc.contentHash ?? '').length}` : '',
    liveDoc ? `metaKeys=${metaKeysList.length}[${metaValueTypes || metaKeysList.join(',')}]` : '',
    opts?.writeFieldsKeys ? `writeFields=[${opts.writeFieldsKeys.join(',')}]` : '',
    opts?.updateMask ? `updateMask=[${opts.updateMask.join(',')}]` : '',
    missingKeys.length > 0 ? `missingKeys=[${missingKeys.join(',')}]` : 'missingKeys=[]',
    extraKeys.length > 0 ? `extraKeys=[${extraKeys.join(',')}]` : 'extraKeys=[]',
    schemaIssues.length > 0 ? `schemaIssues=[${schemaIssues.join(',')}]` : 'schemaIssues=[]',
    `op=${err.operation ?? 'unknown'}`,
  ]
    .filter(Boolean)
    .join(' ');
  console.error(summary);
  appendDevPermissionDiagnostic(summary);
}

function todayIsoUtc(now: Date): string {
  return now.toISOString().slice(0, 10);
}

function makeAuditWrite(
  orgId: string,
  actorId: string,
  action: string,
  targetId: string,
  outcome: 'SUCCESS' | 'DENIED' | 'FAILURE',
  summary: string
): CommitWrite {
  const id = makeId('aud');
  return {
    type: 'create',
    path: `organizations/${orgId}/auditLogs/${id}`,
    fields: {
      id,
      orgId,
      actorId,
      action: action.slice(0, 80),
      targetId: targetId.slice(0, 128),
      outcome,
      summary: summary.slice(0, 240),
    },
    serverTimestamps: ['timestamp'],
  };
}

export {
  canMemberReadByAudience,
  canMemberReadChunks,
  canMemberViewDocument,
  isOwnerOfDepartment,
};

export function isDocumentCurrentlyApplicable(doc: KnowledgeDocument, now = new Date()): boolean {
  if (doc.status !== 'PUBLISHED') return false;
  const today = todayIsoUtc(now);
  if (doc.effectiveFrom && doc.effectiveFrom > today) return false;
  if (doc.effectiveTo && doc.effectiveTo < today) return false;
  return true;
}

/**
 * Lists documents strictly scoped by caller role, department authority, and audience rules.
 * Every Firestore query aligns with the exact clauses in firestore.rules `allow list`.
 */
export async function listPermittedDocuments(
  auth: RequestAuthContext,
  member: Member,
  filters?: { status?: DocumentStatus; departmentId?: string; search?: string },
  deps?: DocumentServiceDeps
): Promise<KnowledgeDocument[]> {
  const { store } = getDeps(deps);
  const parentPath = `organizations/${member.orgId}`;
  const queries: Array<Promise<KnowledgeDocument[]>> = [];

  // Branch 1: Employee & Owner see PUBLISHED documents permitted by their audience
  if (member.role !== 'ADMIN') {
    queries.push(
      store.queryCollection<KnowledgeDocument>(auth.idToken, parentPath, 'documents', [
        { field: 'orgId', op: 'EQUAL', value: member.orgId },
        { field: 'status', op: 'EQUAL', value: 'PUBLISHED' },
        { field: 'audience', op: 'EQUAL', value: 'ORG' },
      ]),
      store.queryCollection<KnowledgeDocument>(auth.idToken, parentPath, 'documents', [
        { field: 'orgId', op: 'EQUAL', value: member.orgId },
        { field: 'status', op: 'EQUAL', value: 'PUBLISHED' },
        { field: 'audience', op: 'EQUAL', value: 'DEPARTMENT' },
        { field: 'ownerDepartmentId', op: 'EQUAL', value: member.departmentId },
      ])
    );
  }

  // Single-filter ARRAY_CONTAINS query for published RESTRICTED docs (requires zero composite index)
  queries.push(
    store.queryCollection<KnowledgeDocument>(auth.idToken, parentPath, 'documents', [
      { field: 'publishedAllowedUserIds', op: 'ARRAY_CONTAINS', value: member.uid },
    ])
  );

  // Branch 2: Knowledge Owner sees all lifecycle states in their owned departments
  if (member.role === 'OWNER') {
    for (const deptId of member.ownerDepartmentIds) {
      queries.push(
        store.queryCollection<KnowledgeDocument>(auth.idToken, parentPath, 'documents', [
          { field: 'orgId', op: 'EQUAL', value: member.orgId },
          { field: 'ownerDepartmentId', op: 'EQUAL', value: deptId },
          { field: 'audience', op: 'EQUAL', value: 'ORG' },
        ]),
        store.queryCollection<KnowledgeDocument>(auth.idToken, parentPath, 'documents', [
          { field: 'orgId', op: 'EQUAL', value: member.orgId },
          { field: 'ownerDepartmentId', op: 'EQUAL', value: deptId },
          { field: 'audience', op: 'EQUAL', value: 'DEPARTMENT' },
        ]),
        store.queryCollection<KnowledgeDocument>(auth.idToken, parentPath, 'documents', [
          { field: 'orgId', op: 'EQUAL', value: member.orgId },
          { field: 'ownerDepartmentId', op: 'EQUAL', value: deptId },
          { field: 'createdBy', op: 'EQUAL', value: member.uid },
        ])
      );
    }
  }

  // Branch 3: Admin sees ORG-wide docs, non-restricted JSON_CONNECTOR imports, and own-department docs
  if (member.role === 'ADMIN') {
    queries.push(
      store.queryCollection<KnowledgeDocument>(auth.idToken, parentPath, 'documents', [
        { field: 'orgId', op: 'EQUAL', value: member.orgId },
        { field: 'audience', op: 'EQUAL', value: 'ORG' },
      ]),
      store.queryCollection<KnowledgeDocument>(auth.idToken, parentPath, 'documents', [
        { field: 'orgId', op: 'EQUAL', value: member.orgId },
        { field: 'sourceType', op: 'EQUAL', value: 'JSON_CONNECTOR' },
        { field: 'audience', op: 'EQUAL', value: 'DEPARTMENT' },
      ]),
      store.queryCollection<KnowledgeDocument>(auth.idToken, parentPath, 'documents', [
        { field: 'orgId', op: 'EQUAL', value: member.orgId },
        { field: 'audience', op: 'EQUAL', value: 'DEPARTMENT' },
        { field: 'ownerDepartmentId', op: 'EQUAL', value: member.departmentId },
      ])
    );
  }

  const settled = await Promise.all(queries);
  const byId = new Map<string, KnowledgeDocument>();
  for (const group of settled) {
    for (const doc of group) {
      if (canMemberViewDocument(member, doc)) {
        byId.set(doc.id, doc);
      }
    }
  }

  let list = Array.from(byId.values());

  // Reconcile any due scheduled replacements when an authorised Knowledge Owner views department docs
  if (member.role === 'OWNER') {
    const { now } = getDeps(deps);
    list = await reconcileDuePublishedReplacements(auth, member, list, now(), store);
  }

  if (filters?.status) {
    list = list.filter((d) => d.status === filters.status);
  }
  if (filters?.departmentId) {
    list = list.filter((d) => d.ownerDepartmentId === filters.departmentId);
  }
  if (filters?.search && filters.search.trim()) {
    const q = filters.search.trim().toLowerCase();
    list = list.filter(
      (d) =>
        d.title.toLowerCase().includes(q) ||
        d.fileName.toLowerCase().includes(q) ||
        d.policyKey.toLowerCase().includes(q) ||
        d.category.toLowerCase().includes(q)
    );
  }

  return list.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
}

async function reconcileDuePublishedReplacements(
  auth: RequestAuthContext,
  member: Member,
  docs: KnowledgeDocument[],
  current: Date,
  store: DocumentStoreAdapter
): Promise<KnowledgeDocument[]> {
  const dueReplacements = docs.filter(
    (d) => d.status === 'PUBLISHED' && Boolean(d.supersedesId) && isDocumentCurrentlyApplicable(d, current)
  );
  if (dueReplacements.length === 0) return docs;

  const docById = new Map<string, KnowledgeDocument>(docs.map((d) => [d.id, d]));
  const supersededIds = new Set<string>();

  for (const rep of dueReplacements) {
    const prev = docById.get(rep.supersedesId);
    if (!prev || prev.status !== 'PUBLISHED') continue;
    supersededIds.add(prev.id);

    if (isOwnerOfDepartment(member, prev.ownerDepartmentId, member.orgId)) {
      try {
        await store.commit(auth.idToken, [
          {
            type: 'update',
            path: `organizations/${member.orgId}/documents/${prev.id}`,
            fields: {
              status: 'SUPERSEDED',
              supersededById: rep.id,
              activeIndexGeneration: 0,
              publishedAllowedUserIds: [],
            },
            updateMask: [
              'status',
              'supersededById',
              'activeIndexGeneration',
              'publishedAllowedUserIds',
            ],
            serverTimestamps: ['updatedAt'],
          },
        ]);
        await recordAuditBestEffort(
          store,
          auth.idToken,
          member.orgId,
          auth.uid,
          'DOCUMENT_SCHEDULED_SUPERSESSION_COMPLETED',
          prev.id,
          'SUCCESS',
          `Predecessor ${prev.id} transitioned to SUPERSEDED because scheduled replacement ${rep.id} (v${rep.version}) became effective on ${rep.effectiveFrom}`
        );
        docById.set(prev.id, {
          ...prev,
          status: 'SUPERSEDED',
          supersededById: rep.id,
          activeIndexGeneration: 0,
          publishedAllowedUserIds: [],
        });
      } catch (err) {
        console.warn(
          `[Z-Brain Lifecycle] Deferred supersession reconciliation skipped for predecessor=${prev.id}:`,
          err instanceof Error ? err.message : String(err)
        );
      }
    }
  }

  return Array.from(docById.values());
}

/**
 * Ready for retrieval: strictly excludes UPLOADED, PROCESSING, PENDING_APPROVAL,
 * FAILED, REJECTED, SUPERSEDED, ARCHIVED, expired, future-dated documents, AND any
 * predecessor whose scheduled replacement is now effective.
 */
export async function getPublishedRetrievableDocuments(
  auth: RequestAuthContext,
  member: Member,
  deps?: DocumentServiceDeps
): Promise<KnowledgeDocument[]> {
  const { now } = getDeps(deps);
  const docs = await listPermittedDocuments(auth, member, { status: 'PUBLISHED' }, deps);
  const current = now();
  const applicable = docs.filter((d) => isDocumentCurrentlyApplicable(d, current));
  const supersededByLiveReplacement = new Set(
    applicable.filter((d) => Boolean(d.supersedesId)).map((d) => d.supersedesId)
  );
  if (supersededByLiveReplacement.size === 0) return applicable;
  return applicable.filter((d) => !supersededByLiveReplacement.has(d.id));
}

export interface UploadMetadataInput {
  title?: string;
  category: DocumentCategory;
  ownerDepartmentId: string;
  responsibleOwnerId?: string;
  audience: DocumentAudience;
  allowedUserIds?: string[];
  policyKey?: string;
  version?: string;
  effectiveFrom?: string;
  effectiveTo?: string;
  supersedesId?: string;
}

async function recordAuditBestEffort(
  store: DocumentStoreAdapter,
  idToken: string,
  orgId: string,
  actorId: string,
  action: string,
  targetId: string,
  outcome: 'SUCCESS' | 'DENIED' | 'FAILURE',
  summary: string
): Promise<void> {
  try {
    await store.commit(idToken, [
      makeAuditWrite(orgId, actorId, action, targetId, outcome, summary),
    ]);
  } catch (auditErr) {
    console.warn(
      `[Z-Brain Audit] Audit log write skipped (${action} on ${targetId}):`,
      auditErr instanceof Error ? auditErr.message : String(auditErr)
    );
  }
}

async function findActiveDuplicateInDepartment(
  store: DocumentStoreAdapter,
  auth: RequestAuthContext,
  member: Member,
  opts: {
    departmentId: string;
    audience: DocumentAudience;
    contentHash: string;
    excludeDocId?: string;
    nowMs: number;
  }
): Promise<KnowledgeDocument | undefined> {
  const parentPath = `organizations/${member.orgId}`;
  const queries: Array<Promise<KnowledgeDocument[]>> = [];

  if (opts.audience === 'ORG') {
    queries.push(
      store.queryCollection<KnowledgeDocument>(auth.idToken, parentPath, 'documents', [
        { field: 'orgId', op: 'EQUAL', value: member.orgId },
        { field: 'ownerDepartmentId', op: 'EQUAL', value: opts.departmentId },
        { field: 'audience', op: 'EQUAL', value: 'ORG' },
      ])
    );
  } else if (opts.audience === 'DEPARTMENT') {
    const filters: QueryFilter[] = [
      { field: 'orgId', op: 'EQUAL', value: member.orgId },
      { field: 'ownerDepartmentId', op: 'EQUAL', value: opts.departmentId },
      { field: 'audience', op: 'EQUAL', value: 'DEPARTMENT' },
    ];
    // Admin list rules only permit cross-department DEPARTMENT queries when scoped to JSON_CONNECTOR
    if (member.role === 'ADMIN' && opts.departmentId !== member.departmentId) {
      filters.push({ field: 'sourceType', op: 'EQUAL', value: 'JSON_CONNECTOR' });
    }
    queries.push(
      store.queryCollection<KnowledgeDocument>(auth.idToken, parentPath, 'documents', filters)
    );
  } else {
    queries.push(
      store.queryCollection<KnowledgeDocument>(auth.idToken, parentPath, 'documents', [
        { field: 'publishedAllowedUserIds', op: 'ARRAY_CONTAINS', value: member.uid },
      ]),
      store.queryCollection<KnowledgeDocument>(auth.idToken, parentPath, 'documents', [
        { field: 'orgId', op: 'EQUAL', value: member.orgId },
        { field: 'ownerDepartmentId', op: 'EQUAL', value: opts.departmentId },
        { field: 'createdBy', op: 'EQUAL', value: member.uid },
      ])
    );
  }

  const settled = await Promise.all(queries);
  const candidates: KnowledgeDocument[] = [];
  for (const group of settled) {
    for (const d of group) {
      if (d.ownerDepartmentId === opts.departmentId && canMemberViewDocument(member, d)) {
        candidates.push(d);
      }
    }
  }

  return candidates.find((d) => {
    if (opts.excludeDocId && d.id === opts.excludeDocId) return false;
    if (d.contentHash !== opts.contentHash || d.audience !== opts.audience) return false;
    if (['FAILED', 'REJECTED', 'ARCHIVED', 'SUPERSEDED'].includes(d.status)) return false;
    if (d.status === 'UPLOADED' || d.status === 'PROCESSING') {
      const updatedMs = Date.parse(d.updatedAt || d.createdAt || '');
      if (Number.isFinite(updatedMs) && opts.nowMs - updatedMs >= BLUEPRINT_LIMITS.PROCESSING_STALE_MS) {
        return false;
      }
    }
    return true;
  });
}

async function validateNoConflictingReplacement(
  auth: RequestAuthContext,
  member: Member,
  opts: {
    departmentId: string;
    supersedesId: string;
    excludeDocId?: string;
    todayIso: string;
  },
  deps?: DocumentServiceDeps
): Promise<void> {
  if (!opts.supersedesId) return;
  const deptDocs = await listPermittedDocuments(
    auth,
    member,
    { departmentId: opts.departmentId },
    deps
  );
  const conflict = deptDocs.find((d) => {
    if (opts.excludeDocId && d.id === opts.excludeDocId) return false;
    if (d.supersedesId !== opts.supersedesId) return false;
    if (['UPLOADED', 'PROCESSING', 'PENDING_APPROVAL'].includes(d.status)) return true;
    if (d.status === 'PUBLISHED' && d.effectiveFrom > opts.todayIso) return true;
    return false;
  });
  if (conflict) {
    throw new DocumentServiceError(
      409,
      'CONFLICTING_REPLACEMENT',
      `Another replacement version ("${conflict.title}" v${conflict.version}, status: ${conflict.status}) already targets the same published policy. Approve, publish, reject, or cancel that version before starting another replacement.`
    );
  }
}

async function writeChunksInBatches(
  store: DocumentStoreAdapter,
  idToken: string,
  orgId: string,
  documentId: string,
  indexGeneration: number,
  chunks: ParsedChunkDraft[],
  vectors: number[][] | null,
  embeddingModel: string,
  embeddingDimensions: number
): Promise<void> {
  // Chunks subcollection rules evaluate 1 regex per chunk + <= 4 reads/exists,
  // so BATCH_SIZE = 4 stays safely under both 10 regex & 20 read caps (16 <= 20).
  // Execute independent batch commits with bounded concurrency to speed up multi-chunk ingestion.
  const BATCH_SIZE = 4;
  const BATCH_CONCURRENCY = 3;
  const batches: CommitWrite[][] = [];
  for (let i = 0; i < chunks.length; i += BATCH_SIZE) {
    const slice = chunks.slice(i, i + BATCH_SIZE);
    const writes: CommitWrite[] = slice.map((chunk) => {
      const chunkId = `chk_g${indexGeneration}_${String(chunk.chunkIndex).padStart(3, '0')}`;
      const vector = vectors ? vectors[chunk.chunkIndex] : [];
      const ready = Boolean(vectors && vector.length === BLUEPRINT_LIMITS.EMBEDDING_DIMENSIONS);
      return {
        type: 'create',
        path: `organizations/${orgId}/documents/${documentId}/chunks/${chunkId}`,
        fields: {
          id: chunkId,
          orgId,
          documentId,
          indexGeneration,
          chunkIndex: chunk.chunkIndex,
          text: chunk.text,
          locator: chunk.locator,
          structuredRows: chunk.structuredRows,
          embedding: vector,
          embeddingModel: ready ? embeddingModel : '',
          embeddingDimensions: ready ? embeddingDimensions : 0,
          ready,
        },
        serverTimestamps: ['createdAt'],
      };
    });
    batches.push(writes);
  }

  let nextIdx = 0;
  async function runWorker(): Promise<void> {
    while (nextIdx < batches.length) {
      const current = nextIdx++;
      await store.commit(idToken, batches[current]);
    }
  }
  const workers = Array.from(
    { length: Math.min(BATCH_CONCURRENCY, batches.length) },
    () => runWorker()
  );
  await Promise.all(workers);
}

async function markDocumentFailedBestEffort(
  store: DocumentStoreAdapter,
  idToken: string,
  orgId: string,
  actorUid: string,
  docId: string,
  errCode: string,
  errMessage: string,
  member?: Member
): Promise<void> {
  const mask = ['status', 'errorCode', 'errorMessage'];
  try {
    await store.commit(idToken, [
      {
        type: 'update',
        path: `organizations/${orgId}/documents/${docId}`,
        fields: {
          status: 'FAILED',
          errorCode: errCode.slice(0, 80),
          errorMessage: errMessage.slice(0, 400),
        },
        updateMask: mask,
        serverTimestamps: ['updatedAt'],
      },
    ]);
    await recordAuditBestEffort(
      store,
      idToken,
      orgId,
      actorUid,
      'DOCUMENT_PROCESSING_FAILED',
      docId,
      'FAILURE',
      `Ingestion aborted safely (${errCode.slice(0, 60)})`
    );
  } catch (cleanupErr) {
    if (member) {
      await logDocumentPermissionDiagnostic('MARK_FAILED_CLEANUP', member, null, cleanupErr, {
        store,
        idToken,
        docPath: `organizations/${orgId}/documents/${docId}`,
        writeFieldsKeys: mask,
        updateMask: mask,
      });
    }
    console.warn(
      `[Z-Brain Ingestion] Cleanup transition to FAILED skipped for doc=${docId}:`,
      cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)
    );
  }
}

export async function runIngestionPipelineForParsed(
  auth: RequestAuthContext,
  member: Member,
  input: {
    fileName: string;
    contentHash: string;
    metadata: UploadMetadataInput;
    parsed: ParsedDocumentResult | null;
    parseError?: { code: string; message: string };
    sourceTypeFallback: KnowledgeDocument['sourceType'];
    sourceMetadataFallback: SourceMetadata;
    allowAdminConnector?: boolean;
    rawFile?: { buffer: Buffer; originalname: string; mimetype: string };
    deterministicDocId?: string;
  },
  deps?: DocumentServiceDeps
): Promise<KnowledgeDocument> {
  const { store, embedTexts, now } = getDeps(deps);
  const orgId = member.orgId;
  const startedAtMs = Date.now();

  // 1. Verify authority strictly server-side via shared authorization contract
  const canUpload = canUploadToDepartment(member, input.metadata.ownerDepartmentId, {
    isJsonConnectorAdmin:
      Boolean(input.allowAdminConnector) && input.sourceTypeFallback === 'JSON_CONNECTOR',
    audience: input.metadata.audience,
  });

  if (!canUpload) {
    throw new DocumentServiceError(
      403,
      'DEPARTMENT_AUTHORITY_DENIED',
      'Only an assigned Knowledge Owner for this department can upload documents here.'
    );
  }

  // 2. Verify target department exists in caller's org
  const dept = await store.getDoc<Department>(
    auth.idToken,
    `organizations/${orgId}/departments/${input.metadata.ownerDepartmentId}`
  );
  if (!dept || dept.orgId !== orgId || !dept.active) {
    throw new DocumentServiceError(
      400,
      'INVALID_DEPARTMENT',
      'Selected department does not exist or is inactive.'
    );
  }

  // 3. Validate audience & allowedUserIds
  let allowedUserIds: string[] = [];
  if (input.metadata.audience === 'RESTRICTED') {
    const deduped = Array.from(
      new Set([...(input.metadata.allowedUserIds ?? []), member.uid].filter(Boolean))
    );
    if (deduped.length > BLUEPRINT_LIMITS.DOC_ALLOWED_USERS_MAX) {
      throw new DocumentServiceError(
        400,
        'TOO_MANY_ALLOWED_USERS',
        `Restricted audience supports at most ${BLUEPRINT_LIMITS.DOC_ALLOWED_USERS_MAX} users.`
      );
    }
    allowedUserIds = deduped;
  }

  // 4. Validate dates & supersession metadata
  const effectiveFrom = input.metadata.effectiveFrom?.trim() || todayIsoUtc(now());
  const effectiveTo = input.metadata.effectiveTo?.trim() || '';
  if (effectiveTo && effectiveTo < effectiveFrom) {
    throw new DocumentServiceError(
      400,
      'INVALID_DATE_RANGE',
      'Expiry date cannot be earlier than the effective date.'
    );
  }

  let policyKey = (input.metadata.policyKey || '').trim();
  const supersedesId = (input.metadata.supersedesId || '').trim();
  if (supersedesId) {
    const prevDoc = await store.getDoc<KnowledgeDocument>(
      auth.idToken,
      `organizations/${orgId}/documents/${supersedesId}`
    );
    if (!prevDoc || prevDoc.orgId !== orgId) {
      throw new DocumentServiceError(
        404,
        'PREDECESSOR_NOT_FOUND',
        'The referenced previous document version was not found in your organisation.'
      );
    }
    if (prevDoc.ownerDepartmentId !== input.metadata.ownerDepartmentId) {
      throw new DocumentServiceError(
        403,
        'PREDECESSOR_DEPARTMENT_MISMATCH',
        'You can only supersede a published document belonging to the same department.'
      );
    }
    if (prevDoc.status !== 'PUBLISHED') {
      throw new DocumentServiceError(
        409,
        'PREDECESSOR_NOT_PUBLISHED',
        `Only PUBLISHED documents can be superseded (referenced document is ${prevDoc.status}).`
      );
    }
    if (prevDoc.policyKey) {
      if (!policyKey) {
        policyKey = prevDoc.policyKey;
      } else if (prevDoc.policyKey !== policyKey) {
        throw new DocumentServiceError(
          400,
          'POLICY_KEY_MISMATCH',
          `Policy identifier must match the superseded document's policy key ("${prevDoc.policyKey}").`
        );
      }
    }
    await validateNoConflictingReplacement(
      auth,
      member,
      {
        departmentId: input.metadata.ownerDepartmentId,
        supersedesId,
        todayIso: todayIsoUtc(now()),
      },
      deps
    );
  }

  // 5. Fast targeted duplicate detection: contentHash + audience + department.
  const nowMs = now().getTime();
  const duplicate = await findActiveDuplicateInDepartment(store, auth, member, {
    departmentId: input.metadata.ownerDepartmentId,
    audience: input.metadata.audience,
    contentHash: input.contentHash,
    nowMs,
  });
  if (duplicate) {
    throw new DocumentServiceError(
      409,
      'DUPLICATE_DOCUMENT',
      `An active or pending document ("${duplicate.title}") with identical file content and audience already exists.`
    );
  }

  // 6. Create initial UPLOADED document record
  const docId = input.deterministicDocId || makeId('doc');
  const operationId = makeId('op');
  const rawTitle = (
    input.metadata.title?.trim() ||
    input.parsed?.inferredTitle ||
    input.fileName
  ).slice(0, BLUEPRINT_LIMITS.DOC_TITLE_MAX);
  const finalTitle =
    rawTitle.length >= BLUEPRINT_LIMITS.DOC_TITLE_MIN
      ? rawTitle
      : `${rawTitle || 'Untitled'} Document`.slice(0, BLUEPRINT_LIMITS.DOC_TITLE_MAX);
  const safeFileName = input.fileName.replace(/[\r\n]/g, '').slice(0, 200) || 'document';
  const version = (input.metadata.version?.trim() || '1.0').slice(
    0,
    BLUEPRINT_LIMITS.DOC_VERSION_MAX
  );
  const responsibleOwnerId =
    input.metadata.responsibleOwnerId?.trim() || (member.role === 'OWNER' ? member.uid : '');

  const sourceMetadata: SourceMetadata =
    input.parsed?.sourceMetadata ?? input.sourceMetadataFallback;
  const sourceType = input.parsed?.sourceType ?? input.sourceTypeFallback;

  await store.commit(auth.idToken, [
    {
      type: 'create',
      path: `organizations/${orgId}/documents/${docId}`,
      fields: {
        id: docId,
        orgId,
        title: finalTitle,
        category: input.metadata.category,
        sourceType,
        fileName: safeFileName,
        ownerDepartmentId: input.metadata.ownerDepartmentId,
        responsibleOwnerId,
        audience: input.metadata.audience,
        allowedUserIds,
        publishedAllowedUserIds: [],
        policyKey,
        version,
        effectiveFrom,
        effectiveTo,
        supersedesId,
        supersededById: '',
        status: 'UPLOADED',
        contentHash: input.contentHash,
        operationId,
        activeIndexGeneration: 0,
        stagingIndexGeneration: 0,
        chunkCount: 0,
        embeddingModel: '',
        embeddingDimensions: 0,
        sourceMetadata,
        errorCode: '',
        errorMessage: '',
        rejectionReason: '',
        createdBy: auth.uid,
        approvedBy: '',
      },
      serverTimestamps: ['createdAt', 'updatedAt'],
    },
  ]);
  await recordAuditBestEffort(
    store,
    auth.idToken,
    orgId,
    auth.uid,
    'DOCUMENT_UPLOADED',
    docId,
    'SUCCESS',
    `Uploaded ${sourceType} document (${input.metadata.audience}) for department ${input.metadata.ownerDepartmentId}`
  );

  if (input.rawFile) {
    cacheRecoveryFile(orgId, docId, input.rawFile, now().getTime());
  }

  // 7. Transition UPLOADED -> PROCESSING
  const stagingGen = 1;
  try {
    await store.commit(auth.idToken, [
      {
        type: 'update',
        path: `organizations/${orgId}/documents/${docId}`,
        fields: {
          status: 'PROCESSING',
          operationId,
          stagingIndexGeneration: stagingGen,
          errorCode: '',
          errorMessage: '',
        },
        updateMask: [
          'status',
          'operationId',
          'stagingIndexGeneration',
          'errorCode',
          'errorMessage',
        ],
        serverTimestamps: ['updatedAt'],
      },
    ]);
  } catch (err) {
    console.error(
      `[Z-Brain Ingestion] stage=START_PROCESSING doc=${docId} org=${orgId} dept=${input.metadata.ownerDepartmentId} elapsedMs=${Date.now() - startedAtMs}:`,
      err instanceof Error ? err.message : String(err)
    );
    await logDocumentPermissionDiagnostic('UPLOAD_START_PROCESSING', member, null, err, {
      store,
      idToken: auth.idToken,
      docPath: `organizations/${orgId}/documents/${docId}`,
      writeFieldsKeys: ['status', 'operationId', 'stagingIndexGeneration', 'errorCode', 'errorMessage'],
      updateMask: ['status', 'operationId', 'stagingIndexGeneration', 'errorCode', 'errorMessage'],
    });
    await markDocumentFailedBestEffort(
      store,
      auth.idToken,
      orgId,
      auth.uid,
      docId,
      err instanceof FirestoreRestError ? err.code : 'PROCESSING_START_FAILED',
      'Document could not enter processing state. Please verify permissions and resume processing.',
      member
    );
    throw err;
  }

  // 8. If extraction/parsing failed (e.g. OCR_REQUIRED or corrupt file), record recoverable FAILED state
  if (!input.parsed || input.parseError) {
    const errCode = (input.parseError?.code || 'PARSE_FAILED').slice(0, 80);
    const errMsg = (input.parseError?.message || 'Document extraction failed.').slice(0, 400);

    await store.commit(auth.idToken, [
      {
        type: 'update',
        path: `organizations/${orgId}/documents/${docId}`,
        fields: {
          status: 'FAILED',
          chunkCount: 0,
          embeddingModel: '',
          embeddingDimensions: 0,
          publishedAllowedUserIds: [],
          errorCode: errCode,
          errorMessage: errMsg,
        },
        updateMask: [
          'status',
          'chunkCount',
          'embeddingModel',
          'embeddingDimensions',
          'publishedAllowedUserIds',
          'errorCode',
          'errorMessage',
        ],
        serverTimestamps: ['updatedAt'],
      },
    ]);
    await recordAuditBestEffort(
      store,
      auth.idToken,
      orgId,
      auth.uid,
      'DOCUMENT_PROCESSING_FAILED',
      docId,
      'FAILURE',
      `Extraction failed (${errCode})`
    );

    const failedDoc = await store.getDoc<KnowledgeDocument>(
      auth.idToken,
      `organizations/${orgId}/documents/${docId}`
    );
    if (!failedDoc) {
      throw new DocumentServiceError(503, 'READBACK_FAILED', 'Unable to read back failed document.', true);
    }
    return failedDoc;
  }

  // 9. Generate real 768-dim Gemini embeddings for all extracted chunks with bounded timeout.
  // Isolate embedding errors strictly from Firestore write errors so database failures
  // are never misclassified as embedding failures or retried with duplicate chunk writes.
  const chunkTexts = input.parsed.chunks.map((c) => c.text);
  let embResult: Awaited<ReturnType<EmbedTextsFn>> | null = null;
  let embeddingError: { code: string; message: string } | null = null;

  const embedStartedAtMs = Date.now();
  try {
    embResult = await withBoundedTimeout(
      embedTexts(chunkTexts),
      BLUEPRINT_LIMITS.EMBEDDING_TIMEOUT_MS,
      () =>
        new EmbeddingServiceError(
          503,
          'EMBEDDING_TIMEOUT',
          'Preparing searchable embeddings timed out while contacting Gemini. You can safely retry processing.',
          true
        )
    );
  } catch (err) {
    embeddingError = {
      code: err instanceof EmbeddingServiceError ? err.code : 'EMBEDDING_FAILED',
      message: err instanceof Error ? err.message : 'Failed to generate document embeddings.',
    };
  }
  const embedMs = Date.now() - embedStartedAtMs;

  if (embResult) {
    const writeStartedAtMs = Date.now();
    try {
      await writeChunksInBatches(
        store,
        auth.idToken,
        orgId,
        docId,
        stagingGen,
        input.parsed.chunks,
        embResult.vectors,
        embResult.model,
        embResult.dimensions
      );

      await store.commit(auth.idToken, [
        {
          type: 'update',
          path: `organizations/${orgId}/documents/${docId}`,
          fields: {
            status: 'PENDING_APPROVAL',
            stagingIndexGeneration: stagingGen,
            chunkCount: input.parsed.chunks.length,
            embeddingModel: embResult.model,
            embeddingDimensions: embResult.dimensions,
            sourceMetadata,
            publishedAllowedUserIds: [],
            errorCode: '',
            errorMessage: '',
          },
            updateMask: [
              'status',
              'stagingIndexGeneration',
              'chunkCount',
              'embeddingModel',
              'embeddingDimensions',
              'sourceMetadata',
              'publishedAllowedUserIds',
              'errorCode',
              'errorMessage',
            ],
            serverTimestamps: ['updatedAt'],
          },
      ]);
      await recordAuditBestEffort(
        store,
        auth.idToken,
        orgId,
        auth.uid,
        'DOCUMENT_READY_FOR_APPROVAL',
        docId,
        'SUCCESS',
        `Extracted and embedded ${input.parsed.chunks.length} chunks (${embResult.model}, ${embResult.dimensions}d)`
      );
      clearCachedRecoveryFile(orgId, docId);
      const writeMs = Date.now() - writeStartedAtMs;
      console.info(
        `[Z-Brain Ingestion] stage=COMPLETE doc=${docId} org=${orgId} dept=${input.metadata.ownerDepartmentId} chunks=${input.parsed.chunks.length} embedMs=${embedMs} writeMs=${writeMs} totalMs=${Date.now() - startedAtMs}`
      );
    } catch (err) {
      console.error(
        `[Z-Brain Ingestion] stage=WRITE_CHUNKS_OR_FINALIZE doc=${docId} org=${orgId} dept=${input.metadata.ownerDepartmentId} elapsedMs=${Date.now() - startedAtMs} op=${err instanceof FirestoreRestError ? err.operation || 'unknown' : 'non-firestore'}:`,
        err instanceof Error ? err.message : String(err)
      );
      await logDocumentPermissionDiagnostic('UPLOAD_CHUNKS_OR_PENDING', member, null, err, {
        store,
        idToken: auth.idToken,
        docPath: `organizations/${orgId}/documents/${docId}`,
        writeFieldsKeys: [
          'status',
          'stagingIndexGeneration',
          'chunkCount',
          'embeddingModel',
          'embeddingDimensions',
          'sourceMetadata',
          'publishedAllowedUserIds',
          'errorCode',
          'errorMessage',
        ],
        updateMask: [
          'status',
          'stagingIndexGeneration',
          'chunkCount',
          'embeddingModel',
          'embeddingDimensions',
          'sourceMetadata',
          'publishedAllowedUserIds',
          'errorCode',
          'errorMessage',
        ],
      });
      await markDocumentFailedBestEffort(
        store,
        auth.idToken,
        orgId,
        auth.uid,
        docId,
        err instanceof FirestoreRestError ? err.code : 'INDEX_STORAGE_FAILED',
        'Document chunks or status update could not be saved. You can safely resume or retry processing.',
        member
      );
      throw err;
    }
  } else {
    const code = embeddingError?.code || 'EMBEDDING_FAILED';
    const message = embeddingError?.message || 'Failed to generate document embeddings.';

    // Persist staged unembedded chunks so Retry Processing can resume cleanly without re-uploading
    try {
      await writeChunksInBatches(
        store,
        auth.idToken,
        orgId,
        docId,
        stagingGen,
        input.parsed.chunks,
        null,
        '',
        0
      );

      await store.commit(auth.idToken, [
        {
          type: 'update',
          path: `organizations/${orgId}/documents/${docId}`,
          fields: {
            status: 'FAILED',
            stagingIndexGeneration: stagingGen,
            chunkCount: input.parsed.chunks.length,
            embeddingModel: '',
            embeddingDimensions: 0,
            sourceMetadata,
            publishedAllowedUserIds: [],
            errorCode: code.slice(0, 80),
            errorMessage: message.slice(0, 400),
          },
          updateMask: [
            'status',
            'stagingIndexGeneration',
            'chunkCount',
            'embeddingModel',
            'embeddingDimensions',
            'sourceMetadata',
            'publishedAllowedUserIds',
            'errorCode',
            'errorMessage',
          ],
          serverTimestamps: ['updatedAt'],
        },
      ]);
      await recordAuditBestEffort(
        store,
        auth.idToken,
        orgId,
        auth.uid,
        'DOCUMENT_PROCESSING_FAILED',
        docId,
        'FAILURE',
        `Embedding failed (${code}); staged ${input.parsed.chunks.length} chunks for retry`
      );
    } catch (err) {
      await markDocumentFailedBestEffort(
        store,
        auth.idToken,
        orgId,
        auth.uid,
        docId,
        code,
        message
      );
      throw err;
    }
  }

  const finalDoc = await store.getDoc<KnowledgeDocument>(
    auth.idToken,
    `organizations/${orgId}/documents/${docId}`
  );
  if (!finalDoc) {
    throw new DocumentServiceError(503, 'READBACK_FAILED', 'Unable to read back uploaded document.', true);
  }
  return finalDoc;
}

/**
 * Handles file upload from an authorised Department Knowledge Owner.
 * Runs Upload -> Validate -> Extract -> Chunk -> Generate 768-dim Embeddings -> Pending Approval.
 */
export async function uploadAndProcessFile(
  auth: RequestAuthContext,
  member: Member,
  file: { buffer: Buffer; originalname: string; mimetype: string },
  metadata: UploadMetadataInput,
  deps?: DocumentServiceDeps
): Promise<KnowledgeDocument> {
  if (member.role !== 'OWNER') {
    throw new DocumentServiceError(
      403,
      'OWNER_REQUIRED',
      'Only assigned department Knowledge Owners can upload documents to the Knowledge Hub.'
    );
  }
  if (!canUploadToDepartment(member, metadata.ownerDepartmentId)) {
    throw new DocumentServiceError(
      403,
      'DEPARTMENT_AUTHORITY_DENIED',
      'You are not an assigned Knowledge Owner for the selected department.'
    );
  }
  if (!file.buffer || file.buffer.length === 0) {
    throw new DocumentServiceError(400, 'EMPTY_FILE', 'Uploaded file is empty.');
  }
  if (file.buffer.length > BLUEPRINT_LIMITS.MAX_FILE_BYTES) {
    throw new DocumentServiceError(
      400,
      'FILE_TOO_LARGE',
      'File exceeds the maximum allowed size of 5 MB.'
    );
  }

  const contentHash = crypto.createHash('sha256').update(file.buffer).digest('hex');

  let parsed: ParsedDocumentResult | null = null;
  let parseError: { code: string; message: string } | undefined;
  let detectedType: KnowledgeDocument['sourceType'] = 'TXT';

  try {
    parsed = await withBoundedTimeout(
      parseUploadedDocument(file.buffer, file.originalname, file.mimetype),
      BLUEPRINT_LIMITS.PARSE_TIMEOUT_MS,
      () =>
        new DocumentParseError(
          504,
          'PARSE_TIMEOUT',
          'Reading the uploaded document timed out. Please check the file and try again.',
          true
        )
    );
    detectedType = parsed.sourceType;
  } catch (err) {
    if (err instanceof DocumentParseError) {
      // Hard validation errors (unsupported type, too large, max chunks exceeded) fail immediately without creating junk records
      if (
        err.code === 'UNSUPPORTED_FILE_TYPE' ||
        err.code === 'FILE_TOO_LARGE' ||
        err.code === 'USE_CONNECTOR_IMPORT' ||
        err.code === 'MAX_CHUNKS_EXCEEDED'
      ) {
        throw err;
      }
      // Recoverable / content errors (e.g., OCR_REQUIRED, CORRUPT_PDF, EMPTY_DOCUMENT, PARSE_TIMEOUT) persist as explicit FAILED document for auditability
      const ext = file.originalname.toLowerCase();
      if (ext.endsWith('.pdf')) detectedType = 'PDF';
      else if (ext.endsWith('.docx')) detectedType = 'DOCX';
      else if (ext.endsWith('.xlsx')) detectedType = 'XLSX';
      else if (ext.endsWith('.eml')) detectedType = 'EML';
      parseError = { code: err.code, message: err.message };
    } else {
      throw err;
    }
  }

  return runIngestionPipelineForParsed(
    auth,
    member,
    {
      fileName: file.originalname,
      contentHash,
      metadata,
      parsed,
      parseError,
      sourceTypeFallback: detectedType,
      sourceMetadataFallback: {
        sizeBytes: file.buffer.length,
        mimeType: file.mimetype || 'application/octet-stream',
      },
      allowAdminConnector: false,
      rawFile: file,
    },
    deps
  );
}

/**
 * Retries a FAILED document safely using a new staging index generation and operationId.
 * Never duplicates already-published or pending documents.
 */
export async function retryFailedDocument(
  auth: RequestAuthContext,
  member: Member,
  documentId: string,
  deps?: DocumentServiceDeps
): Promise<KnowledgeDocument> {
  const { store, embedTexts } = getDeps(deps);
  const orgId = member.orgId;

  const doc = await store.getDoc<KnowledgeDocument>(
    auth.idToken,
    `organizations/${orgId}/documents/${documentId}`
  );
  if (!doc || doc.orgId !== orgId) {
    throw new DocumentServiceError(404, 'DOCUMENT_NOT_FOUND', 'Document not found.');
  }

  if (!canRunDocumentPipeline(member, doc)) {
    throw new DocumentServiceError(
      403,
      'FORBIDDEN',
      'You do not have permission to retry processing for this document.'
    );
  }

  if (doc.status !== 'FAILED') {
    throw new DocumentServiceError(
      409,
      'INVALID_TRANSITION',
      `Only FAILED documents can be retried (current status: ${doc.status}).`
    );
  }

  if (doc.chunkCount === 0 || doc.stagingIndexGeneration === 0) {
    throw new DocumentServiceError(
      422,
      'REUPLOAD_REQUIRED',
      doc.errorCode === 'OCR_REQUIRED'
        ? 'This scanned PDF has no extractable text layer. Upload a text-searchable PDF, DOCX, or TXT file instead.'
        : 'Extraction failed before any text chunks were staged. Please upload a corrected file.'
    );
  }

  // Load previously staged chunks from the failed generation
  const allChunks = await store.queryCollection<DocumentChunk>(
    auth.idToken,
    `organizations/${orgId}/documents/${documentId}`,
    'chunks',
    [
      { field: 'orgId', op: 'EQUAL', value: orgId },
      { field: 'documentId', op: 'EQUAL', value: documentId },
      { field: 'indexGeneration', op: 'EQUAL', value: doc.stagingIndexGeneration },
    ],
    BLUEPRINT_LIMITS.MAX_CHUNKS_PER_FILE
  );

  const staged = allChunks.sort((a, b) => a.chunkIndex - b.chunkIndex);
  if (staged.length === 0) {
    throw new DocumentServiceError(
      422,
      'NO_STAGED_CHUNKS',
      'No staged text chunks were found for retry. Please upload the document again.'
    );
  }

  const nextGen = doc.stagingIndexGeneration + 1;
  const nextOpId = makeId('op');

  // Transition FAILED -> PROCESSING
  try {
    await store.commit(auth.idToken, [
      {
        type: 'update',
        path: `organizations/${orgId}/documents/${documentId}`,
        fields: {
          status: 'PROCESSING',
          operationId: nextOpId,
          stagingIndexGeneration: nextGen,
          errorCode: '',
          errorMessage: '',
        },
        updateMask: ['status', 'operationId', 'stagingIndexGeneration', 'errorCode', 'errorMessage'],
        serverTimestamps: ['updatedAt'],
      },
    ]);
  } catch (err) {
    await logDocumentPermissionDiagnostic('RETRY_START_PROCESSING', member, doc, err, {
      store,
      idToken: auth.idToken,
      docPath: `organizations/${orgId}/documents/${documentId}`,
      writeFieldsKeys: ['status', 'operationId', 'stagingIndexGeneration', 'errorCode', 'errorMessage'],
      updateMask: ['status', 'operationId', 'stagingIndexGeneration', 'errorCode', 'errorMessage'],
    });
    throw err;
  }

  let embResult: Awaited<ReturnType<EmbedTextsFn>> | null = null;
  let embeddingErr: unknown = null;
  try {
    embResult = await embedTexts(staged.map((c) => c.text));
  } catch (err) {
    embeddingErr = err;
  }

  if (embResult) {
    const drafts: ParsedChunkDraft[] = staged.map((c, idx) => ({
      chunkIndex: idx,
      text: c.text,
      locator: c.locator,
      structuredRows: c.structuredRows ?? [],
    }));
    try {
      await writeChunksInBatches(
        store,
        auth.idToken,
        orgId,
        documentId,
        nextGen,
        drafts,
        embResult.vectors,
        embResult.model,
        embResult.dimensions
      );

      await store.commit(auth.idToken, [
        {
          type: 'update',
          path: `organizations/${orgId}/documents/${documentId}`,
          fields: {
            status: 'PENDING_APPROVAL',
            stagingIndexGeneration: nextGen,
            chunkCount: drafts.length,
            embeddingModel: embResult.model,
            embeddingDimensions: embResult.dimensions,
            errorCode: '',
            errorMessage: '',
          },
          updateMask: [
            'status',
            'stagingIndexGeneration',
            'chunkCount',
            'embeddingModel',
            'embeddingDimensions',
            'errorCode',
            'errorMessage',
          ],
          serverTimestamps: ['updatedAt'],
        },
      ]);
      await recordAuditBestEffort(
        store,
        auth.idToken,
        orgId,
        auth.uid,
        'DOCUMENT_RETRY_SUCCEEDED',
        documentId,
        'SUCCESS',
        `Retried embedding in generation ${nextGen} (${drafts.length} chunks, ${embResult.dimensions}d)`
      );
    } catch (err) {
      await logDocumentPermissionDiagnostic('RETRY_CHUNKS_OR_PENDING', member, doc, err, {
        store,
        idToken: auth.idToken,
        docPath: `organizations/${orgId}/documents/${documentId}`,
        writeFieldsKeys: [
          'status',
          'stagingIndexGeneration',
          'chunkCount',
          'embeddingModel',
          'embeddingDimensions',
          'errorCode',
          'errorMessage',
        ],
        updateMask: [
          'status',
          'stagingIndexGeneration',
          'chunkCount',
          'embeddingModel',
          'embeddingDimensions',
          'errorCode',
          'errorMessage',
        ],
      });
      await markDocumentFailedBestEffort(
        store,
        auth.idToken,
        orgId,
        auth.uid,
        documentId,
        err instanceof FirestoreRestError ? err.code : 'INDEX_STORAGE_FAILED',
        'Document chunks or status update could not be saved during retry.',
        member
      );
      throw err;
    }
  } else {
    const code = embeddingErr instanceof EmbeddingServiceError ? embeddingErr.code : 'EMBEDDING_RETRY_FAILED';
    const message = embeddingErr instanceof Error ? embeddingErr.message : 'Retry embedding generation failed.';
    try {
      await store.commit(auth.idToken, [
        {
          type: 'update',
          path: `organizations/${orgId}/documents/${documentId}`,
          fields: {
            status: 'FAILED',
            // Revert stagingIndexGeneration back to the generation that holds staged text chunks so subsequent retries still find them
            stagingIndexGeneration: doc.stagingIndexGeneration,
            errorCode: code.slice(0, 80),
            errorMessage: message.slice(0, 400),
          },
          updateMask: ['status', 'stagingIndexGeneration', 'errorCode', 'errorMessage'],
          serverTimestamps: ['updatedAt'],
        },
      ]);
      await recordAuditBestEffort(
        store,
        auth.idToken,
        orgId,
        auth.uid,
        'DOCUMENT_RETRY_FAILED',
        documentId,
        'FAILURE',
        `Retry failed (${code})`
      );
    } catch (cleanupErr) {
      await logDocumentPermissionDiagnostic('RETRY_MARK_FAILED', member, doc, cleanupErr, {
        store,
        idToken: auth.idToken,
        docPath: `organizations/${orgId}/documents/${documentId}`,
        writeFieldsKeys: ['status', 'stagingIndexGeneration', 'errorCode', 'errorMessage'],
        updateMask: ['status', 'stagingIndexGeneration', 'errorCode', 'errorMessage'],
      });
    }
  }

  const updated = await store.getDoc<KnowledgeDocument>(
    auth.idToken,
    `organizations/${orgId}/documents/${documentId}`
  );
  if (!updated) {
    throw new DocumentServiceError(503, 'READBACK_FAILED', 'Unable to read back retried document.', true);
  }
  return updated;
}

/**
 * Updates editable document metadata without altering approval/lifecycle state.
 */
export async function updateDocumentMetadata(
  auth: RequestAuthContext,
  member: Member,
  documentId: string,
  input: {
    title?: string;
    category?: DocumentCategory;
    responsibleOwnerId?: string;
    audience?: DocumentAudience;
    allowedUserIds?: string[];
    policyKey?: string;
    version?: string;
    effectiveFrom?: string;
    effectiveTo?: string;
    supersedesId?: string;
  },
  deps?: DocumentServiceDeps
): Promise<KnowledgeDocument> {
  const { store, now } = getDeps(deps);
  const orgId = member.orgId;

  const doc = await store.getDoc<KnowledgeDocument>(
    auth.idToken,
    `organizations/${orgId}/documents/${documentId}`
  );
  if (!doc || doc.orgId !== orgId) {
    throw new DocumentServiceError(404, 'DOCUMENT_NOT_FOUND', 'Document not found.');
  }

  const isDeptOwner = isOwnerOfDepartment(member, doc.ownerDepartmentId, orgId);
  if (doc.status === 'ARCHIVED' || doc.status === 'SUPERSEDED') {
    throw new DocumentServiceError(
      409,
      'IMMUTABLE_DOCUMENT',
      `Metadata cannot be edited once a document is ${doc.status}.`
    );
  }

  if (!canEditDocumentMetadata(member, doc)) {
    throw new DocumentServiceError(
      403,
      'FORBIDDEN',
      'You do not have permission to edit metadata for this document.'
    );
  }

  // Published documents cannot have version, replacement chain, or retroactive effective start date
  // silently overwritten via Edit Details; owners must use Upload New Version for replacements.
  if (doc.status === 'PUBLISHED') {
    if (input.version !== undefined && input.version.trim() !== doc.version) {
      throw new DocumentServiceError(
        409,
        'PUBLISHED_VERSION_IMMUTABLE',
        'Version number cannot be edited on a published document. Use Upload New Version to publish a revised version.'
      );
    }
    if (input.supersedesId !== undefined && input.supersedesId.trim() !== doc.supersedesId) {
      throw new DocumentServiceError(
        409,
        'PUBLISHED_VERSION_IMMUTABLE',
        'Replacement links cannot be modified on a published document. Use Upload New Version to replace this document.'
      );
    }
    if (input.effectiveFrom !== undefined && input.effectiveFrom.trim() !== doc.effectiveFrom) {
      throw new DocumentServiceError(
        409,
        'USE_NEW_VERSION_FOR_APPLICABILITY',
        'Effective start date cannot be changed directly on a published document. Use Upload New Version to schedule a replacement.'
      );
    }
  }

  if (
    !isDeptOwner &&
    ((input.audience !== undefined && input.audience !== doc.audience) ||
      input.allowedUserIds !== undefined)
  ) {
    throw new DocumentServiceError(
      403,
      'OWNER_AUDIENCE_REQUIRED',
      'Only an assigned Knowledge Owner for this department can change document access audience.'
    );
  }

  const nextAudience = input.audience ?? doc.audience;
  let nextAllowedUserIds = doc.allowedUserIds;
  if (nextAudience !== 'RESTRICTED') {
    nextAllowedUserIds = [];
  } else if (input.allowedUserIds !== undefined) {
    nextAllowedUserIds = Array.from(new Set([...input.allowedUserIds, member.uid].filter(Boolean)));
  } else if (nextAllowedUserIds.length === 0) {
    nextAllowedUserIds = [member.uid];
  }

  const nextEffectiveFrom = input.effectiveFrom ?? doc.effectiveFrom;
  const nextEffectiveTo = input.effectiveTo !== undefined ? input.effectiveTo : doc.effectiveTo;
  if (nextEffectiveTo && nextEffectiveTo < nextEffectiveFrom) {
    throw new DocumentServiceError(
      400,
      'INVALID_DATE_RANGE',
      'Expiry date cannot be earlier than the effective date.'
    );
  }

  let nextPolicyKey = input.policyKey !== undefined ? input.policyKey.trim() : doc.policyKey;
  const nextSupersedesId =
    input.supersedesId !== undefined ? input.supersedesId.trim() : doc.supersedesId;

  if (nextSupersedesId) {
    if (nextSupersedesId === documentId) {
      throw new DocumentServiceError(
        400,
        'SELF_SUPERSESSION_BLOCKED',
        'A document cannot supersede itself.'
      );
    }
    const prevDoc = await store.getDoc<KnowledgeDocument>(
      auth.idToken,
      `organizations/${orgId}/documents/${nextSupersedesId}`
    );
    if (
      !prevDoc ||
      prevDoc.orgId !== orgId ||
      prevDoc.ownerDepartmentId !== doc.ownerDepartmentId ||
      prevDoc.status !== 'PUBLISHED'
    ) {
      throw new DocumentServiceError(
        400,
        'INVALID_PREDECESSOR',
        'Supersedes reference must point to an active PUBLISHED document in the same department.'
      );
    }
    if (prevDoc.policyKey) {
      if (!nextPolicyKey) {
        nextPolicyKey = prevDoc.policyKey;
      } else if (prevDoc.policyKey !== nextPolicyKey) {
        throw new DocumentServiceError(
          400,
          'POLICY_KEY_MISMATCH',
          `Policy identifier must match the superseded document's policy key ("${prevDoc.policyKey}").`
        );
      }
    }
    await validateNoConflictingReplacement(
      auth,
      member,
      {
        departmentId: doc.ownerDepartmentId,
        supersedesId: nextSupersedesId,
        excludeDocId: documentId,
        todayIso: todayIsoUtc(now()),
      },
      deps
    );
  }

  const nextPublishedAllowedUserIds =
    doc.status === 'PUBLISHED' && nextAudience === 'RESTRICTED' ? nextAllowedUserIds : [];

  const fields: Record<string, unknown> = {
    title: input.title !== undefined ? input.title.trim() : doc.title,
    category: input.category ?? doc.category,
    responsibleOwnerId:
      input.responsibleOwnerId !== undefined
        ? input.responsibleOwnerId.trim()
        : doc.responsibleOwnerId,
    audience: nextAudience,
    allowedUserIds: nextAllowedUserIds,
    publishedAllowedUserIds: nextPublishedAllowedUserIds,
    policyKey: nextPolicyKey,
    version: input.version !== undefined ? input.version.trim() : doc.version,
    effectiveFrom: nextEffectiveFrom,
    effectiveTo: nextEffectiveTo,
    supersedesId: nextSupersedesId,
  };

  try {
    await store.commit(auth.idToken, [
      {
        type: 'update',
        path: `organizations/${orgId}/documents/${documentId}`,
        fields,
        updateMask: Object.keys(fields),
        serverTimestamps: ['updatedAt'],
      },
    ]);
    await recordAuditBestEffort(
      store,
      auth.idToken,
      orgId,
      auth.uid,
      'DOCUMENT_METADATA_UPDATED',
      documentId,
      'SUCCESS',
      `Updated metadata for "${String(fields.title).slice(0, 80)}"`
    );
  } catch (err) {
    await logDocumentPermissionDiagnostic('METADATA_UPDATE_COMMIT', member, doc, err, {
      store,
      idToken: auth.idToken,
      docPath: `organizations/${orgId}/documents/${documentId}`,
      writeFieldsKeys: Object.keys(fields),
      updateMask: Object.keys(fields),
    });
    throw err;
  }

  const updated = await store.getDoc<KnowledgeDocument>(
    auth.idToken,
    `organizations/${orgId}/documents/${documentId}`
  );
  if (!updated) {
    throw new DocumentServiceError(503, 'READBACK_FAILED', 'Unable to read back updated document.', true);
  }
  return updated;
}

/**
 * Approves and atomically publishes a PENDING_APPROVAL document.
 * ONLY an assigned Knowledge Owner of the document's department may approve.
 * Enforces explicit supersession (no silent replacement, no future-dated supersession)
 * and the 500 active chunks/org cap.
 */
export async function approveAndPublishDocument(
  auth: RequestAuthContext,
  member: Member,
  documentId: string,
  deps?: DocumentServiceDeps
): Promise<KnowledgeDocument> {
  const { store, now } = getDeps(deps);
  const orgId = member.orgId;

  const doc = await store.getDoc<KnowledgeDocument>(
    auth.idToken,
    `organizations/${orgId}/documents/${documentId}`
  );
  if (!doc || doc.orgId !== orgId) {
    throw new DocumentServiceError(404, 'DOCUMENT_NOT_FOUND', 'Document not found.');
  }

  if (!isOwnerOfDepartment(member, doc.ownerDepartmentId, orgId)) {
    throw new DocumentServiceError(
      403,
      'OWNER_APPROVAL_REQUIRED',
      'Only an assigned Knowledge Owner for this department can approve and publish documents.'
    );
  }

  if (doc.status === 'PUBLISHED') {
    throw new DocumentServiceError(
      409,
      'ALREADY_PUBLISHED',
      'This document has already been approved and published.'
    );
  }

  if (doc.status !== 'PENDING_APPROVAL') {
    throw new DocumentServiceError(
      409,
      'INVALID_TRANSITION',
      `Only PENDING_APPROVAL documents can be approved (current status: ${doc.status}).`
    );
  }

  if (doc.chunkCount <= 0 || doc.stagingIndexGeneration <= 0 || doc.embeddingDimensions !== 768) {
    throw new DocumentServiceError(
      409,
      'INDEX_NOT_READY',
      'Document chunks and 768-dimensional embeddings are not ready for publication.'
    );
  }

  const today = todayIsoUtc(now());
  let predecessor: KnowledgeDocument | null = null;
  let isImmediateSupersession = false;

  if (doc.supersedesId) {
    predecessor = await store.getDoc<KnowledgeDocument>(
      auth.idToken,
      `organizations/${orgId}/documents/${doc.supersedesId}`
    );
    if (!predecessor || predecessor.orgId !== orgId) {
      throw new DocumentServiceError(
        404,
        'PREDECESSOR_NOT_FOUND',
        'The document marked for supersession no longer exists.'
      );
    }
    if (predecessor.ownerDepartmentId !== doc.ownerDepartmentId) {
      throw new DocumentServiceError(
        403,
        'PREDECESSOR_DEPARTMENT_MISMATCH',
        'Cannot supersede a document belonging to another department.'
      );
    }
    if (predecessor.status !== 'PUBLISHED') {
      throw new DocumentServiceError(
        409,
        'PREDECESSOR_NOT_PUBLISHED',
        `The referenced predecessor document is no longer PUBLISHED (status: ${predecessor.status}).`
      );
    }
    if (predecessor.policyKey && predecessor.policyKey !== doc.policyKey) {
      throw new DocumentServiceError(
        400,
        'POLICY_KEY_MISMATCH',
        'Replacement document must share the exact same policyKey as the superseded document.'
      );
    }
    isImmediateSupersession = doc.effectiveFrom <= today;
  }

  // Enforce active chunks per organisation budget (500 max) and conflict check against scheduled replacements
  const publishedDocs = await listPermittedDocuments(
    auth,
    member,
    { status: 'PUBLISHED' },
    deps
  );
  if (predecessor) {
    const competingScheduled = publishedDocs.find(
      (d) => d.id !== documentId && d.supersedesId === predecessor!.id
    );
    if (competingScheduled) {
      throw new DocumentServiceError(
        409,
        'CONFLICTING_REPLACEMENT',
        `Another published scheduled replacement ("${competingScheduled.title}" v${competingScheduled.version}) already targets this policy.`
      );
    }
  }

  const currentActiveChunks = publishedDocs.reduce((sum, d) => {
    // Only reclaim predecessor chunk budget immediately when predecessor is superseded in this atomic batch
    if (predecessor && isImmediateSupersession && d.id === predecessor.id) return sum;
    return sum + (d.chunkCount || 0);
  }, 0);

  if (currentActiveChunks + doc.chunkCount > BLUEPRINT_LIMITS.MAX_ACTIVE_CHUNKS_PER_ORG) {
    throw new DocumentServiceError(
      409,
      'ACTIVE_CHUNK_LIMIT_EXCEEDED',
      `Publishing this document (${doc.chunkCount} chunks) would exceed the organisation limit of ${BLUEPRINT_LIMITS.MAX_ACTIVE_CHUNKS_PER_ORG} active chunks. Archive or supersede unused documents first.`
    );
  }

  const publishedAllowedUserIds = doc.audience === 'RESTRICTED' ? doc.allowedUserIds : [];

  const writes: CommitWrite[] = [
    {
      type: 'update',
      path: `organizations/${orgId}/documents/${documentId}`,
      fields: {
        status: 'PUBLISHED',
        activeIndexGeneration: doc.stagingIndexGeneration,
        approvedBy: auth.uid,
        publishedAllowedUserIds,
      },
      updateMask: ['status', 'activeIndexGeneration', 'approvedBy', 'publishedAllowedUserIds'],
      serverTimestamps: ['approvedAt', 'updatedAt'],
    },
  ];

  if (predecessor && isImmediateSupersession) {
    writes.push({
      type: 'update',
      path: `organizations/${orgId}/documents/${predecessor.id}`,
      fields: {
        status: 'SUPERSEDED',
        supersededById: documentId,
        activeIndexGeneration: 0,
        publishedAllowedUserIds: [],
      },
      updateMask: ['status', 'supersededById', 'activeIndexGeneration', 'publishedAllowedUserIds'],
      serverTimestamps: ['updatedAt'],
    });
  }

  try {
    await store.commit(auth.idToken, writes);
    const auditAction = predecessor
      ? isImmediateSupersession
        ? 'DOCUMENT_PUBLISHED_AND_SUPERSEDED'
        : 'DOCUMENT_PUBLISHED_SCHEDULED_REPLACEMENT'
      : 'DOCUMENT_PUBLISHED';
    const auditSummary = predecessor
      ? isImmediateSupersession
        ? `Published "${doc.title.slice(0, 60)}" v${doc.version} and superseded ${predecessor.id}`
        : `Approved & scheduled "${doc.title.slice(0, 60)}" v${doc.version} for ${doc.effectiveFrom}; predecessor ${predecessor.id} remains active until then`
      : `Published "${doc.title.slice(0, 80)}" v${doc.version} (${doc.chunkCount} chunks)`;
    await recordAuditBestEffort(
      store,
      auth.idToken,
      orgId,
      auth.uid,
      auditAction,
      documentId,
      'SUCCESS',
      auditSummary
    );
  } catch (err) {
    await logDocumentPermissionDiagnostic('APPROVE_PUBLISH_COMMIT', member, doc, err, {
      store,
      idToken: auth.idToken,
      docPath: `organizations/${orgId}/documents/${documentId}`,
      writeFieldsKeys: ['status', 'activeIndexGeneration', 'approvedBy', 'publishedAllowedUserIds'],
      updateMask: ['status', 'activeIndexGeneration', 'approvedBy', 'publishedAllowedUserIds'],
    });
    throw err;
  }

  const published = await store.getDoc<KnowledgeDocument>(
    auth.idToken,
    `organizations/${orgId}/documents/${documentId}`
  );
  if (!published) {
    throw new DocumentServiceError(503, 'READBACK_FAILED', 'Unable to read back published document.', true);
  }
  return published;
}

export async function rejectPendingDocument(
  auth: RequestAuthContext,
  member: Member,
  documentId: string,
  reason: string,
  deps?: DocumentServiceDeps
): Promise<KnowledgeDocument> {
  const { store } = getDeps(deps);
  const orgId = member.orgId;

  const doc = await store.getDoc<KnowledgeDocument>(
    auth.idToken,
    `organizations/${orgId}/documents/${documentId}`
  );
  if (!doc || doc.orgId !== orgId) {
    throw new DocumentServiceError(404, 'DOCUMENT_NOT_FOUND', 'Document not found.');
  }
  if (!isOwnerOfDepartment(member, doc.ownerDepartmentId, orgId)) {
    throw new DocumentServiceError(
      403,
      'OWNER_REQUIRED',
      'Only an assigned Knowledge Owner for this department can reject pending documents.'
    );
  }
  if (doc.status !== 'PENDING_APPROVAL') {
    throw new DocumentServiceError(
      409,
      'INVALID_TRANSITION',
      `Only PENDING_APPROVAL documents can be rejected (current status: ${doc.status}).`
    );
  }

  const cleanReason = reason.trim().slice(0, 400);
  if (cleanReason.length < 3) {
    throw new DocumentServiceError(
      400,
      'REJECTION_REASON_REQUIRED',
      'Please provide a brief rejection reason (at least 3 characters).'
    );
  }

  try {
    await store.commit(auth.idToken, [
      {
        type: 'update',
        path: `organizations/${orgId}/documents/${documentId}`,
        fields: {
          status: 'REJECTED',
          rejectionReason: cleanReason,
        },
        updateMask: ['status', 'rejectionReason'],
        serverTimestamps: ['updatedAt'],
      },
    ]);
    await recordAuditBestEffort(
      store,
      auth.idToken,
      orgId,
      auth.uid,
      'DOCUMENT_REJECTED',
      documentId,
      'SUCCESS',
      `Rejected pending document "${doc.title.slice(0, 80)}"`
    );
  } catch (err) {
    await logDocumentPermissionDiagnostic('REJECT_COMMIT', member, doc, err, {
      store,
      idToken: auth.idToken,
      docPath: `organizations/${orgId}/documents/${documentId}`,
      writeFieldsKeys: ['status', 'rejectionReason'],
      updateMask: ['status', 'rejectionReason'],
    });
    throw err;
  }

  const updated = await store.getDoc<KnowledgeDocument>(
    auth.idToken,
    `organizations/${orgId}/documents/${documentId}`
  );
  if (!updated) {
    throw new DocumentServiceError(503, 'READBACK_FAILED', 'Unable to read back rejected document.', true);
  }
  return updated;
}

export async function archiveDocument(
  auth: RequestAuthContext,
  member: Member,
  documentId: string,
  deps?: DocumentServiceDeps
): Promise<KnowledgeDocument> {
  const { store } = getDeps(deps);
  const orgId = member.orgId;

  const doc = await store.getDoc<KnowledgeDocument>(
    auth.idToken,
    `organizations/${orgId}/documents/${documentId}`
  );
  if (!doc || doc.orgId !== orgId) {
    throw new DocumentServiceError(404, 'DOCUMENT_NOT_FOUND', 'Document not found.');
  }
  if (!isOwnerOfDepartment(member, doc.ownerDepartmentId, orgId)) {
    throw new DocumentServiceError(
      403,
      'OWNER_REQUIRED',
      'Only an assigned Knowledge Owner for this department can archive documents.'
    );
  }
  if (doc.status === 'ARCHIVED') {
    throw new DocumentServiceError(409, 'ALREADY_ARCHIVED', 'This document is already archived.');
  }
  if (doc.status === 'SUPERSEDED') {
    throw new DocumentServiceError(
      409,
      'ALREADY_SUPERSEDED',
      'Superseded documents are already retired in version history and do not need to be archived.'
    );
  }

  try {
    await store.commit(auth.idToken, [
      {
        type: 'update',
        path: `organizations/${orgId}/documents/${documentId}`,
        fields: {
          status: 'ARCHIVED',
          activeIndexGeneration: 0,
          publishedAllowedUserIds: [],
        },
        updateMask: ['status', 'activeIndexGeneration', 'publishedAllowedUserIds'],
        serverTimestamps: ['updatedAt'],
      },
    ]);
    await recordAuditBestEffort(
      store,
      auth.idToken,
      orgId,
      auth.uid,
      'DOCUMENT_ARCHIVED',
      documentId,
      'SUCCESS',
      `Archived document "${doc.title.slice(0, 80)}" and removed from active index`
    );
  } catch (err) {
    await logDocumentPermissionDiagnostic('ARCHIVE_COMMIT', member, doc, err, {
      store,
      idToken: auth.idToken,
      docPath: `organizations/${orgId}/documents/${documentId}`,
      writeFieldsKeys: ['status', 'activeIndexGeneration', 'publishedAllowedUserIds'],
      updateMask: ['status', 'activeIndexGeneration', 'publishedAllowedUserIds'],
    });
    throw err;
  }
  clearCachedRecoveryFile(orgId, documentId);

  const updated = await store.getDoc<KnowledgeDocument>(
    auth.idToken,
    `organizations/${orgId}/documents/${documentId}`
  );
  if (!updated) {
    throw new DocumentServiceError(503, 'READBACK_FAILED', 'Unable to read back archived document.', true);
  }
  return updated;
}

/**
 * Permission-checked Source Viewer payload (`GET /api/sources/:id`).
 * Re-verifies organisation isolation, lifecycle visibility, and audience permissions before returning chunks.
 * Strips raw 768-float embedding arrays from the HTTP payload.
 */
export async function getDocumentSourceView(
  auth: RequestAuthContext,
  member: Member,
  documentId: string,
  deps?: DocumentServiceDeps
): Promise<SourceViewerPayload> {
  const { store, now } = getDeps(deps);
  const orgId = member.orgId;

  const doc = await store.getDoc<KnowledgeDocument>(
    auth.idToken,
    `organizations/${orgId}/documents/${documentId}`
  );
  if (!doc || doc.orgId !== orgId || !canMemberReadChunks(member, doc)) {
    throw new DocumentServiceError(
      403,
      'SOURCE_ACCESS_DENIED',
      'You do not have permission to view this knowledge source.'
    );
  }

  const targetGen =
    doc.status === 'PUBLISHED' && doc.activeIndexGeneration > 0
      ? doc.activeIndexGeneration
      : doc.stagingIndexGeneration;

  let chunks: SourceChunkView[] = [];
  if (targetGen > 0) {
    const rawChunks = await store.queryCollection<DocumentChunk>(
      auth.idToken,
      `organizations/${orgId}/documents/${documentId}`,
      'chunks',
      [
        { field: 'orgId', op: 'EQUAL', value: orgId },
        { field: 'documentId', op: 'EQUAL', value: documentId },
        { field: 'indexGeneration', op: 'EQUAL', value: targetGen },
      ],
      BLUEPRINT_LIMITS.MAX_CHUNKS_PER_FILE
    );

    chunks = rawChunks
      .sort((a, b) => a.chunkIndex - b.chunkIndex)
      .map((c) => ({
        id: c.id,
        chunkIndex: c.chunkIndex,
        indexGeneration: c.indexGeneration,
        text: c.text,
        locator: c.locator,
        structuredRows: c.structuredRows ?? [],
        embeddingDimensions: c.embeddingDimensions ?? 0,
        ready: Boolean(c.ready),
      }));
  }

  const dept = await store.getDoc<Department>(
    auth.idToken,
    `organizations/${orgId}/departments/${doc.ownerDepartmentId}`
  );

  return {
    document: doc,
    chunks,
    departmentName: dept?.name || doc.ownerDepartmentId,
    isCurrentlyApplicable: isDocumentCurrentlyApplicable(doc, now()),
  };
}

/**
 * Returns permission-filtered version history for a document by walking both explicit
 * supersedesId/supersededById links and matching policyKey within the same department.
 */
export async function getDocumentVersionHistory(
  auth: RequestAuthContext,
  member: Member,
  documentId: string,
  deps?: DocumentServiceDeps
): Promise<{ currentDocumentId: string; versions: KnowledgeDocument[] }> {
  const { store } = getDeps(deps);
  const orgId = member.orgId;

  const target = await store.getDoc<KnowledgeDocument>(
    auth.idToken,
    `organizations/${orgId}/documents/${documentId}`
  );
  if (!target || target.orgId !== orgId || !canMemberViewDocument(member, target)) {
    throw new DocumentServiceError(
      403,
      'HISTORY_ACCESS_DENIED',
      'You do not have permission to view version history for this document.'
    );
  }

  const deptDocs = await listPermittedDocuments(
    auth,
    member,
    { departmentId: target.ownerDepartmentId },
    deps
  );

  const byId = new Map<string, KnowledgeDocument>();
  for (const d of deptDocs) {
    byId.set(d.id, d);
  }
  byId.set(target.id, target);

  // Build undirected adjacency across explicit replacement links and shared policyKey
  const relatedIds = new Set<string>([target.id]);
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const candidate of byId.values()) {
      const linkedByPointer =
        relatedIds.has(candidate.id) ||
        (candidate.supersedesId && relatedIds.has(candidate.supersedesId)) ||
        (candidate.supersededById && relatedIds.has(candidate.supersededById));

      const linkedByPolicyKey =
        Boolean(target.policyKey) && candidate.policyKey === target.policyKey;

      if (linkedByPointer || linkedByPolicyKey) {
        if (!relatedIds.has(candidate.id)) {
          relatedIds.add(candidate.id);
          expanded = true;
        }
        if (candidate.supersedesId && byId.has(candidate.supersedesId) && !relatedIds.has(candidate.supersedesId)) {
          relatedIds.add(candidate.supersedesId);
          expanded = true;
        }
        if (candidate.supersededById && byId.has(candidate.supersededById) && !relatedIds.has(candidate.supersededById)) {
          relatedIds.add(candidate.supersededById);
          expanded = true;
        }
      }
    }
  }

  const versions = Array.from(relatedIds)
    .map((id) => byId.get(id))
    .filter((d): d is KnowledgeDocument => d !== undefined && canMemberViewDocument(member, d))
    .sort((a, b) => {
      const aTime = a.createdAt || a.updatedAt || '';
      const bTime = b.createdAt || b.updatedAt || '';
      return bTime.localeCompare(aTime);
    });

  return {
    currentDocumentId: target.id,
    versions,
  };
}

/**
 * Inspects whether an UPLOADED, PROCESSING, or FAILED document can be resumed directly
 * (from staged Firestore chunks or transient in-memory buffer) or requires reselecting the file.
 */
export async function getDocumentRecoveryStatus(
  auth: RequestAuthContext,
  member: Member,
  documentId: string,
  deps?: DocumentServiceDeps
): Promise<DocumentRecoveryStatus> {
  const { store, now } = getDeps(deps);
  const orgId = member.orgId;

  const doc = await store.getDoc<KnowledgeDocument>(
    auth.idToken,
    `organizations/${orgId}/documents/${documentId}`
  );
  if (!doc || doc.orgId !== orgId) {
    throw new DocumentServiceError(404, 'DOCUMENT_NOT_FOUND', 'Document not found.');
  }
  if (!canRunDocumentPipeline(member, doc)) {
    throw new DocumentServiceError(
      403,
      'DOCUMENT_ACCESS_DENIED',
      'Only an assigned Knowledge Owner for this department can inspect recovery status for this document.'
    );
  }

  const nowMs = now().getTime();
  const updatedMs = Date.parse(doc.updatedAt || doc.createdAt || '');
  const elapsedSinceUpdateMs = Number.isFinite(updatedMs) ? Math.max(0, nowMs - updatedMs) : 0;
  const isStaleProcessing =
    doc.status === 'PROCESSING' && elapsedSinceUpdateMs >= BLUEPRINT_LIMITS.PROCESSING_STALE_MS;
  const hasStagedChunks = doc.chunkCount > 0 && doc.stagingIndexGeneration > 0;
  const hasCachedFile = Boolean(getCachedRecoveryFile(orgId, documentId, nowMs));
  const hasRecoverableContent = hasStagedChunks || hasCachedFile;

  if (doc.status === 'UPLOADED') {
    return {
      documentId: doc.id,
      status: doc.status,
      fileName: doc.fileName,
      isStaleProcessing: false,
      elapsedSinceUpdateMs,
      hasStagedChunks,
      hasCachedFile,
      hasRecoverableContent,
      recoveryMode: hasRecoverableContent ? 'DIRECT_RESUME' : 'RESELECT_FILE',
      stageLabel: 'File received (processing interrupted)',
      message: hasRecoverableContent
        ? 'The uploaded content is still available on the server. Resume processing now to extract and index this document.'
        : `Processing did not complete for "${doc.fileName}", and the original file bytes are no longer held in server memory. Reselect the file to recover this exact document record without creating a duplicate.`,
    };
  }

  if (doc.status === 'PROCESSING') {
    return {
      documentId: doc.id,
      status: doc.status,
      fileName: doc.fileName,
      isStaleProcessing,
      elapsedSinceUpdateMs,
      hasStagedChunks,
      hasCachedFile,
      hasRecoverableContent,
      recoveryMode: isStaleProcessing
        ? hasRecoverableContent
          ? 'DIRECT_RESUME'
          : 'RESELECT_FILE'
        : 'NOT_APPLICABLE',
      stageLabel: isStaleProcessing
        ? 'Processing stalled (recovery available)'
        : 'Preparing searchable knowledge',
      message: isStaleProcessing
        ? hasRecoverableContent
          ? 'Processing appears to have stalled. You can safely resume processing now.'
          : `Processing appears to have stalled and original file bytes are unavailable. Reselect "${doc.fileName}" to recover this document record or cancel the incomplete upload.`
        : 'Document extraction and embedding generation are currently running. Check back in a moment.',
    };
  }

  if (doc.status === 'FAILED') {
    return {
      documentId: doc.id,
      status: doc.status,
      fileName: doc.fileName,
      isStaleProcessing: false,
      elapsedSinceUpdateMs,
      hasStagedChunks,
      hasCachedFile,
      hasRecoverableContent,
      recoveryMode: hasRecoverableContent ? 'DIRECT_RESUME' : 'RESELECT_FILE',
      stageLabel: 'Processing failed (recoverable)',
      message: hasStagedChunks
        ? 'Text extraction succeeded earlier. Retry processing to generate searchable embeddings without re-uploading.'
        : hasCachedFile
          ? 'The original file is still cached on the server. Resume processing to retry extraction and indexing.'
          : `No extracted chunks were saved before failure (${doc.errorCode || 'PROCESSING_FAILED'}). Reselect "${doc.fileName}" (or a corrected file) to recover this document record without creating a duplicate.`,
    };
  }

  return {
    documentId: doc.id,
    status: doc.status,
    fileName: doc.fileName,
    isStaleProcessing: false,
    elapsedSinceUpdateMs,
    hasStagedChunks,
    hasCachedFile,
    hasRecoverableContent,
    recoveryMode: 'NOT_APPLICABLE',
    stageLabel:
      doc.status === 'PENDING_APPROVAL'
        ? 'Ready for approval'
        : doc.status === 'PUBLISHED'
          ? 'Published'
          : doc.status,
    message: `This document is currently ${doc.status} and does not require processing recovery.`,
  };
}

/**
 * Safely and idempotently resumes processing for an UPLOADED, stale PROCESSING, or FAILED document
 * on the EXISTING document record (never creating duplicates or marking incomplete docs as Pending/Published).
 */
export async function resumeDocumentProcessing(
  auth: RequestAuthContext,
  member: Member,
  documentId: string,
  reselectedFile?: { buffer: Buffer; originalname: string; mimetype: string },
  deps?: DocumentServiceDeps
): Promise<KnowledgeDocument> {
  const { store, embedTexts, now } = getDeps(deps);
  const orgId = member.orgId;
  const startedAtMs = Date.now();

  const doc = await store.getDoc<KnowledgeDocument>(
    auth.idToken,
    `organizations/${orgId}/documents/${documentId}`
  );
  if (!doc || doc.orgId !== orgId) {
    throw new DocumentServiceError(404, 'DOCUMENT_NOT_FOUND', 'Document not found.');
  }

  const isDeptOwner = isOwnerOfDepartment(member, doc.ownerDepartmentId, orgId);
  if (!canRunDocumentPipeline(member, doc)) {
    throw new DocumentServiceError(
      403,
      'OWNER_REQUIRED',
      'Only an assigned Knowledge Owner for this department can resume processing for this document.'
    );
  }

  if (!['UPLOADED', 'PROCESSING', 'FAILED'].includes(doc.status)) {
    throw new DocumentServiceError(
      409,
      'INVALID_TRANSITION',
      `Only Uploaded, stalled Processing, or Failed documents can be resumed (current status: ${doc.status}).`
    );
  }

  const nowMs = now().getTime();
  const updatedMs = Date.parse(doc.updatedAt || doc.createdAt || '');
  const elapsedMs = Number.isFinite(updatedMs) ? Math.max(0, nowMs - updatedMs) : 0;

  if (doc.status === 'PROCESSING' && elapsedMs < BLUEPRINT_LIMITS.PROCESSING_STALE_MS) {
    throw new DocumentServiceError(
      409,
      'PROCESSING_IN_PROGRESS',
      'This document is currently being processed. Please wait a moment and refresh before attempting recovery.'
    );
  }

  // Resolve file source: 1) Reselected file, 2) Staged Firestore chunks, 3) Transient in-memory cache
  const cachedFile = !reselectedFile ? getCachedRecoveryFile(orgId, documentId, nowMs) : null;
  const activeFile = reselectedFile ?? cachedFile;

  // Path A: Resume directly from staged chunks in Firestore (no file upload required)
  if (!reselectedFile && doc.chunkCount > 0 && doc.stagingIndexGeneration > 0) {
    const allChunks = await store.queryCollection<DocumentChunk>(
      auth.idToken,
      `organizations/${orgId}/documents/${documentId}`,
      'chunks',
      [
        { field: 'orgId', op: 'EQUAL', value: orgId },
        { field: 'documentId', op: 'EQUAL', value: documentId },
        { field: 'indexGeneration', op: 'EQUAL', value: doc.stagingIndexGeneration },
      ],
      BLUEPRINT_LIMITS.MAX_CHUNKS_PER_FILE
    );
    const staged = allChunks.sort((a, b) => a.chunkIndex - b.chunkIndex);
    if (staged.length > 0) {
      const nextGen = doc.stagingIndexGeneration + 1;
      const nextOpId = makeId('op');

      try {
        await store.commit(auth.idToken, [
          {
            type: 'update',
            path: `organizations/${orgId}/documents/${documentId}`,
            fields: {
              status: 'PROCESSING',
              operationId: nextOpId,
              stagingIndexGeneration: nextGen,
              errorCode: '',
              errorMessage: '',
            },
            updateMask: [
              'status',
              'operationId',
              'stagingIndexGeneration',
              'errorCode',
              'errorMessage',
            ],
            serverTimestamps: ['updatedAt'],
          },
        ]);
      } catch (err) {
        await logDocumentPermissionDiagnostic('RESUME_PATH_A_START', member, doc, err, {
          store,
          idToken: auth.idToken,
          docPath: `organizations/${orgId}/documents/${documentId}`,
          writeFieldsKeys: ['status', 'operationId', 'stagingIndexGeneration', 'errorCode', 'errorMessage'],
          updateMask: ['status', 'operationId', 'stagingIndexGeneration', 'errorCode', 'errorMessage'],
        });
        throw err;
      }

      const embedStartedAtMs = Date.now();
      let embResult: Awaited<ReturnType<EmbedTextsFn>> | null = null;
      let embeddingErr: unknown = null;
      try {
        embResult = await withBoundedTimeout(
          embedTexts(staged.map((c) => c.text)),
          BLUEPRINT_LIMITS.EMBEDDING_TIMEOUT_MS,
          () =>
            new EmbeddingServiceError(
              503,
              'EMBEDDING_TIMEOUT',
              'Preparing searchable embeddings timed out while contacting Gemini. You can safely retry processing.',
              true
            )
        );
      } catch (err) {
        embeddingErr = err;
      }
      const embedMs = Date.now() - embedStartedAtMs;

      if (embResult) {
        const drafts: ParsedChunkDraft[] = staged.map((c, idx) => ({
          chunkIndex: idx,
          text: c.text,
          locator: c.locator,
          structuredRows: c.structuredRows ?? [],
        }));
        const writeStartedAtMs = Date.now();
        try {
          await writeChunksInBatches(
            store,
            auth.idToken,
            orgId,
            documentId,
            nextGen,
            drafts,
            embResult.vectors,
            embResult.model,
            embResult.dimensions
          );

          await store.commit(auth.idToken, [
            {
              type: 'update',
              path: `organizations/${orgId}/documents/${documentId}`,
              fields: {
                status: 'PENDING_APPROVAL',
                stagingIndexGeneration: nextGen,
                chunkCount: drafts.length,
                embeddingModel: embResult.model,
                embeddingDimensions: embResult.dimensions,
                publishedAllowedUserIds: [],
                errorCode: '',
                errorMessage: '',
              },
              updateMask: [
                'status',
                'stagingIndexGeneration',
                'chunkCount',
                'embeddingModel',
                'embeddingDimensions',
                'publishedAllowedUserIds',
                'errorCode',
                'errorMessage',
              ],
              serverTimestamps: ['updatedAt'],
            },
          ]);
          await recordAuditBestEffort(
            store,
            auth.idToken,
            orgId,
            auth.uid,
            'DOCUMENT_RECOVERY_SUCCEEDED',
            documentId,
            'SUCCESS',
            `Resumed processing from staged chunks in generation ${nextGen} (${drafts.length} chunks, ${embResult.dimensions}d)`
          );
          clearCachedRecoveryFile(orgId, documentId);
          console.info(
            `[Z-Brain Recovery] stage=COMPLETE mode=PATH_A doc=${documentId} org=${orgId} chunks=${drafts.length} embedMs=${embedMs} writeMs=${Date.now() - writeStartedAtMs} totalMs=${Date.now() - startedAtMs}`
          );
        } catch (err) {
          await logDocumentPermissionDiagnostic('RESUME_PATH_A_COMMIT', member, doc, err, {
            store,
            idToken: auth.idToken,
            docPath: `organizations/${orgId}/documents/${documentId}`,
            writeFieldsKeys: [
              'status',
              'stagingIndexGeneration',
              'chunkCount',
              'embeddingModel',
              'embeddingDimensions',
              'publishedAllowedUserIds',
              'errorCode',
              'errorMessage',
            ],
            updateMask: [
              'status',
              'stagingIndexGeneration',
              'chunkCount',
              'embeddingModel',
              'embeddingDimensions',
              'publishedAllowedUserIds',
              'errorCode',
              'errorMessage',
            ],
          });
          await markDocumentFailedBestEffort(
            store,
            auth.idToken,
            orgId,
            auth.uid,
            documentId,
            err instanceof FirestoreRestError ? err.code : 'INDEX_STORAGE_FAILED',
            'Document chunks or status update could not be saved during recovery. Please try again.',
            member
          );
          throw err;
        }
      } else {
        const code =
          embeddingErr instanceof EmbeddingServiceError ? embeddingErr.code : 'EMBEDDING_RECOVERY_FAILED';
        const message =
          embeddingErr instanceof Error ? embeddingErr.message : 'Resumed embedding generation failed.';
        try {
          await store.commit(auth.idToken, [
            {
              type: 'update',
              path: `organizations/${orgId}/documents/${documentId}`,
              fields: {
                status: 'FAILED',
                stagingIndexGeneration: doc.stagingIndexGeneration,
                publishedAllowedUserIds: [],
                errorCode: code.slice(0, 80),
                errorMessage: message.slice(0, 400),
              },
              updateMask: [
                'status',
                'stagingIndexGeneration',
                'publishedAllowedUserIds',
                'errorCode',
                'errorMessage',
              ],
              serverTimestamps: ['updatedAt'],
            },
          ]);
          await recordAuditBestEffort(
            store,
            auth.idToken,
            orgId,
            auth.uid,
            'DOCUMENT_PROCESSING_FAILED',
            documentId,
            'FAILURE',
            `Resumed processing failed (${code})`
          );
        } catch (cleanupErr) {
          await logDocumentPermissionDiagnostic('RESUME_PATH_A_MARK_FAILED', member, doc, cleanupErr, {
            store,
            idToken: auth.idToken,
            docPath: `organizations/${orgId}/documents/${documentId}`,
            writeFieldsKeys: ['status', 'stagingIndexGeneration', 'publishedAllowedUserIds', 'errorCode', 'errorMessage'],
            updateMask: ['status', 'stagingIndexGeneration', 'publishedAllowedUserIds', 'errorCode', 'errorMessage'],
          });
        }
      }

      const updated = await store.getDoc<KnowledgeDocument>(
        auth.idToken,
        `organizations/${orgId}/documents/${documentId}`
      );
      if (!updated) {
        throw new DocumentServiceError(503, 'READBACK_FAILED', 'Unable to read back recovered document.', true);
      }
      return updated;
    }
  }

  // Path B: Require file content (either reselected by Owner or held in transient cache)
  if (!activeFile) {
    throw new DocumentServiceError(
      422,
      'REUPLOAD_FILE_REQUIRED',
      `The original file content for "${doc.fileName}" is no longer available on the server. Please reselect the file to resume processing on this document record without creating a duplicate.`
    );
  }

  if (reselectedFile && !isDeptOwner) {
    throw new DocumentServiceError(
      403,
      'OWNER_REQUIRED',
      'Only an assigned department Knowledge Owner can attach a file to recover this document.'
    );
  }

  if (!activeFile.buffer || activeFile.buffer.length === 0) {
    throw new DocumentServiceError(400, 'EMPTY_FILE', 'Selected file is empty.');
  }
  if (activeFile.buffer.length > BLUEPRINT_LIMITS.MAX_FILE_BYTES) {
    throw new DocumentServiceError(
      400,
      'FILE_TOO_LARGE',
      'File exceeds the maximum allowed size of 5 MB.'
    );
  }

  const contentHash = crypto.createHash('sha256').update(activeFile.buffer).digest('hex');

  // Targeted duplicate check against other documents in same dept & audience
  const duplicateOther = await findActiveDuplicateInDepartment(store, auth, member, {
    departmentId: doc.ownerDepartmentId,
    audience: doc.audience,
    contentHash,
    excludeDocId: documentId,
    nowMs,
  });
  if (duplicateOther) {
    throw new DocumentServiceError(
      409,
      'DUPLICATE_DOCUMENT',
      `Another active or pending document ("${duplicateOther.title}") already has identical file content and audience. Cancel this incomplete upload instead of creating a duplicate.`
    );
  }

  let parsed: ParsedDocumentResult | null = null;
  let parseError: { code: string; message: string } | undefined;
  let detectedType: KnowledgeDocument['sourceType'] = doc.sourceType;

  try {
    parsed = await withBoundedTimeout(
      parseUploadedDocument(activeFile.buffer, activeFile.originalname, activeFile.mimetype),
      BLUEPRINT_LIMITS.PARSE_TIMEOUT_MS,
      () =>
        new DocumentParseError(
          504,
          'PARSE_TIMEOUT',
          'Reading the uploaded document timed out. Please check the file and try again.',
          true
        )
    );
    detectedType = parsed.sourceType;
  } catch (err) {
    if (err instanceof DocumentParseError) {
      if (
        err.code === 'UNSUPPORTED_FILE_TYPE' ||
        err.code === 'FILE_TOO_LARGE' ||
        err.code === 'USE_CONNECTOR_IMPORT' ||
        err.code === 'MAX_CHUNKS_EXCEEDED'
      ) {
        throw err;
      }
      const ext = activeFile.originalname.toLowerCase();
      if (ext.endsWith('.pdf')) detectedType = 'PDF';
      else if (ext.endsWith('.docx')) detectedType = 'DOCX';
      else if (ext.endsWith('.xlsx')) detectedType = 'XLSX';
      else if (ext.endsWith('.eml')) detectedType = 'EML';
      else detectedType = 'TXT';
      parseError = { code: err.code, message: err.message };
    } else {
      throw err;
    }
  }

  cacheRecoveryFile(orgId, documentId, activeFile, nowMs);

  const nextGen = Math.max(1, (doc.stagingIndexGeneration || 0) + 1);
  const nextOpId = makeId('op');
  const safeFileName = activeFile.originalname.replace(/[\r\n]/g, '').slice(0, 200) || doc.fileName;
  const sourceMetadata: SourceMetadata = parsed?.sourceMetadata ?? {
    sizeBytes: activeFile.buffer.length,
    mimeType: activeFile.mimetype || 'application/octet-stream',
  };

  // Transition existing record -> PROCESSING (idempotent on existing docId, zero duplicates)
  try {
    await store.commit(auth.idToken, [
      {
        type: 'update',
        path: `organizations/${orgId}/documents/${documentId}`,
        fields: {
          status: 'PROCESSING',
          operationId: nextOpId,
          stagingIndexGeneration: nextGen,
          fileName: safeFileName,
          sourceType: detectedType,
          contentHash,
          sourceMetadata,
          errorCode: '',
          errorMessage: '',
        },
        updateMask: [
          'status',
          'operationId',
          'stagingIndexGeneration',
          'fileName',
          'sourceType',
          'contentHash',
          'sourceMetadata',
          'errorCode',
          'errorMessage',
        ],
        serverTimestamps: ['updatedAt'],
      },
    ]);
  } catch (err) {
    console.error(
      `[Z-Brain Recovery] stage=START_PROCESSING doc=${documentId} org=${orgId} elapsedMs=${Date.now() - startedAtMs}:`,
      err instanceof Error ? err.message : String(err)
    );
    await logDocumentPermissionDiagnostic('RESUME_START_PROCESSING', member, doc, err, {
      store,
      idToken: auth.idToken,
      docPath: `organizations/${orgId}/documents/${documentId}`,
      writeFieldsKeys: [
        'status',
        'operationId',
        'stagingIndexGeneration',
        'fileName',
        'sourceType',
        'contentHash',
        'sourceMetadata',
        'errorCode',
        'errorMessage',
      ],
      updateMask: [
        'status',
        'operationId',
        'stagingIndexGeneration',
        'fileName',
        'sourceType',
        'contentHash',
        'sourceMetadata',
        'errorCode',
        'errorMessage',
      ],
    });
    await markDocumentFailedBestEffort(
      store,
      auth.idToken,
      orgId,
      auth.uid,
      documentId,
      err instanceof FirestoreRestError ? err.code : 'PROCESSING_START_FAILED',
      'Unable to resume processing for this document. Please check permissions and retry.',
      member
    );
    throw err;
  }

  if (!parsed || parseError) {
    const errCode = (parseError?.code || 'PARSE_FAILED').slice(0, 80);
    const errMsg = (parseError?.message || 'Document extraction failed.').slice(0, 400);
    await store.commit(auth.idToken, [
      {
        type: 'update',
        path: `organizations/${orgId}/documents/${documentId}`,
        fields: {
          status: 'FAILED',
          chunkCount: 0,
          embeddingModel: '',
          embeddingDimensions: 0,
          publishedAllowedUserIds: [],
          errorCode: errCode,
          errorMessage: errMsg,
        },
        updateMask: [
          'status',
          'chunkCount',
          'embeddingModel',
          'embeddingDimensions',
          'publishedAllowedUserIds',
          'errorCode',
          'errorMessage',
        ],
        serverTimestamps: ['updatedAt'],
      },
    ]);
    await recordAuditBestEffort(
      store,
      auth.idToken,
      orgId,
      auth.uid,
      'DOCUMENT_PROCESSING_FAILED',
      documentId,
      'FAILURE',
      `Recovery extraction failed (${errCode})`
    );
    const failedDoc = await store.getDoc<KnowledgeDocument>(
      auth.idToken,
      `organizations/${orgId}/documents/${documentId}`
    );
    if (!failedDoc) {
      throw new DocumentServiceError(503, 'READBACK_FAILED', 'Unable to read back failed document.', true);
    }
    return failedDoc;
  }

  const embedStartedAtMs = Date.now();
  let embResult: Awaited<ReturnType<EmbedTextsFn>> | null = null;
  let embeddingError: { code: string; message: string } | null = null;
  try {
    embResult = await withBoundedTimeout(
      embedTexts(parsed.chunks.map((c) => c.text)),
      BLUEPRINT_LIMITS.EMBEDDING_TIMEOUT_MS,
      () =>
        new EmbeddingServiceError(
          503,
          'EMBEDDING_TIMEOUT',
          'Preparing searchable embeddings timed out while contacting Gemini. You can safely retry processing.',
          true
        )
    );
  } catch (err) {
    embeddingError = {
      code: err instanceof EmbeddingServiceError ? err.code : 'EMBEDDING_FAILED',
      message: err instanceof Error ? err.message : 'Failed to generate document embeddings.',
    };
  }
  const embedMs = Date.now() - embedStartedAtMs;

  if (embResult) {
    const writeStartedAtMs = Date.now();
    try {
      await writeChunksInBatches(
        store,
        auth.idToken,
        orgId,
        documentId,
        nextGen,
        parsed.chunks,
        embResult.vectors,
        embResult.model,
        embResult.dimensions
      );
      await store.commit(auth.idToken, [
        {
          type: 'update',
          path: `organizations/${orgId}/documents/${documentId}`,
          fields: {
            status: 'PENDING_APPROVAL',
            stagingIndexGeneration: nextGen,
            chunkCount: parsed.chunks.length,
            embeddingModel: embResult.model,
            embeddingDimensions: embResult.dimensions,
            sourceMetadata,
            publishedAllowedUserIds: [],
            errorCode: '',
            errorMessage: '',
          },
          updateMask: [
            'status',
            'stagingIndexGeneration',
            'chunkCount',
            'embeddingModel',
            'embeddingDimensions',
            'sourceMetadata',
            'publishedAllowedUserIds',
            'errorCode',
            'errorMessage',
          ],
          serverTimestamps: ['updatedAt'],
        },
      ]);
      await recordAuditBestEffort(
        store,
        auth.idToken,
        orgId,
        auth.uid,
        'DOCUMENT_RECOVERY_SUCCEEDED',
        documentId,
        'SUCCESS',
        `Recovered and embedded ${parsed.chunks.length} chunks in generation ${nextGen} (${embResult.model}, ${embResult.dimensions}d)`
      );
      clearCachedRecoveryFile(orgId, documentId);
      console.info(
        `[Z-Brain Recovery] stage=COMPLETE mode=PATH_B doc=${documentId} org=${orgId} chunks=${parsed.chunks.length} embedMs=${embedMs} writeMs=${Date.now() - writeStartedAtMs} totalMs=${Date.now() - startedAtMs}`
      );
    } catch (err) {
      await logDocumentPermissionDiagnostic('RESUME_CHUNKS_OR_PENDING', member, doc, err, {
        store,
        idToken: auth.idToken,
        docPath: `organizations/${orgId}/documents/${documentId}`,
        writeFieldsKeys: [
          'status',
          'stagingIndexGeneration',
          'chunkCount',
          'embeddingModel',
          'embeddingDimensions',
          'sourceMetadata',
          'publishedAllowedUserIds',
          'errorCode',
          'errorMessage',
        ],
        updateMask: [
          'status',
          'stagingIndexGeneration',
          'chunkCount',
          'embeddingModel',
          'embeddingDimensions',
          'sourceMetadata',
          'publishedAllowedUserIds',
          'errorCode',
          'errorMessage',
        ],
      });
      await markDocumentFailedBestEffort(
        store,
        auth.idToken,
        orgId,
        auth.uid,
        documentId,
        err instanceof FirestoreRestError ? err.code : 'INDEX_STORAGE_FAILED',
        'Document chunks or status update could not be saved during recovery. Please try again.',
        member
      );
      throw err;
    }
  } else {
    const code = embeddingError?.code || 'EMBEDDING_FAILED';
    const message = embeddingError?.message || 'Failed to generate document embeddings.';
    try {
      await writeChunksInBatches(
        store,
        auth.idToken,
        orgId,
        documentId,
        nextGen,
        parsed.chunks,
        null,
        '',
        0
      );
      await store.commit(auth.idToken, [
        {
          type: 'update',
          path: `organizations/${orgId}/documents/${documentId}`,
          fields: {
            status: 'FAILED',
            stagingIndexGeneration: nextGen,
            chunkCount: parsed.chunks.length,
            embeddingModel: '',
            embeddingDimensions: 0,
            sourceMetadata,
            publishedAllowedUserIds: [],
            errorCode: code.slice(0, 80),
            errorMessage: message.slice(0, 400),
          },
          updateMask: [
            'status',
            'stagingIndexGeneration',
            'chunkCount',
            'embeddingModel',
            'embeddingDimensions',
            'sourceMetadata',
            'publishedAllowedUserIds',
            'errorCode',
            'errorMessage',
          ],
          serverTimestamps: ['updatedAt'],
        },
      ]);
      await recordAuditBestEffort(
        store,
        auth.idToken,
        orgId,
        auth.uid,
        'DOCUMENT_PROCESSING_FAILED',
        documentId,
        'FAILURE',
        `Recovery embedding failed (${code}); staged ${parsed.chunks.length} chunks for retry`
      );
    } catch (err) {
      await markDocumentFailedBestEffort(
        store,
        auth.idToken,
        orgId,
        auth.uid,
        documentId,
        code,
        message
      );
      throw err;
    }
  }

  const updated = await store.getDoc<KnowledgeDocument>(
    auth.idToken,
    `organizations/${orgId}/documents/${documentId}`
  );
  if (!updated) {
    throw new DocumentServiceError(503, 'READBACK_FAILED', 'Unable to read back recovered document.', true);
  }
  return updated;
}

/**
 * Safely cancels an incomplete UPLOADED or stale PROCESSING upload without physically deleting audit history.
 */
export async function cancelIncompleteUpload(
  auth: RequestAuthContext,
  member: Member,
  documentId: string,
  deps?: DocumentServiceDeps
): Promise<KnowledgeDocument> {
  const { store, now } = getDeps(deps);
  const orgId = member.orgId;

  const doc = await store.getDoc<KnowledgeDocument>(
    auth.idToken,
    `organizations/${orgId}/documents/${documentId}`
  );
  if (!doc || doc.orgId !== orgId) {
    throw new DocumentServiceError(404, 'DOCUMENT_NOT_FOUND', 'Document not found.');
  }

  if (!isOwnerOfDepartment(member, doc.ownerDepartmentId, orgId)) {
    throw new DocumentServiceError(
      403,
      'OWNER_REQUIRED',
      'Only an assigned Knowledge Owner for this department can cancel an incomplete upload.'
    );
  }

  if (doc.status !== 'UPLOADED' && doc.status !== 'PROCESSING') {
    throw new DocumentServiceError(
      409,
      'INVALID_TRANSITION',
      `Only incomplete Uploaded or stalled Processing documents can be cancelled (current status: ${doc.status}).`
    );
  }

  const nowMs = now().getTime();
  const updatedMs = Date.parse(doc.updatedAt || doc.createdAt || '');
  const elapsedMs = Number.isFinite(updatedMs) ? Math.max(0, nowMs - updatedMs) : 0;
  if (doc.status === 'PROCESSING' && elapsedMs < BLUEPRINT_LIMITS.PROCESSING_STALE_MS) {
    throw new DocumentServiceError(
      409,
      'PROCESSING_IN_PROGRESS',
      'This document is actively being processed. Wait until processing completes or stalls before cancelling.'
    );
  }

  try {
    await store.commit(auth.idToken, [
      {
        type: 'update',
        path: `organizations/${orgId}/documents/${documentId}`,
        fields: {
          status: 'ARCHIVED',
          activeIndexGeneration: 0,
          publishedAllowedUserIds: [],
          errorCode: 'UPLOAD_CANCELLED',
          errorMessage: 'Incomplete upload cancelled by Knowledge Owner before processing completed.',
        },
        updateMask: [
          'status',
          'activeIndexGeneration',
          'publishedAllowedUserIds',
          'errorCode',
          'errorMessage',
        ],
        serverTimestamps: ['updatedAt'],
      },
    ]);
    await recordAuditBestEffort(
      store,
      auth.idToken,
      orgId,
      auth.uid,
      'DOCUMENT_UPLOAD_CANCELLED',
      documentId,
      'SUCCESS',
      `Cancelled incomplete upload "${doc.title.slice(0, 80)}"`
    );
  } catch (err) {
    await logDocumentPermissionDiagnostic('CANCEL_UPLOAD_COMMIT', member, doc, err, {
      store,
      idToken: auth.idToken,
      docPath: `organizations/${orgId}/documents/${documentId}`,
      writeFieldsKeys: [
        'status',
        'activeIndexGeneration',
        'publishedAllowedUserIds',
        'errorCode',
        'errorMessage',
      ],
      updateMask: [
        'status',
        'activeIndexGeneration',
        'publishedAllowedUserIds',
        'errorCode',
        'errorMessage',
      ],
    });
    throw err;
  }
  clearCachedRecoveryFile(orgId, documentId);

  const updated = await store.getDoc<KnowledgeDocument>(
    auth.idToken,
    `organizations/${orgId}/documents/${documentId}`
  );
  if (!updated) {
    throw new DocumentServiceError(503, 'READBACK_FAILED', 'Unable to read back cancelled document.', true);
  }
  return updated;
}

/**
 * Publishes an Approved Q&A document created by a Department Knowledge Owner when resolving
 * an escalation (Phase 4). Runs through the identical UPLOADED -> PROCESSING -> chunk/embedding
 * -> PENDING_APPROVAL -> PUBLISHED pipeline with strict role & org-chunk-limit enforcement.
 */
export async function publishApprovedQaDocument(
  auth: RequestAuthContext,
  member: Member,
  input: {
    escalationId: string;
    title: string;
    question: string;
    answer: string;
    ownerDepartmentId: string;
    audience: 'ORG' | 'DEPARTMENT' | 'RESTRICTED';
    allowedUserIds?: string[];
    policyKey?: string;
  },
  deps?: DocumentServiceDeps
): Promise<KnowledgeDocument> {
  if (!isOwnerOfDepartment(member, input.ownerDepartmentId, member.orgId)) {
    throw new DocumentServiceError(
      403,
      'OWNER_REQUIRED',
      'Only an assigned Knowledge Owner for this department can publish Approved Q&A documents.'
    );
  }

  const { store } = getDeps(deps);
  const deterministicId = `doc_qa_${input.escalationId
    .replace(/^esc_/, '')
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 48)}`;
  const existing = await store.getDoc<KnowledgeDocument>(
    auth.idToken,
    `organizations/${member.orgId}/documents/${deterministicId}`
  );
  if (existing && existing.orgId === member.orgId) {
    if (existing.status === 'PUBLISHED') {
      return existing;
    }
    if (existing.status === 'PENDING_APPROVAL') {
      return approveAndPublishDocument(auth, member, existing.id, deps);
    }
    if (existing.status === 'FAILED' || existing.status === 'UPLOADED') {
      const recovered = await retryFailedDocument(auth, member, existing.id, deps);
      if (recovered.status === 'PENDING_APPROVAL') {
        return approveAndPublishDocument(auth, member, recovered.id, deps);
      }
      throw new DocumentServiceError(
        409,
        'APPROVED_QA_EMBEDDING_FAILED',
        recovered.errorMessage || 'Approved Q&A could not be embedded cleanly for publishing.'
      );
    }
  }

  const combinedText = [
    `Approved Knowledge Base Q&A: ${input.title.trim()}`,
    `Question: ${input.question.trim()}`,
    `Verified Answer: ${input.answer.trim()}`,
  ]
    .join('\n\n')
    .slice(0, BLUEPRINT_LIMITS.MAX_CHUNK_TEXT_LENGTH);

  const contentHash = crypto
    .createHash('sha256')
    .update(`approved_qa:${input.escalationId}:${combinedText}`)
    .digest('hex');

  const stagedDoc = await runIngestionPipelineForParsed(
    auth,
    member,
    {
      deterministicDocId: deterministicId,
      fileName: `approved_qa_${input.escalationId}.txt`,
      contentHash,
      metadata: {
        title: input.title.trim().slice(0, BLUEPRINT_LIMITS.DOC_TITLE_MAX),
        category: 'APPROVED_QA',
        ownerDepartmentId: input.ownerDepartmentId,
        audience: input.audience,
        allowedUserIds: input.audience === 'RESTRICTED' ? input.allowedUserIds : [],
        policyKey: (input.policyKey || '').trim().slice(0, BLUEPRINT_LIMITS.DOC_POLICY_KEY_MAX),
        version: '1.0',
      },
      parsed: {
        sourceType: 'APPROVED_QA',
        inferredTitle: input.title.trim().slice(0, BLUEPRINT_LIMITS.DOC_TITLE_MAX),
        sourceMetadata: {
          sizeBytes: Buffer.byteLength(combinedText, 'utf8'),
          mimeType: 'text/plain',
        },
        chunks: [
          {
            chunkIndex: 0,
            text: combinedText,
            locator: {
              type: 'APPROVED_QA',
              label: `Approved Q&A (${input.escalationId})`,
              section: input.title.trim().slice(0, 80),
            },
            structuredRows: [],
          },
        ],
      },
      sourceTypeFallback: 'APPROVED_QA',
      sourceMetadataFallback: {
        sizeBytes: Buffer.byteLength(combinedText, 'utf8'),
        mimeType: 'text/plain',
      },
      allowAdminConnector: false,
    },
    deps
  );

  if (stagedDoc.status !== 'PENDING_APPROVAL') {
    throw new DocumentServiceError(
      409,
      'APPROVED_QA_EMBEDDING_FAILED',
      stagedDoc.errorMessage || 'Approved Q&A could not be embedded cleanly for publishing.'
    );
  }

  return approveAndPublishDocument(auth, member, stagedDoc.id, deps);
}

