import crypto from 'node:crypto';
import {
  BLUEPRINT_LIMITS,
  type Department,
  type EscalationQueuePayload,
  type EscalationTicket,
  type KnowledgeDocument,
  type Member,
} from '../../shared/types.ts';
import {
  canManageEscalationDepartment,
  canRouteEscalation,
  isOwnerOfDepartment,
} from '../../shared/authorization.ts';
import {
  commitFirestoreWrites,
  getFirestoreDoc,
  queryFirestoreCollection,
  type CommitWrite,
} from '../firestoreRest.ts';
import type { RequestAuthContext } from '../middleware/auth.ts';
import {
  publishApprovedQaDocument,
  type DocumentServiceDeps,
  type DocumentStoreAdapter,
} from './documentService.ts';
import type { EmbedTextsFn } from './embeddingService.ts';

export class EscalationServiceError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly retryable: boolean;

  constructor(status: number, code: string, message: string, retryable = false) {
    super(message);
    this.name = 'EscalationServiceError';
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }
}

export interface EscalationServiceDeps {
  store?: DocumentStoreAdapter;
  embedTexts?: EmbedTextsFn;
  now?: () => Date;
}

const defaultStore: DocumentStoreAdapter = {
  getDoc: getFirestoreDoc,
  queryCollection: queryFirestoreCollection,
  commit: commitFirestoreWrites,
};

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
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
    const id = makeId('aud');
    const write: CommitWrite = {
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
    await store.commit(idToken, [write]);
  } catch (err) {
    console.warn(
      `[Z-Brain Escalations] Audit log skipped (${action}):`,
      err instanceof Error ? err.message : String(err)
    );
  }
}

async function loadEscalationOrThrow(
  store: DocumentStoreAdapter,
  auth: RequestAuthContext,
  orgId: string,
  escalationId: string
): Promise<EscalationTicket> {
  const esc = await store.getDoc<EscalationTicket>(
    auth.idToken,
    `organizations/${orgId}/escalations/${escalationId}`
  );
  if (!esc || esc.orgId !== orgId) {
    throw new EscalationServiceError(
      404,
      'ESCALATION_NOT_FOUND',
      'Escalation ticket was not found in your organisation.'
    );
  }
  return esc;
}

export async function listMyEscalations(
  auth: RequestAuthContext,
  member: Member,
  deps?: EscalationServiceDeps
): Promise<EscalationTicket[]> {
  const store = deps?.store ?? defaultStore;
  const rows = await store.queryCollection<EscalationTicket>(
    auth.idToken,
    `organizations/${member.orgId}`,
    'escalations',
    [
      { field: 'orgId', op: 'EQUAL', value: member.orgId },
      { field: 'requesterUid', op: 'EQUAL', value: member.uid },
    ],
    100
  );
  return rows.sort((a, b) => (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || ''));
}

export async function listEscalationQueue(
  auth: RequestAuthContext,
  member: Member,
  deps?: EscalationServiceDeps
): Promise<EscalationQueuePayload> {
  const store = deps?.store ?? defaultStore;
  const parentPath = `organizations/${member.orgId}`;

  if (member.role === 'ADMIN') {
    const [escalations, members] = await Promise.all([
      store.queryCollection<EscalationTicket>(
        auth.idToken,
        parentPath,
        'escalations',
        [{ field: 'orgId', op: 'EQUAL', value: member.orgId }],
        200
      ),
      store.queryCollection<Member>(
        auth.idToken,
        parentPath,
        'members',
        [{ field: 'orgId', op: 'EQUAL', value: member.orgId }],
        200
      ),
    ]);

    const ownerCandidates = members
      .filter((m) => m.active && m.role === 'OWNER')
      .map((m) => ({
        uid: m.uid,
        displayName: m.displayName,
        departmentId: m.departmentId,
        ownerDepartmentIds: m.ownerDepartmentIds ?? [],
      }))
      .sort((a, b) => a.displayName.localeCompare(b.displayName));

    return {
      escalations: escalations.sort((a, b) =>
        (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || '')
      ),
      ownerCandidates,
    };
  }

  if (member.role === 'OWNER') {
    const deptIds = Array.from(new Set(member.ownerDepartmentIds ?? []));
    const groups = await Promise.all(
      deptIds.map((deptId) =>
        store.queryCollection<EscalationTicket>(
          auth.idToken,
          parentPath,
          'escalations',
          [
            { field: 'orgId', op: 'EQUAL', value: member.orgId },
            { field: 'targetDepartmentId', op: 'EQUAL', value: deptId },
          ],
          100
        )
      )
    );
    const byId = new Map<string, EscalationTicket>();
    for (const group of groups) {
      for (const esc of group) {
        if (canManageEscalationDepartment(member, esc)) {
          byId.set(esc.id, esc);
        }
      }
    }
    return {
      escalations: Array.from(byId.values()).sort((a, b) =>
        (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || '')
      ),
      ownerCandidates: [],
    };
  }

  throw new EscalationServiceError(
    403,
    'INSUFFICIENT_ROLE',
    'Only Knowledge Owners or Administrators can view the organisation escalation queue.'
  );
}

export async function createEscalation(
  auth: RequestAuthContext,
  member: Member,
  input: {
    targetDepartmentId: string;
    question: string;
    contextNotes?: string;
    qaLogId?: string;
  },
  deps?: EscalationServiceDeps
): Promise<EscalationTicket> {
  const store = deps?.store ?? defaultStore;
  const orgId = member.orgId;

  const dept = await store.getDoc<Department>(
    auth.idToken,
    `organizations/${orgId}/departments/${input.targetDepartmentId}`
  );
  if (!dept || dept.orgId !== orgId || !dept.active) {
    throw new EscalationServiceError(
      400,
      'INVALID_DEPARTMENT',
      'Selected target department does not exist or is inactive.'
    );
  }

  const normalizedQuestion = input.question.trim().toLowerCase().replace(/\s+/g, ' ');
  const existingMine = await store.queryCollection<EscalationTicket>(
    auth.idToken,
    `organizations/${orgId}`,
    'escalations',
    [
      { field: 'orgId', op: 'EQUAL', value: orgId },
      { field: 'requesterUid', op: 'EQUAL', value: member.uid },
    ],
    100
  );
  const activeDuplicate = existingMine.find(
    (e) =>
      e.targetDepartmentId === input.targetDepartmentId &&
      ['OPEN', 'IN_REVIEW', 'NEEDS_CLARIFICATION'].includes(e.status) &&
      e.question.trim().toLowerCase().replace(/\s+/g, ' ') === normalizedQuestion
  );
  if (activeDuplicate) {
    throw new EscalationServiceError(
      409,
      'DUPLICATE_ESCALATION',
      `You already have an active ${activeDuplicate.status.toLowerCase().replace('_', ' ')} request (${activeDuplicate.id}) for this question in ${dept.name}. Track it under My Requests.`
    );
  }

  const escId = makeId('esc');
  await store.commit(auth.idToken, [
    {
      type: 'create',
      path: `organizations/${orgId}/escalations/${escId}`,
      fields: {
        id: escId,
        orgId,
        requesterUid: member.uid,
        requesterName: (member.displayName || auth.displayName).slice(0, 120),
        requesterDepartmentId: member.departmentId,
        targetDepartmentId: input.targetDepartmentId,
        assignedOwnerUid: '',
        status: 'OPEN',
        question: input.question.trim().slice(0, BLUEPRINT_LIMITS.QUESTION_MAX),
        contextNotes: (input.contextNotes || '').trim().slice(0, 1000),
        clarificationPrompt: '',
        clarificationReply: '',
        resolutionAnswer: '',
        rejectionReason: '',
        citedDocumentIds: [],
        publishedDocId: '',
        qaLogId: (input.qaLogId || '').trim().slice(0, 128),
      },
      serverTimestamps: ['createdAt', 'updatedAt'],
    },
  ]);

  await recordAuditBestEffort(
    store,
    auth.idToken,
    orgId,
    member.uid,
    'ESCALATION_CREATED',
    escId,
    'SUCCESS',
    `Escalated question to department ${dept.name}`
  );

  return loadEscalationOrThrow(store, auth, orgId, escId);
}

export async function routeEscalation(
  auth: RequestAuthContext,
  member: Member,
  escalationId: string,
  input: { targetDepartmentId: string; assignedOwnerUid?: string },
  deps?: EscalationServiceDeps
): Promise<EscalationTicket> {
  const store = deps?.store ?? defaultStore;
  const orgId = member.orgId;
  const esc = await loadEscalationOrThrow(store, auth, orgId, escalationId);

  if (!canRouteEscalation(member, esc)) {
    throw new EscalationServiceError(
      403,
      'ADMIN_ROUTING_REQUIRED',
      'Only an active Administrator can route open escalations.'
    );
  }

  const dept = await store.getDoc<Department>(
    auth.idToken,
    `organizations/${orgId}/departments/${input.targetDepartmentId}`
  );
  if (!dept || dept.orgId !== orgId || !dept.active) {
    throw new EscalationServiceError(
      400,
      'INVALID_DEPARTMENT',
      'Target routing department does not exist or is inactive.'
    );
  }

  const assignedOwnerUid = (input.assignedOwnerUid || '').trim();
  if (assignedOwnerUid) {
    const ownerMember = await store.getDoc<Member>(
      auth.idToken,
      `organizations/${orgId}/members/${assignedOwnerUid}`
    );
    if (!isOwnerOfDepartment(ownerMember, input.targetDepartmentId, orgId)) {
      throw new EscalationServiceError(
        400,
        'INVALID_ASSIGNED_OWNER',
        'Selected assignee must be an active Knowledge Owner covering the target department.'
      );
    }
  }

  await store.commit(auth.idToken, [
    {
      type: 'update',
      path: `organizations/${orgId}/escalations/${escalationId}`,
      fields: {
        targetDepartmentId: input.targetDepartmentId,
        assignedOwnerUid,
      },
      updateMask: ['targetDepartmentId', 'assignedOwnerUid'],
      serverTimestamps: ['updatedAt'],
    },
  ]);

  await recordAuditBestEffort(
    store,
    auth.idToken,
    orgId,
    member.uid,
    'ESCALATION_ROUTED',
    escalationId,
    'SUCCESS',
    `Routed escalation to ${dept.name}${assignedOwnerUid ? ` (owner ${assignedOwnerUid})` : ''}`
  );

  return loadEscalationOrThrow(store, auth, orgId, escalationId);
}

export async function claimEscalation(
  auth: RequestAuthContext,
  member: Member,
  escalationId: string,
  deps?: EscalationServiceDeps
): Promise<EscalationTicket> {
  const store = deps?.store ?? defaultStore;
  const orgId = member.orgId;
  const esc = await loadEscalationOrThrow(store, auth, orgId, escalationId);

  if (!canManageEscalationDepartment(member, esc)) {
    throw new EscalationServiceError(
      403,
      'DEPARTMENT_AUTHORITY_DENIED',
      'Only an assigned Knowledge Owner for this department can claim this escalation.'
    );
  }
  if (esc.status !== 'OPEN' && esc.status !== 'IN_REVIEW' && esc.status !== 'NEEDS_CLARIFICATION') {
    throw new EscalationServiceError(
      409,
      'INVALID_TRANSITION',
      `Only active escalations can be claimed (current status: ${esc.status}).`
    );
  }

  await store.commit(auth.idToken, [
    {
      type: 'update',
      path: `organizations/${orgId}/escalations/${escalationId}`,
      fields: {
        status: 'IN_REVIEW',
        assignedOwnerUid: member.uid,
      },
      updateMask: ['status', 'assignedOwnerUid'],
      serverTimestamps: ['updatedAt'],
    },
  ]);

  return loadEscalationOrThrow(store, auth, orgId, escalationId);
}

export async function requestEscalationClarification(
  auth: RequestAuthContext,
  member: Member,
  escalationId: string,
  clarificationPrompt: string,
  deps?: EscalationServiceDeps
): Promise<EscalationTicket> {
  const store = deps?.store ?? defaultStore;
  const orgId = member.orgId;
  const esc = await loadEscalationOrThrow(store, auth, orgId, escalationId);

  if (!canManageEscalationDepartment(member, esc)) {
    throw new EscalationServiceError(
      403,
      'DEPARTMENT_AUTHORITY_DENIED',
      'Only an assigned Knowledge Owner for this department can request clarification.'
    );
  }
  if (!['OPEN', 'IN_REVIEW', 'NEEDS_CLARIFICATION'].includes(esc.status)) {
    throw new EscalationServiceError(
      409,
      'INVALID_TRANSITION',
      `Cannot request clarification on a ${esc.status} escalation.`
    );
  }

  await store.commit(auth.idToken, [
    {
      type: 'update',
      path: `organizations/${orgId}/escalations/${escalationId}`,
      fields: {
        status: 'NEEDS_CLARIFICATION',
        assignedOwnerUid: member.uid,
        clarificationPrompt: clarificationPrompt.trim().slice(0, 800),
      },
      updateMask: ['status', 'assignedOwnerUid', 'clarificationPrompt'],
      serverTimestamps: ['updatedAt'],
    },
  ]);

  return loadEscalationOrThrow(store, auth, orgId, escalationId);
}

export async function replyToEscalationClarification(
  auth: RequestAuthContext,
  member: Member,
  escalationId: string,
  reply: string,
  deps?: EscalationServiceDeps
): Promise<EscalationTicket> {
  const store = deps?.store ?? defaultStore;
  const orgId = member.orgId;
  const esc = await loadEscalationOrThrow(store, auth, orgId, escalationId);

  if (esc.requesterUid !== member.uid) {
    throw new EscalationServiceError(
      403,
      'REQUESTER_REQUIRED',
      'Only the original requester can reply to this clarification request.'
    );
  }
  if (esc.status !== 'NEEDS_CLARIFICATION') {
    throw new EscalationServiceError(
      409,
      'INVALID_TRANSITION',
      'This escalation is not currently waiting for your clarification.'
    );
  }

  await store.commit(auth.idToken, [
    {
      type: 'update',
      path: `organizations/${orgId}/escalations/${escalationId}`,
      fields: {
        status: 'IN_REVIEW',
        clarificationReply: reply.trim().slice(0, 1200),
      },
      updateMask: ['status', 'clarificationReply'],
      serverTimestamps: ['updatedAt'],
    },
  ]);

  return loadEscalationOrThrow(store, auth, orgId, escalationId);
}

export async function resolveEscalation(
  auth: RequestAuthContext,
  member: Member,
  escalationId: string,
  input: {
    resolutionAnswer: string;
    publishAsApprovedQa?: boolean;
    qaTitle?: string;
    qaQuestion?: string;
    qaAudience?: 'ORG' | 'DEPARTMENT' | 'RESTRICTED';
    qaAllowedUserIds?: string[];
    policyKey?: string;
    citedDocumentIds?: string[];
  },
  deps?: EscalationServiceDeps
): Promise<{ escalation: EscalationTicket; publishedDocument: KnowledgeDocument | null }> {
  const store = deps?.store ?? defaultStore;
  const orgId = member.orgId;
  const esc = await loadEscalationOrThrow(store, auth, orgId, escalationId);

  if (!canManageEscalationDepartment(member, esc)) {
    throw new EscalationServiceError(
      403,
      'DEPARTMENT_AUTHORITY_DENIED',
      'Only an assigned Knowledge Owner for the target department can resolve this escalation.'
    );
  }
  if (!['OPEN', 'IN_REVIEW', 'NEEDS_CLARIFICATION'].includes(esc.status)) {
    throw new EscalationServiceError(
      409,
      'INVALID_TRANSITION',
      `Only active escalations can be resolved (current status: ${esc.status}).`
    );
  }

  const cleanAnswer = input.resolutionAnswer.trim().slice(0, BLUEPRINT_LIMITS.RESOLUTION_MAX);
  let publishedDocument: KnowledgeDocument | null = null;
  let citedDocumentIds = Array.from(new Set(input.citedDocumentIds ?? [])).slice(0, 10);

  if (input.publishAsApprovedQa) {
    const docDeps: DocumentServiceDeps = {
      store,
      embedTexts: deps?.embedTexts,
      now: deps?.now,
    };
    const sanitizedQuestion = (input.qaQuestion?.trim() || esc.question).slice(
      0,
      BLUEPRINT_LIMITS.QUESTION_MAX
    );
    const defaultTitle =
      input.qaTitle?.trim() ||
      `Approved Q&A: ${sanitizedQuestion.slice(0, 110)}`;
    const audience = input.qaAudience ?? 'ORG';
    const allowedUserIds =
      audience === 'RESTRICTED'
        ? Array.from(new Set([...(input.qaAllowedUserIds ?? []), esc.requesterUid, member.uid]))
        : [];
    publishedDocument = await publishApprovedQaDocument(
      auth,
      member,
      {
        escalationId: esc.id,
        title: defaultTitle,
        question: sanitizedQuestion,
        answer: cleanAnswer,
        ownerDepartmentId: esc.targetDepartmentId,
        audience,
        allowedUserIds,
        policyKey: input.policyKey,
      },
      docDeps
    );
    citedDocumentIds = Array.from(new Set([publishedDocument.id, ...citedDocumentIds])).slice(0, 10);
  }

  await store.commit(auth.idToken, [
    {
      type: 'update',
      path: `organizations/${orgId}/escalations/${escalationId}`,
      fields: {
        status: 'RESOLVED',
        assignedOwnerUid: member.uid,
        resolutionAnswer: cleanAnswer,
        citedDocumentIds,
        publishedDocId: publishedDocument ? publishedDocument.id : '',
      },
      updateMask: [
        'status',
        'assignedOwnerUid',
        'resolutionAnswer',
        'citedDocumentIds',
        'publishedDocId',
      ],
      serverTimestamps: ['resolvedAt', 'updatedAt'],
    },
  ]);

  await recordAuditBestEffort(
    store,
    auth.idToken,
    orgId,
    member.uid,
    publishedDocument ? 'ESCALATION_RESOLVED_AND_PUBLISHED_QA' : 'ESCALATION_RESOLVED',
    escalationId,
    'SUCCESS',
    publishedDocument
      ? `Resolved escalation and published Approved Q&A (${publishedDocument.id})`
      : 'Resolved escalation with Knowledge Owner answer'
  );

  const escalation = await loadEscalationOrThrow(store, auth, orgId, escalationId);
  return { escalation, publishedDocument };
}

export async function rejectEscalation(
  auth: RequestAuthContext,
  member: Member,
  escalationId: string,
  rejectionReason: string,
  deps?: EscalationServiceDeps
): Promise<EscalationTicket> {
  const store = deps?.store ?? defaultStore;
  const orgId = member.orgId;
  const esc = await loadEscalationOrThrow(store, auth, orgId, escalationId);

  if (!canManageEscalationDepartment(member, esc)) {
    throw new EscalationServiceError(
      403,
      'DEPARTMENT_AUTHORITY_DENIED',
      'Only an assigned Knowledge Owner for the target department can reject this escalation.'
    );
  }
  if (!['OPEN', 'IN_REVIEW', 'NEEDS_CLARIFICATION'].includes(esc.status)) {
    throw new EscalationServiceError(
      409,
      'INVALID_TRANSITION',
      `Only active escalations can be rejected (current status: ${esc.status}).`
    );
  }

  await store.commit(auth.idToken, [
    {
      type: 'update',
      path: `organizations/${orgId}/escalations/${escalationId}`,
      fields: {
        status: 'REJECTED',
        assignedOwnerUid: member.uid,
        rejectionReason: rejectionReason.trim().slice(0, 400),
      },
      updateMask: ['status', 'assignedOwnerUid', 'rejectionReason'],
      serverTimestamps: ['updatedAt'],
    },
  ]);

  await recordAuditBestEffort(
    store,
    auth.idToken,
    orgId,
    member.uid,
    'ESCALATION_REJECTED',
    escalationId,
    'SUCCESS',
    'Rejected escalation request with explanation'
  );

  return loadEscalationOrThrow(store, auth, orgId, escalationId);
}
