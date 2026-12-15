import crypto from 'node:crypto';
import type {
  AuditLog,
  Department,
  Invitation,
  Member,
  MeResponse,
  NavItem,
  Organization,
  Role,
} from '../../shared/types.ts';
import { getServerConfig } from '../config.ts';
import {
  commitFirestoreWrites,
  FirestoreRestError,
  getFirestoreDoc,
  queryFirestoreCollection,
  type CommitWrite,
} from '../firestoreRest.ts';
import type { RequestAuthContext, UserDirectoryRecord } from '../middleware/auth.ts';

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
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

export function buildNavigationForRole(role: Role): NavItem[] {
  if (role === 'ADMIN') {
    return [
      {
        id: 'people_departments',
        label: 'People & Departments',
        description: 'Manage departments, invitations, and member access',
        phaseAvailable: true,
      },
      {
        id: 'ask',
        label: 'Ask Z-Brain',
        description: 'Evidence-backed answers from permitted company resources',
        phaseAvailable: true,
      },
      {
        id: 'insights',
        label: 'Organisation Insights',
        description: 'Aggregate knowledge health without restricted content',
        phaseAvailable: true,
      },
      {
        id: 'routing_queue',
        label: 'Routing Queue',
        description: 'Assign unassigned escalations to department owners',
        phaseAvailable: true,
      },
      {
        id: 'connectors_knowledge',
        label: 'Connectors & Knowledge',
        description: 'Import approved records and view permitted library items',
        phaseAvailable: true,
      },
    ];
  }

  if (role === 'OWNER') {
    return [
      {
        id: 'knowledge_hub',
        label: 'Knowledge Hub',
        description: 'Upload, approve, version, and maintain department sources',
        phaseAvailable: true,
      },
      {
        id: 'review_queue',
        label: 'Review Queue',
        description: 'Approve pending uploads and resolve escalated department questions',
        phaseAvailable: true,
      },
      {
        id: 'ask',
        label: 'Ask Z-Brain',
        description: 'Evidence-backed answers from permitted company resources',
        phaseAvailable: true,
      },
      {
        id: 'insights',
        label: 'Department Insights',
        description: 'Track department questions, gaps, and resolution activity',
        phaseAvailable: true,
      },
      {
        id: 'my_requests',
        label: 'My Activity',
        description: 'Your own escalated requests and saved answers',
        phaseAvailable: true,
      },
    ];
  }

  // EMPLOYEE
  return [
    {
      id: 'library_onboarding',
      label: 'Knowledge Library',
      description: 'Browse permitted published company policies, guides, and resources',
      phaseAvailable: true,
    },
    {
      id: 'ask',
      label: 'Ask Z-Brain',
      description: 'Ask natural-language questions backed by approved evidence',
      phaseAvailable: true,
    },
    {
      id: 'my_requests',
      label: 'My Requests',
      description: 'Track escalated questions and replies from knowledge owners',
      phaseAvailable: true,
    },
    {
      id: 'saved_answers',
      label: 'Saved Answers',
      description: 'Bookmarked answers with automatic freshness checks',
      phaseAvailable: true,
    },
  ];
}

export async function listDepartments(idToken: string, orgId: string): Promise<Department[]> {
  const rows = await queryFirestoreCollection<Department>(
    idToken,
    `organizations/${orgId}`,
    'departments',
    [{ field: 'orgId', op: 'EQUAL', value: orgId }],
    100
  );
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

export async function resolveOrBootstrapMe(auth: RequestAuthContext): Promise<MeResponse> {
  const config = getServerConfig();

  // 1. Check if caller already has an organisation directory record
  const existingDir = await getFirestoreDoc<UserDirectoryRecord>(
    auth.idToken,
    `userDirectory/${auth.uid}`
  );

  if (existingDir?.orgId) {
    const member = await getFirestoreDoc<Member>(
      auth.idToken,
      `organizations/${existingDir.orgId}/members/${auth.uid}`
    );

    if (!member) {
      throw new FirestoreRestError(403, 'NO_MEMBERSHIP', 'Active membership record not found.');
    }
    if (!member.active) {
      throw new FirestoreRestError(
        403,
        'ACCOUNT_DISABLED',
        'Your account has been disabled by an organisation administrator.'
      );
    }

    const organization = await getFirestoreDoc<Organization>(
      auth.idToken,
      `organizations/${existingDir.orgId}`
    );
    if (!organization || !organization.active) {
      throw new FirestoreRestError(403, 'ORG_INACTIVE', 'Organisation is not active.');
    }

    const departments = await listDepartments(auth.idToken, organization.id);
    return {
      organization,
      member,
      departments,
      navigation: buildNavigationForRole(member.role),
      bootstrappedNow: false,
      acceptedInvitationNow: false,
    };
  }

  // 2. No directory yet -> check for a PENDING invitation strictly matching caller's verified email
  const myInvites = await queryFirestoreCollection<Invitation>(
    auth.idToken,
    '',
    'invitations',
    [{ field: 'emailLower', op: 'EQUAL', value: auth.emailLower }],
    20
  );

  const pendingInvite = myInvites
    .filter((inv) => inv.status === 'PENDING')
    .sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''))[0];

  if (pendingInvite) {
    const writes: CommitWrite[] = [
      {
        type: 'update',
        path: `invitations/${pendingInvite.id}`,
        fields: {
          status: 'ACCEPTED',
          acceptedByUid: auth.uid,
        },
        updateMask: ['status', 'acceptedByUid'],
        serverTimestamps: ['acceptedAt', 'updatedAt'],
      },
      {
        type: 'create',
        path: `organizations/${pendingInvite.orgId}/members/${auth.uid}`,
        fields: {
          uid: auth.uid,
          orgId: pendingInvite.orgId,
          verifiedEmail: auth.emailLower,
          displayName: auth.displayName,
          role: pendingInvite.role,
          departmentId: pendingInvite.departmentId,
          ownerDepartmentIds:
            pendingInvite.role === 'OWNER' ? pendingInvite.ownerDepartmentIds : [],
          active: true,
          invitationId: pendingInvite.id,
        },
        serverTimestamps: ['createdAt', 'updatedAt'],
      },
      {
        type: 'create',
        path: `userDirectory/${auth.uid}`,
        fields: {
          uid: auth.uid,
          orgId: pendingInvite.orgId,
        },
        serverTimestamps: ['createdAt', 'updatedAt'],
      },
      makeAuditWrite(
        pendingInvite.orgId,
        auth.uid,
        'INVITATION_ACCEPTED',
        pendingInvite.id,
        'SUCCESS',
        `Accepted ${pendingInvite.role} invitation for department ${pendingInvite.departmentId}`
      ),
    ];

    await commitFirestoreWrites(auth.idToken, writes);

    const [organization, member, departments] = await Promise.all([
      getFirestoreDoc<Organization>(auth.idToken, `organizations/${pendingInvite.orgId}`),
      getFirestoreDoc<Member>(auth.idToken, `organizations/${pendingInvite.orgId}/members/${auth.uid}`),
      listDepartments(auth.idToken, pendingInvite.orgId),
    ]);

    if (!organization || !member) {
      throw new FirestoreRestError(503, 'STATE_SYNC_ERROR', 'Unable to load newly created membership.', true);
    }

    return {
      organization,
      member,
      departments,
      navigation: buildNavigationForRole(member.role),
      bootstrappedNow: false,
      acceptedInvitationNow: true,
    };
  }

  // 3. Explicit trusted first-administrator bootstrap ONLY (no first-user-admin fallback)
  // Supports safe, idempotent recovery if a prior bootstrap left partial records.
  if (auth.emailLower === config.bootstrapAdminEmail && auth.emailVerified) {
    const orgId = config.bootstrapOrgId;
    const defaultDeptId = 'dept_general';

    try {
      const [existingOrg, existingDept, existingMember] = await Promise.all([
        getFirestoreDoc<Organization>(auth.idToken, `organizations/${orgId}`),
        getFirestoreDoc<Department>(
          auth.idToken,
          `organizations/${orgId}/departments/${defaultDeptId}`
        ),
        getFirestoreDoc<Member>(auth.idToken, `organizations/${orgId}/members/${auth.uid}`),
      ]);

      if (existingMember && !existingMember.active) {
        throw new FirestoreRestError(
          403,
          'ACCOUNT_DISABLED',
          'Your account has been disabled by an organisation administrator.'
        );
      }

      const writes: CommitWrite[] = [];

      if (!existingOrg) {
        writes.push({
          type: 'create',
          path: `organizations/${orgId}`,
          fields: {
            id: orgId,
            name: config.bootstrapOrgName,
            active: true,
            createdBy: auth.uid,
          },
          serverTimestamps: ['createdAt', 'updatedAt'],
        });
      }

      if (!existingDept) {
        writes.push({
          type: 'create',
          path: `organizations/${orgId}/departments/${defaultDeptId}`,
          fields: {
            id: defaultDeptId,
            orgId,
            name: 'General Operations',
            description: 'Default organisation-wide department created during initial setup.',
            active: true,
            createdBy: auth.uid,
          },
          serverTimestamps: ['createdAt', 'updatedAt'],
        });
      }

      if (!existingMember) {
        writes.push({
          type: 'create',
          path: `organizations/${orgId}/members/${auth.uid}`,
          fields: {
            uid: auth.uid,
            orgId,
            verifiedEmail: auth.emailLower,
            displayName: auth.displayName,
            role: 'ADMIN',
            departmentId: defaultDeptId,
            ownerDepartmentIds: [],
            active: true,
            invitationId: '',
          },
          serverTimestamps: ['createdAt', 'updatedAt'],
        });
      }

      // Directory record is guaranteed missing here because Step 1 checked existingDir
      writes.push({
        type: 'create',
        path: `userDirectory/${auth.uid}`,
        fields: {
          uid: auth.uid,
          orgId,
        },
        serverTimestamps: ['createdAt', 'updatedAt'],
      });

      const isRecovery = Boolean(existingOrg || existingDept || existingMember);
      writes.push(
        makeAuditWrite(
          orgId,
          auth.uid,
          isRecovery ? 'ORG_BOOTSTRAP_RECOVERED' : 'ORG_BOOTSTRAPPED',
          orgId,
          'SUCCESS',
          isRecovery
            ? `Recovered incomplete administrator bootstrap records for ${config.bootstrapOrgName}`
            : `Initial organisation ${config.bootstrapOrgName} bootstrapped by configured administrator`
        )
      );

      await commitFirestoreWrites(auth.idToken, writes);

      const [organization, member, departments] = await Promise.all([
        getFirestoreDoc<Organization>(auth.idToken, `organizations/${orgId}`),
        getFirestoreDoc<Member>(auth.idToken, `organizations/${orgId}/members/${auth.uid}`),
        listDepartments(auth.idToken, orgId),
      ]);

      if (!organization || !member) {
        throw new FirestoreRestError(
          503,
          'ADMIN_SETUP_INCOMPLETE',
          'Administrator setup could not be verified after saving. Please retry.',
          true
        );
      }

      return {
        organization,
        member,
        departments,
        navigation: buildNavigationForRole(member.role),
        bootstrappedNow: !isRecovery,
        acceptedInvitationNow: false,
      };
    } catch (err) {
      if (err instanceof FirestoreRestError && err.code === 'ACCOUNT_DISABLED') {
        throw err;
      }
      console.error(
        `[Z-Brain Bootstrap] Failed for configured admin uid=${auth.uid} orgId=${orgId}:`,
        err instanceof Error ? err.message : String(err)
      );
      if (err instanceof FirestoreRestError && err.status === 403) {
        throw new FirestoreRestError(
          403,
          'ADMIN_SETUP_INCOMPLETE',
          'Administrator workspace setup was rejected by database security rules. Verify that your signed-in email matches the configured bootstrap administrator email.',
          false
        );
      }
      throw err;
    }
  }

  // 4. Uninvited verified user -> deny by default
  throw new FirestoreRestError(
    403,
    'NOT_INVITED',
    'Your account has not been invited to an organisation yet. Please ask your Z-Brain Administrator to send an invitation to your email address.'
  );
}

export async function createDepartment(
  auth: RequestAuthContext,
  orgId: string,
  input: { name: string; description: string }
): Promise<Department> {
  const existing = await listDepartments(auth.idToken, orgId);
  const normalizedName = input.name.trim().toLowerCase();
  if (existing.some((d) => d.name.trim().toLowerCase() === normalizedName)) {
    throw new FirestoreRestError(409, 'DEPARTMENT_EXISTS', 'A department with this name already exists.');
  }

  const slug = input.name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
  const deptId = `dept_${slug || 'unit'}_${crypto.randomBytes(3).toString('hex')}`;

  await commitFirestoreWrites(auth.idToken, [
    {
      type: 'create',
      path: `organizations/${orgId}/departments/${deptId}`,
      fields: {
        id: deptId,
        orgId,
        name: input.name.trim(),
        description: input.description.trim(),
        active: true,
        createdBy: auth.uid,
      },
      serverTimestamps: ['createdAt', 'updatedAt'],
    },
    makeAuditWrite(
      orgId,
      auth.uid,
      'DEPARTMENT_CREATED',
      deptId,
      'SUCCESS',
      `Created department ${input.name.trim()}`
    ),
  ]);

  const created = await getFirestoreDoc<Department>(
    auth.idToken,
    `organizations/${orgId}/departments/${deptId}`
  );
  if (!created) {
    throw new FirestoreRestError(503, 'CREATE_READBACK_FAILED', 'Department created but could not be read back.', true);
  }
  return created;
}

export async function updateDepartment(
  auth: RequestAuthContext,
  orgId: string,
  departmentId: string,
  input: { name?: string; description?: string; active?: boolean }
): Promise<Department> {
  const current = await getFirestoreDoc<Department>(
    auth.idToken,
    `organizations/${orgId}/departments/${departmentId}`
  );
  if (!current || current.orgId !== orgId) {
    throw new FirestoreRestError(404, 'DEPARTMENT_NOT_FOUND', 'Department not found in your organisation.');
  }

  const updateFields: Record<string, unknown> = {};
  const mask: string[] = [];

  if (input.name !== undefined) {
    updateFields.name = input.name.trim();
    mask.push('name');
  }
  if (input.description !== undefined) {
    updateFields.description = input.description.trim();
    mask.push('description');
  }
  if (input.active !== undefined) {
    updateFields.active = input.active;
    mask.push('active');
  }

  if (mask.length === 0) {
    return current;
  }

  await commitFirestoreWrites(auth.idToken, [
    {
      type: 'update',
      path: `organizations/${orgId}/departments/${departmentId}`,
      fields: updateFields,
      updateMask: mask,
      serverTimestamps: ['updatedAt'],
    },
    makeAuditWrite(
      orgId,
      auth.uid,
      'DEPARTMENT_UPDATED',
      departmentId,
      'SUCCESS',
      `Updated department ${updateFields.name ?? current.name}`
    ),
  ]);

  const updated = await getFirestoreDoc<Department>(
    auth.idToken,
    `organizations/${orgId}/departments/${departmentId}`
  );
  if (!updated) {
    throw new FirestoreRestError(503, 'UPDATE_READBACK_FAILED', 'Department updated but could not be read back.', true);
  }
  return updated;
}

export async function updateOrganizationName(
  auth: RequestAuthContext,
  orgId: string,
  name: string
): Promise<Organization> {
  await commitFirestoreWrites(auth.idToken, [
    {
      type: 'update',
      path: `organizations/${orgId}`,
      fields: { name: name.trim() },
      updateMask: ['name'],
      serverTimestamps: ['updatedAt'],
    },
    makeAuditWrite(
      orgId,
      auth.uid,
      'ORGANIZATION_UPDATED',
      orgId,
      'SUCCESS',
      `Updated organisation display name to ${name.trim()}`
    ),
  ]);

  const updated = await getFirestoreDoc<Organization>(auth.idToken, `organizations/${orgId}`);
  if (!updated) {
    throw new FirestoreRestError(503, 'UPDATE_READBACK_FAILED', 'Organisation updated but could not be read back.', true);
  }
  return updated;
}

export async function listOrgMembers(idToken: string, orgId: string): Promise<Member[]> {
  const rows = await queryFirestoreCollection<Member>(
    idToken,
    `organizations/${orgId}`,
    'members',
    [{ field: 'orgId', op: 'EQUAL', value: orgId }],
    200
  );
  return rows.sort((a, b) => a.verifiedEmail.localeCompare(b.verifiedEmail));
}

export async function updateOrgMember(
  auth: RequestAuthContext,
  orgId: string,
  targetUid: string,
  input: {
    role?: Role;
    departmentId?: string;
    ownerDepartmentIds?: string[];
    active?: boolean;
    displayName?: string;
  }
): Promise<Member> {
  const target = await getFirestoreDoc<Member>(
    auth.idToken,
    `organizations/${orgId}/members/${targetUid}`
  );
  if (!target || target.orgId !== orgId) {
    throw new FirestoreRestError(404, 'MEMBER_NOT_FOUND', 'Member not found in your organisation.');
  }

  const nextRole = input.role ?? target.role;
  const nextActive = input.active ?? target.active;

  if (targetUid === auth.uid && (!nextActive || nextRole !== 'ADMIN')) {
    throw new FirestoreRestError(
      409,
      'SELF_MODIFICATION_BLOCKED',
      'You cannot disable or remove administrator privileges from your own account.'
    );
  }

  const departments = await listDepartments(auth.idToken, orgId);
  const validDeptIds = new Set(departments.map((d) => d.id));

  const nextDepartmentId = input.departmentId ?? target.departmentId;
  if (!validDeptIds.has(nextDepartmentId)) {
    throw new FirestoreRestError(400, 'INVALID_DEPARTMENT', 'Selected department does not exist in your organisation.');
  }

  let nextOwnerDeptIds: string[] = [];
  if (nextRole === 'OWNER') {
    const requested = input.ownerDepartmentIds ?? target.ownerDepartmentIds;
    const deduped = Array.from(new Set(requested));
    for (const dId of deduped) {
      if (!validDeptIds.has(dId)) {
        throw new FirestoreRestError(
          400,
          'INVALID_OWNER_DEPARTMENT',
          `Assigned owner department "${dId}" does not exist in your organisation.`
        );
      }
    }
    if (deduped.length === 0) {
      deduped.push(nextDepartmentId);
    }
    nextOwnerDeptIds = deduped;
  }

  const fields: Record<string, unknown> = {
    role: nextRole,
    departmentId: nextDepartmentId,
    ownerDepartmentIds: nextOwnerDeptIds,
    active: nextActive,
    displayName: input.displayName !== undefined ? input.displayName.trim() : target.displayName,
  };

  await commitFirestoreWrites(auth.idToken, [
    {
      type: 'update',
      path: `organizations/${orgId}/members/${targetUid}`,
      fields,
      updateMask: ['role', 'departmentId', 'ownerDepartmentIds', 'active', 'displayName'],
      serverTimestamps: ['updatedAt'],
    },
    makeAuditWrite(
      orgId,
      auth.uid,
      'MEMBER_UPDATED',
      targetUid,
      'SUCCESS',
      `Updated member role=${nextRole}, active=${String(nextActive)}, dept=${nextDepartmentId}`
    ),
  ]);

  const updated = await getFirestoreDoc<Member>(
    auth.idToken,
    `organizations/${orgId}/members/${targetUid}`
  );
  if (!updated) {
    throw new FirestoreRestError(503, 'UPDATE_READBACK_FAILED', 'Member updated but could not be read back.', true);
  }
  return updated;
}

export async function listOrgInvitations(idToken: string, orgId: string): Promise<Invitation[]> {
  const rows = await queryFirestoreCollection<Invitation>(
    idToken,
    '',
    'invitations',
    [{ field: 'orgId', op: 'EQUAL', value: orgId }],
    200
  );
  return rows.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
}

export async function createOrgInvitation(
  auth: RequestAuthContext,
  org: Organization,
  input: {
    email: string;
    role: Role;
    departmentId: string;
    ownerDepartmentIds?: string[];
  }
): Promise<Invitation> {
  const emailLower = input.email.trim().toLowerCase();

  const [departments, members, invitations] = await Promise.all([
    listDepartments(auth.idToken, org.id),
    listOrgMembers(auth.idToken, org.id),
    listOrgInvitations(auth.idToken, org.id),
  ]);

  const validDeptIds = new Set(departments.filter((d) => d.active).map((d) => d.id));
  if (!validDeptIds.has(input.departmentId)) {
    throw new FirestoreRestError(
      400,
      'INVALID_DEPARTMENT',
      'Selected department does not exist or is inactive.'
    );
  }

  if (members.some((m) => m.verifiedEmail === emailLower)) {
    throw new FirestoreRestError(
      409,
      'ALREADY_MEMBER',
      'A user with this email address is already a member of your organisation.'
    );
  }

  if (invitations.some((inv) => inv.emailLower === emailLower && inv.status === 'PENDING')) {
    throw new FirestoreRestError(
      409,
      'INVITATION_EXISTS',
      'A pending invitation already exists for this email address.'
    );
  }

  let ownerDepartmentIds: string[] = [];
  if (input.role === 'OWNER') {
    const rawIds =
      input.ownerDepartmentIds && input.ownerDepartmentIds.length > 0
        ? input.ownerDepartmentIds
        : [input.departmentId];
    const deduped = Array.from(new Set(rawIds));
    for (const dId of deduped) {
      if (!validDeptIds.has(dId)) {
        throw new FirestoreRestError(
          400,
          'INVALID_OWNER_DEPARTMENT',
          'One or more assigned owner departments do not exist or are inactive.'
        );
      }
    }
    ownerDepartmentIds = deduped;
  }

  const invitationId = makeId('inv');

  await commitFirestoreWrites(auth.idToken, [
    {
      type: 'create',
      path: `invitations/${invitationId}`,
      fields: {
        id: invitationId,
        orgId: org.id,
        orgName: org.name,
        emailLower,
        role: input.role,
        departmentId: input.departmentId,
        ownerDepartmentIds,
        status: 'PENDING',
        invitedBy: auth.uid,
        acceptedByUid: '',
      },
      serverTimestamps: ['createdAt', 'updatedAt'],
    },
    makeAuditWrite(
      org.id,
      auth.uid,
      'INVITATION_CREATED',
      invitationId,
      'SUCCESS',
      `Invited ${input.role} to department ${input.departmentId}`
    ),
  ]);

  const created = await getFirestoreDoc<Invitation>(auth.idToken, `invitations/${invitationId}`);
  if (!created) {
    throw new FirestoreRestError(503, 'CREATE_READBACK_FAILED', 'Invitation created but could not be read back.', true);
  }
  return created;
}

export async function revokeOrgInvitation(
  auth: RequestAuthContext,
  orgId: string,
  invitationId: string
): Promise<Invitation> {
  const existing = await getFirestoreDoc<Invitation>(auth.idToken, `invitations/${invitationId}`);
  if (!existing || existing.orgId !== orgId) {
    throw new FirestoreRestError(404, 'INVITATION_NOT_FOUND', 'Invitation not found in your organisation.');
  }
  if (existing.status !== 'PENDING') {
    throw new FirestoreRestError(
      409,
      'INVALID_TRANSITION',
      `Only pending invitations can be revoked (current status: ${existing.status}).`
    );
  }

  await commitFirestoreWrites(auth.idToken, [
    {
      type: 'update',
      path: `invitations/${invitationId}`,
      fields: { status: 'REVOKED' },
      updateMask: ['status'],
      serverTimestamps: ['updatedAt'],
    },
    makeAuditWrite(
      orgId,
      auth.uid,
      'INVITATION_REVOKED',
      invitationId,
      'SUCCESS',
      `Revoked pending ${existing.role} invitation`
    ),
  ]);

  const updated = await getFirestoreDoc<Invitation>(auth.idToken, `invitations/${invitationId}`);
  if (!updated) {
    throw new FirestoreRestError(503, 'UPDATE_READBACK_FAILED', 'Invitation revoked but could not be read back.', true);
  }
  return updated;
}

export async function listAuditLogs(idToken: string, orgId: string): Promise<AuditLog[]> {
  const rows = await queryFirestoreCollection<AuditLog>(
    idToken,
    `organizations/${orgId}`,
    'auditLogs',
    [{ field: 'orgId', op: 'EQUAL', value: orgId }],
    50
  );
  return rows.sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''));
}
