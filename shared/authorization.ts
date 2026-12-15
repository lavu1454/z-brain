import type { DocumentStatus, KnowledgeDocument, Member } from './types.ts';

/**
 * Frozen Phase 2 Role-Based Authorization Contract (Single Source of Truth)
 *
 * Shared across Express middleware, documentService, and frontend UI action visibility,
 * and mirrored 1:1 in firestore.rules.
 *
 * Roles (fixed 3-role model):
 * - ADMIN:
 *     Organisation, departments, members, invitations, role/department assignments,
 *     connectors, audit logs, and viewing permitted knowledge.
 *     NO implicit unrestricted document management authority over departmental documents.
 *     May manage only JSON_CONNECTOR imports they run/create (never approve/publish/archive
 *     departmental documents unless explicitly assigned, which requires role OWNER).
 * - OWNER (Knowledge Owner):
 *     Full document lifecycle authority strictly within explicitly assigned departments
 *     (`member.ownerDepartmentIds`): upload, process, resume, retry, cancel incomplete upload,
 *     view content, edit permitted metadata, approve & publish, reject, archive, upload
 *     replacement versions, supersede, and view version history.
 * - EMPLOYEE:
 *     Read-only access to PUBLISHED documents permitted by audience (ORG, own department,
 *     or RESTRICTED list containing member.uid). Zero management or admin authority.
 */

export function isActiveMember(member: Member | null | undefined, orgId?: string): member is Member {
  if (!member || !member.active) return false;
  if (orgId && member.orgId !== orgId) return false;
  return true;
}

export function isActiveAdmin(member: Member | null | undefined, orgId?: string): boolean {
  return isActiveMember(member, orgId) && member.role === 'ADMIN';
}

export function isOwnerOfDepartment(
  member: Member | null | undefined,
  departmentId: string,
  orgId?: string
): boolean {
  if (!isActiveMember(member, orgId)) return false;
  return (
    member.role === 'OWNER' &&
    Boolean(departmentId) &&
    Array.isArray(member.ownerDepartmentIds) &&
    member.ownerDepartmentIds.includes(departmentId)
  );
}

export function isConnectorAdminForDocument(
  member: Member | null | undefined,
  doc: Pick<KnowledgeDocument, 'orgId' | 'sourceType' | 'createdBy' | 'audience'>
): boolean {
  return (
    isActiveAdmin(member, doc.orgId) &&
    doc.sourceType === 'JSON_CONNECTOR' &&
    doc.createdBy === member!.uid &&
    (doc.audience === 'ORG' || doc.audience === 'DEPARTMENT')
  );
}

export function canMemberReadByAudience(
  member: Member | null | undefined,
  doc: Pick<KnowledgeDocument, 'orgId' | 'audience' | 'ownerDepartmentId' | 'allowedUserIds'>
): boolean {
  if (!isActiveMember(member, doc.orgId)) return false;
  if (doc.audience === 'ORG') return true;
  if (doc.audience === 'DEPARTMENT') return doc.ownerDepartmentId === member.departmentId;
  if (doc.audience === 'RESTRICTED') {
    return Array.isArray(doc.allowedUserIds) && doc.allowedUserIds.includes(member.uid);
  }
  return false;
}

export function canMemberViewDocument(
  member: Member | null | undefined,
  doc: Pick<
    KnowledgeDocument,
    'orgId' | 'status' | 'audience' | 'ownerDepartmentId' | 'allowedUserIds' | 'createdBy' | 'sourceType'
  >
): boolean {
  if (!isActiveMember(member, doc.orgId)) return false;

  if (doc.status === 'PUBLISHED' && canMemberReadByAudience(member, doc)) {
    return true;
  }

  if (isOwnerOfDepartment(member, doc.ownerDepartmentId, doc.orgId)) {
    return (
      doc.audience === 'ORG' ||
      doc.audience === 'DEPARTMENT' ||
      (Array.isArray(doc.allowedUserIds) && doc.allowedUserIds.includes(member.uid)) ||
      doc.createdBy === member.uid
    );
  }

  if (member.role === 'ADMIN') {
    return (
      doc.audience === 'ORG' ||
      (doc.sourceType === 'JSON_CONNECTOR' && doc.audience === 'DEPARTMENT') ||
      canMemberReadByAudience(member, doc)
    );
  }

  return false;
}

export function canMemberReadChunks(
  member: Member | null | undefined,
  doc: Pick<
    KnowledgeDocument,
    'orgId' | 'status' | 'audience' | 'ownerDepartmentId' | 'allowedUserIds' | 'createdBy' | 'sourceType'
  >
): boolean {
  if (!isActiveMember(member, doc.orgId)) return false;

  if (doc.status === 'PUBLISHED' && canMemberReadByAudience(member, doc)) {
    return true;
  }

  if (isOwnerOfDepartment(member, doc.ownerDepartmentId, doc.orgId)) {
    return (
      doc.audience === 'ORG' ||
      doc.audience === 'DEPARTMENT' ||
      (Array.isArray(doc.allowedUserIds) && doc.allowedUserIds.includes(member.uid)) ||
      doc.createdBy === member.uid
    );
  }

  if (
    member.role === 'ADMIN' &&
    doc.sourceType === 'JSON_CONNECTOR' &&
    (doc.audience === 'ORG' || doc.audience === 'DEPARTMENT')
  ) {
    return true;
  }

  return false;
}

export function canUploadToDepartment(
  member: Member | null | undefined,
  departmentId: string,
  options?: { isJsonConnectorAdmin?: boolean; audience?: KnowledgeDocument['audience'] }
): boolean {
  if (!isActiveMember(member)) return false;
  if (isOwnerOfDepartment(member, departmentId, member.orgId)) return true;
  if (
    options?.isJsonConnectorAdmin &&
    member.role === 'ADMIN' &&
    (options.audience === 'ORG' || options.audience === 'DEPARTMENT')
  ) {
    return true;
  }
  return false;
}

export function canManageDepartmentDocument(
  member: Member | null | undefined,
  doc: Pick<KnowledgeDocument, 'orgId' | 'ownerDepartmentId'>
): boolean {
  return isOwnerOfDepartment(member, doc.ownerDepartmentId, doc.orgId);
}

export function canRunDocumentPipeline(
  member: Member | null | undefined,
  doc: Pick<KnowledgeDocument, 'orgId' | 'ownerDepartmentId' | 'sourceType' | 'createdBy' | 'audience'>
): boolean {
  return isOwnerOfDepartment(member, doc.ownerDepartmentId, doc.orgId) || isConnectorAdminForDocument(member, doc);
}

export function canEditDocumentMetadata(
  member: Member | null | undefined,
  doc: Pick<KnowledgeDocument, 'orgId' | 'ownerDepartmentId' | 'status' | 'sourceType' | 'createdBy' | 'audience'>
): boolean {
  if (doc.status === 'ARCHIVED' || doc.status === 'SUPERSEDED') return false;
  return isOwnerOfDepartment(member, doc.ownerDepartmentId, doc.orgId) || isConnectorAdminForDocument(member, doc);
}

export function canApproveOrRejectDocument(
  member: Member | null | undefined,
  doc: Pick<KnowledgeDocument, 'orgId' | 'ownerDepartmentId' | 'status'>
): boolean {
  return doc.status === 'PENDING_APPROVAL' && isOwnerOfDepartment(member, doc.ownerDepartmentId, doc.orgId);
}

export function canArchiveDocument(
  member: Member | null | undefined,
  doc: Pick<KnowledgeDocument, 'orgId' | 'ownerDepartmentId' | 'status'>
): boolean {
  if (doc.status === 'ARCHIVED' || doc.status === 'SUPERSEDED') return false;
  return isOwnerOfDepartment(member, doc.ownerDepartmentId, doc.orgId);
}

export function canCancelIncompleteUpload(
  member: Member | null | undefined,
  doc: Pick<KnowledgeDocument, 'orgId' | 'ownerDepartmentId' | 'status'>
): boolean {
  const cancellable: DocumentStatus[] = ['UPLOADED', 'PROCESSING', 'FAILED'];
  return cancellable.includes(doc.status) && isOwnerOfDepartment(member, doc.ownerDepartmentId, doc.orgId);
}

export function canUploadReplacementVersion(
  member: Member | null | undefined,
  doc: Pick<KnowledgeDocument, 'orgId' | 'ownerDepartmentId' | 'status'>
): boolean {
  return doc.status === 'PUBLISHED' && isOwnerOfDepartment(member, doc.ownerDepartmentId, doc.orgId);
}

export function canManageEscalationDepartment(
  member: Member | null | undefined,
  escalation: { orgId: string; targetDepartmentId: string }
): boolean {
  return isOwnerOfDepartment(member, escalation.targetDepartmentId, escalation.orgId);
}

export function canRouteEscalation(
  member: Member | null | undefined,
  escalation: { orgId: string; status: string }
): boolean {
  return (
    isActiveAdmin(member, escalation.orgId) &&
    (escalation.status === 'OPEN' || escalation.status === 'IN_REVIEW' || escalation.status === 'NEEDS_CLARIFICATION')
  );
}

export function canViewEscalation(
  member: Member | null | undefined,
  escalation: { orgId: string; requesterUid: string; targetDepartmentId: string }
): boolean {
  if (!isActiveMember(member, escalation.orgId)) return false;
  if (escalation.requesterUid === member.uid) return true;
  if (isOwnerOfDepartment(member, escalation.targetDepartmentId, escalation.orgId)) return true;
  if (member.role === 'ADMIN') return true;
  return false;
}

