import crypto from 'node:crypto';
import {
  BLUEPRINT_LIMITS,
  type Department,
  type DepartmentInsightsRow,
  type EscalationTicket,
  type InsightsGapItem,
  type InsightsPayload,
  type KnowledgeDocument,
  type Member,
  type QaInteractionLog,
  type SavedAnswerFreshness,
  type SavedAnswerFreshnessNotice,
  type SavedAnswerRecord,
  type SavedAnswerView,
  type SavedCitationSnapshot,
} from '../../shared/types.ts';
import { canMemberReadByAudience } from '../../shared/authorization.ts';
import {
  commitFirestoreWrites,
  deleteFirestoreDoc,
  FirestoreRestError,
  getFirestoreDoc,
  queryFirestoreCollection,
} from '../firestoreRest.ts';
import type { RequestAuthContext } from '../middleware/auth.ts';
import {
  isDocumentCurrentlyApplicable,
  listPermittedDocuments,
  type DocumentStoreAdapter,
} from './documentService.ts';

export class SavedInsightsError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly retryable: boolean;

  constructor(status: number, code: string, message: string, retryable = false) {
    super(message);
    this.name = 'SavedInsightsError';
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }
}

export interface SavedInsightsStoreAdapter extends DocumentStoreAdapter {
  deleteDoc: (idToken: string, docPath: string) => Promise<void>;
}

export interface SavedInsightsDeps {
  store?: SavedInsightsStoreAdapter;
  now?: () => Date;
}

const defaultStore: SavedInsightsStoreAdapter = {
  getDoc: getFirestoreDoc,
  queryCollection: queryFirestoreCollection,
  commit: commitFirestoreWrites,
  deleteDoc: deleteFirestoreDoc,
};

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

export async function saveAnswerForMember(
  auth: RequestAuthContext,
  member: Member,
  input: {
    title?: string;
    question: string;
    answerText: string;
    citations: SavedCitationSnapshot[];
    qaLogId?: string;
  },
  deps?: SavedInsightsDeps
): Promise<SavedAnswerRecord> {
  const store = deps?.store ?? defaultStore;
  const orgId = member.orgId;
  const savedId = makeId('sav');

  const citations = (input.citations ?? []).slice(0, 10).map((c) => ({
    documentId: String(c.documentId).slice(0, 128),
    documentTitle: String(c.documentTitle).slice(0, 160),
    documentVersion: String(c.documentVersion || '1.0').slice(0, 40),
    departmentId: String(c.departmentId).slice(0, 128),
    departmentName: String(c.departmentName || '').slice(0, 100),
    sourceType: c.sourceType,
    chunkId: String(c.chunkId || '').slice(0, 128),
    locatorLabel: String(c.locatorLabel || '').slice(0, 160),
    excerpt: String(c.excerpt || '').slice(0, 420),
    contentHash: String(c.contentHash || '').slice(0, 64),
  }));

  const citedDocumentIds = Array.from(new Set(citations.map((c) => c.documentId))).slice(0, 10);
  const title = (input.title?.trim() || input.question.trim().slice(0, 110)).slice(
    0,
    BLUEPRINT_LIMITS.DOC_TITLE_MAX
  );

  await store.commit(auth.idToken, [
    {
      type: 'create',
      path: `organizations/${orgId}/savedAnswers/${savedId}`,
      fields: {
        id: savedId,
        orgId,
        uid: member.uid,
        title: title.length >= 2 ? title : 'Saved Answer',
        question: input.question.trim().slice(0, BLUEPRINT_LIMITS.QUESTION_MAX),
        answerText: input.answerText.trim().slice(0, BLUEPRINT_LIMITS.SAVED_ANSWER_MAX),
        citations,
        citedDocumentIds,
        qaLogId: (input.qaLogId || '').trim().slice(0, 128),
      },
      serverTimestamps: ['createdAt', 'updatedAt'],
    },
  ]);

  const created = await store.getDoc<SavedAnswerRecord>(
    auth.idToken,
    `organizations/${orgId}/savedAnswers/${savedId}`
  );
  if (!created) {
    throw new SavedInsightsError(503, 'READBACK_FAILED', 'Saved answer could not be read back.', true);
  }
  return created;
}

const FRESHNESS_SEVERITY: Record<SavedAnswerFreshness, number> = {
  CURRENT: 0,
  SUPERSEDED: 1,
  EXPIRED: 2,
  ACCESS_REVOKED: 3,
};

async function evaluateCitationFreshness(
  store: SavedInsightsStoreAdapter,
  auth: RequestAuthContext,
  member: Member,
  citation: SavedCitationSnapshot,
  docCache: Map<string, KnowledgeDocument | null>,
  publishedBySupersedesId: Map<string, KnowledgeDocument[]>,
  current: Date
): Promise<SavedAnswerFreshnessNotice | null> {
  const loadDoc = async (docId: string): Promise<KnowledgeDocument | null> => {
    if (docCache.has(docId)) return docCache.get(docId) ?? null;
    try {
      const doc = await store.getDoc<KnowledgeDocument>(
        auth.idToken,
        `organizations/${member.orgId}/documents/${docId}`
      );
      docCache.set(docId, doc);
      return doc;
    } catch (err) {
      // A 403 on an archived/restricted document means the caller no longer has read permission.
      if (err instanceof FirestoreRestError && err.status === 403) {
        docCache.set(docId, null);
        return null;
      }
      throw err;
    }
  };

  const liveDoc = await loadDoc(citation.documentId);
  if (!liveDoc || !canMemberReadByAudience(member, liveDoc)) {
    const candidates = publishedBySupersedesId.get(citation.documentId) ?? [];
    const dueReplacement = candidates.find(
      (d) =>
        d.id !== citation.documentId &&
        d.supersedesId === citation.documentId &&
        isDocumentCurrentlyApplicable(d, current) &&
        canMemberReadByAudience(member, d)
    );
    if (dueReplacement) {
      return {
        documentId: citation.documentId,
        documentTitle: citation.documentTitle,
        previousVersion: citation.documentVersion,
        issue: 'SUPERSEDED',
        replacementDocId: dueReplacement.id,
        replacementTitle: dueReplacement.title,
        replacementVersion: dueReplacement.version,
        detail: `Superseded by ${dueReplacement.title} (v${dueReplacement.version}). Re-ask to verify against the updated version.`,
      };
    }

    return {
      documentId: citation.documentId,
      documentTitle: 'Restricted Source',
      previousVersion: citation.documentVersion,
      issue: 'ACCESS_REVOKED',
      detail: 'You no longer have permission to view an underlying source document.',
    };
  }

  if (liveDoc.status === 'PUBLISHED') {
    const candidates = publishedBySupersedesId.get(liveDoc.id) ?? [];
    const dueReplacement = candidates.find(
      (d) =>
        d.id !== liveDoc.id &&
        d.supersedesId === liveDoc.id &&
        isDocumentCurrentlyApplicable(d, current) &&
        canMemberReadByAudience(member, d)
    );
    if (dueReplacement) {
      return {
        documentId: citation.documentId,
        documentTitle: liveDoc.title || citation.documentTitle,
        previousVersion: citation.documentVersion,
        issue: 'SUPERSEDED',
        replacementDocId: dueReplacement.id,
        replacementTitle: dueReplacement.title,
        replacementVersion: dueReplacement.version,
        detail: `Superseded by scheduled version ${dueReplacement.title} (v${dueReplacement.version}, effective ${dueReplacement.effectiveFrom}). Re-ask to verify against the updated version.`,
      };
    }
  }

  if (liveDoc.status === 'SUPERSEDED') {
    let replacementDocId: string | undefined;
    let replacementTitle: string | undefined;
    let replacementVersion: string | undefined;

    if (liveDoc.supersededById) {
      const repDoc = await loadDoc(liveDoc.supersededById);
      if (repDoc && isDocumentCurrentlyApplicable(repDoc, current) && canMemberReadByAudience(member, repDoc)) {
        replacementDocId = repDoc.id;
        replacementTitle = repDoc.title;
        replacementVersion = repDoc.version;
      }
    }

    return {
      documentId: citation.documentId,
      documentTitle: liveDoc.title || citation.documentTitle,
      previousVersion: citation.documentVersion,
      issue: 'SUPERSEDED',
      replacementDocId,
      replacementTitle,
      replacementVersion,
      detail: replacementTitle
        ? `Superseded by ${replacementTitle} (v${replacementVersion}). Re-ask to verify against the updated version.`
        : 'This source document has been superseded by a newer version.',
    };
  }

  if (liveDoc.status === 'ARCHIVED' || liveDoc.status === 'REJECTED' || !isDocumentCurrentlyApplicable(liveDoc, current)) {
    return {
      documentId: citation.documentId,
      documentTitle: liveDoc.title || citation.documentTitle,
      previousVersion: citation.documentVersion,
      issue: 'EXPIRED',
      detail:
        liveDoc.status === 'ARCHIVED'
          ? 'Source document has been archived by its Knowledge Owner.'
          : liveDoc.effectiveTo
            ? `Source document expired on ${liveDoc.effectiveTo}.`
            : 'Source document is no longer active for employee Q&A.',
    };
  }

  if (
    citation.documentVersion &&
    liveDoc.version !== citation.documentVersion
  ) {
    return {
      documentId: citation.documentId,
      documentTitle: liveDoc.title,
      previousVersion: citation.documentVersion,
      issue: 'SUPERSEDED',
      replacementDocId: liveDoc.id,
      replacementTitle: liveDoc.title,
      replacementVersion: liveDoc.version,
      detail: `Document metadata was updated from v${citation.documentVersion} to v${liveDoc.version}.`,
    };
  }

  return null;
}

export async function listSavedAnswersWithFreshness(
  auth: RequestAuthContext,
  member: Member,
  deps?: SavedInsightsDeps
): Promise<SavedAnswerView[]> {
  const store = deps?.store ?? defaultStore;
  const now = deps?.now ?? (() => new Date());
  const current = now();

  const rows = await store.queryCollection<SavedAnswerRecord>(
    auth.idToken,
    `organizations/${member.orgId}`,
    'savedAnswers',
    [
      { field: 'orgId', op: 'EQUAL', value: member.orgId },
      { field: 'uid', op: 'EQUAL', value: member.uid },
    ],
    100
  );

  const sorted = rows.sort((a, b) =>
    (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || '')
  );

  const docCache = new Map<string, KnowledgeDocument | null>();
  const publishedBySupersedesId = new Map<string, KnowledgeDocument[]>();
  if (sorted.length > 0) {
    const permittedPublished = await listPermittedDocuments(
      auth,
      member,
      { status: 'PUBLISHED' },
      { store, now }
    );
    for (const d of permittedPublished) {
      docCache.set(d.id, d);
      if (d.supersedesId) {
        const arr = publishedBySupersedesId.get(d.supersedesId) ?? [];
        arr.push(d);
        publishedBySupersedesId.set(d.supersedesId, arr);
      }
    }
  }

  const views: SavedAnswerView[] = [];

  for (const record of sorted) {
    const notices: SavedAnswerFreshnessNotice[] = [];
    for (const citation of record.citations ?? []) {
      const notice = await evaluateCitationFreshness(
        store,
        auth,
        member,
        citation,
        docCache,
        publishedBySupersedesId,
        current
      );
      if (notice) notices.push(notice);
    }

    let worst: SavedAnswerFreshness = 'CURRENT';
    for (const n of notices) {
      if (FRESHNESS_SEVERITY[n.issue] > FRESHNESS_SEVERITY[worst]) {
        worst = n.issue;
      }
    }

    if (worst === 'ACCESS_REVOKED') {
      views.push({
        ...record,
        answerText:
          '[Content hidden: access to one or more underlying knowledge sources is no longer authorised for your account.]',
        citations: [],
        freshness: worst,
        notices,
      });
    } else {
      views.push({
        ...record,
        freshness: worst,
        notices,
      });
    }
  }

  return views;
}

export async function deleteSavedAnswer(
  auth: RequestAuthContext,
  member: Member,
  savedId: string,
  deps?: SavedInsightsDeps
): Promise<void> {
  const store = deps?.store ?? defaultStore;
  const path = `organizations/${member.orgId}/savedAnswers/${savedId}`;
  const existing = await store.getDoc<SavedAnswerRecord>(auth.idToken, path);
  if (!existing || existing.orgId !== member.orgId) {
    throw new SavedInsightsError(404, 'SAVED_ANSWER_NOT_FOUND', 'Saved answer was not found.');
  }
  if (existing.uid !== member.uid) {
    throw new SavedInsightsError(
      403,
      'FORBIDDEN',
      'You can only remove answers you saved yourself.'
    );
  }
  await store.deleteDoc(auth.idToken, path);
}

export async function getScopedInsights(
  auth: RequestAuthContext,
  member: Member,
  deps?: SavedInsightsDeps
): Promise<InsightsPayload> {
  if (member.role !== 'ADMIN' && member.role !== 'OWNER') {
    throw new SavedInsightsError(
      403,
      'INSUFFICIENT_ROLE',
      'Only Knowledge Owners and Administrators can view scoped knowledge insights.'
    );
  }

  const store = deps?.store ?? defaultStore;
  const orgId = member.orgId;
  const parentPath = `organizations/${orgId}`;
  const isAdmin = member.role === 'ADMIN';
  const ownedSet = new Set(member.ownerDepartmentIds ?? []);

  const departments = await store.queryCollection<Department>(auth.idToken, parentPath, 'departments', [
    { field: 'orgId', op: 'EQUAL', value: orgId },
  ]);
  const activeDepts = departments.filter((d) => d.active);
  const deptNameMap = new Map(departments.map((d) => [d.id, d.name]));

  const scopedDepartments = isAdmin
    ? activeDepts
    : activeDepts.filter((d) => ownedSet.has(d.id));
  const scopedDeptIds = scopedDepartments.map((d) => d.id);

  // 1. Permitted documents within role scope
  const allPermittedDocs = await listPermittedDocuments(auth, member, undefined, { store });
  const scopedDocs = isAdmin
    ? allPermittedDocs
    : allPermittedDocs.filter((d) => ownedSet.has(d.ownerDepartmentId));

  // 2. Scoped escalations (QAP-aligned queries matching firestore.rules)
  let scopedEscalations: EscalationTicket[] = [];
  if (isAdmin) {
    scopedEscalations = await store.queryCollection<EscalationTicket>(
      auth.idToken,
      parentPath,
      'escalations',
      [{ field: 'orgId', op: 'EQUAL', value: orgId }],
      200
    );
  } else {
    const groups = await Promise.all(
      scopedDeptIds.map((deptId) =>
        store.queryCollection<EscalationTicket>(
          auth.idToken,
          parentPath,
          'escalations',
          [
            { field: 'orgId', op: 'EQUAL', value: orgId },
            { field: 'targetDepartmentId', op: 'EQUAL', value: deptId },
          ],
          100
        )
      )
    );
    const seen = new Map<string, EscalationTicket>();
    for (const g of groups) {
      for (const e of g) seen.set(e.id, e);
    }
    scopedEscalations = Array.from(seen.values());
  }

  // 3. Scoped qaLogs (no confidential chunk text ever stored in qaLogs)
  let scopedQaLogs: QaInteractionLog[] = [];
  if (isAdmin) {
    scopedQaLogs = await store.queryCollection<QaInteractionLog>(
      auth.idToken,
      parentPath,
      'qaLogs',
      [{ field: 'orgId', op: 'EQUAL', value: orgId }],
      200
    );
  } else {
    const groups = await Promise.all(
      scopedDeptIds.map((deptId) =>
        store.queryCollection<QaInteractionLog>(
          auth.idToken,
          parentPath,
          'qaLogs',
          [
            { field: 'orgId', op: 'EQUAL', value: orgId },
            { field: 'departmentId', op: 'EQUAL', value: deptId },
          ],
          100
        )
      )
    );
    const seen = new Map<string, QaInteractionLog>();
    for (const g of groups) {
      for (const q of g) seen.set(q.id, q);
    }
    scopedQaLogs = Array.from(seen.values());
  }

  const publishedDocsList = scopedDocs.filter((d) => d.status === 'PUBLISHED');
  const pendingDocsList = scopedDocs.filter((d) => d.status === 'PENDING_APPROVAL');
  const failedOrIncompleteList = scopedDocs.filter(
    (d) => d.status === 'FAILED' || d.status === 'UPLOADED' || d.status === 'PROCESSING'
  );
  const totalActiveChunks = publishedDocsList.reduce(
    (acc, d) => acc + (d.chunkCount || 0),
    0
  );
  const publishedApprovedQaDocs = publishedDocsList.filter(
    (d) => d.category === 'APPROVED_QA' || d.sourceType === 'APPROVED_QA'
  ).length;

  const openEscList = scopedEscalations.filter(
    (e) => e.status === 'OPEN' || e.status === 'IN_REVIEW' || e.status === 'NEEDS_CLARIFICATION'
  );
  const needsClarificationEscalations = scopedEscalations.filter(
    (e) => e.status === 'NEEDS_CLARIFICATION'
  ).length;
  const unassignedEscalations = openEscList.filter((e) => !e.assignedOwnerUid).length;
  const resolvedTickets = scopedEscalations.filter((e) => e.status === 'RESOLVED');
  const resolvedEscalations = resolvedTickets.length;
  const resolutionDurationsHours = resolvedTickets
    .map((e) => {
      const startMs = Date.parse(e.createdAt || '');
      const endMs = Date.parse(e.resolvedAt || e.updatedAt || '');
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return null;
      return (endMs - startMs) / 3_600_000;
    })
    .filter((v): v is number => v !== null);
  const resolvedAvgHours =
    resolutionDurationsHours.length > 0
      ? Number(
          (
            resolutionDurationsHours.reduce((a, b) => a + b, 0) / resolutionDurationsHours.length
          ).toFixed(1)
        )
      : null;

  const answeredQuestions = scopedQaLogs.filter((q) => q.answerStatus === 'ANSWERED').length;
  const gapLogs = scopedQaLogs.filter(
    (q) => q.answerStatus === 'INSUFFICIENT_EVIDENCE' || q.answerStatus === 'ESCALATED'
  );

  const departmentBreakdown: DepartmentInsightsRow[] = scopedDepartments.map((dept) => {
    const deptDocs = scopedDocs.filter((d) => d.ownerDepartmentId === dept.id);
    const deptEsc = scopedEscalations.filter((e) => e.targetDepartmentId === dept.id);
    const deptGaps = gapLogs.filter((q) => q.departmentId === dept.id);
    return {
      departmentId: dept.id,
      departmentName: dept.name,
      publishedDocs: deptDocs.filter((d) => d.status === 'PUBLISHED').length,
      pendingApprovals: deptDocs.filter((d) => d.status === 'PENDING_APPROVAL').length,
      failedDocs: deptDocs.filter((d) => d.status === 'FAILED').length,
      openEscalations: deptEsc.filter(
        (e) => e.status === 'OPEN' || e.status === 'IN_REVIEW' || e.status === 'NEEDS_CLARIFICATION'
      ).length,
      resolvedEscalations: deptEsc.filter((e) => e.status === 'RESOLVED').length,
      questionGaps: deptGaps.length,
    };
  });

  const recentGaps: InsightsGapItem[] = gapLogs
    .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
    .slice(0, 12)
    .map((q) => ({
      id: q.id,
      questionSummary: q.questionSummary,
      departmentId: q.departmentId,
      departmentName: deptNameMap.get(q.departmentId) || q.departmentId,
      answerStatus: q.answerStatus,
      escalationId: q.escalationId || '',
      createdAt: q.createdAt || '',
    }));

  const repeatedMap = new Map<
    string,
    { questionSummary: string; count: number; departmentId: string; departmentName: string; lastAskedAt: string }
  >();
  for (const gap of gapLogs) {
    const norm = gap.questionSummary.trim().toLowerCase().replace(/\s+/g, ' ');
    if (!norm) continue;
    const key = `${gap.departmentId}::${norm}`;
    const existing = repeatedMap.get(key);
    const ts = gap.createdAt || '';
    if (!existing) {
      repeatedMap.set(key, {
        questionSummary: gap.questionSummary,
        count: 1,
        departmentId: gap.departmentId,
        departmentName: deptNameMap.get(gap.departmentId) || gap.departmentId,
        lastAskedAt: ts,
      });
    } else {
      existing.count += 1;
      if (ts > existing.lastAskedAt) existing.lastAskedAt = ts;
    }
  }
  const repeatedGaps = Array.from(repeatedMap.values())
    .sort((a, b) => b.count - a.count || b.lastAskedAt.localeCompare(a.lastAskedAt))
    .slice(0, 8);

  return {
    scope: isAdmin ? 'ORG' : 'DEPARTMENT',
    scopedDepartmentIds: scopedDeptIds,
    summary: {
      publishedDocs: publishedDocsList.length,
      pendingApprovals: pendingDocsList.length,
      failedOrIncompleteDocs: failedOrIncompleteList.length,
      totalActiveChunks,
      openEscalations: openEscList.length,
      needsClarificationEscalations,
      unassignedEscalations,
      resolvedEscalations,
      resolvedAvgHours,
      publishedApprovedQaDocs,
      totalQuestionsAsked: scopedQaLogs.length,
      answeredQuestions,
      insufficientEvidenceQuestions: gapLogs.length,
    },
    departmentBreakdown,
    recentGaps,
    repeatedGaps,
  };
}
