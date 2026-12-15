import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');

const rulesContent = fs.readFileSync(rulesPath, 'utf8').replace(/\r\n/g, '\n');
const firebaseConfig = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
  projectId: string;
  firestoreDatabaseId: string;
};

const apiBase = `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/${firebaseConfig.firestoreDatabaseId}/documents`;

describe('Direct Live Firestore Unauthorised Access Tests (Deployed Rules)', () => {
  const protectedPaths = [
    'organizations/org_nova_tech',
    'organizations/org_nova_tech/departments/dept_general',
    'organizations/org_nova_tech/members/uid_admin_1',
    'organizations/org_nova_tech/auditLogs/aud_1',
    'invitations/inv_test_1',
    'userDirectory/uid_admin_1',
    'organizations/org_nova_tech/documents/doc_secret_1',
    'organizations/org_nova_tech/documents/doc_secret_1/chunks/chk_g1_000',
    'organizations/org_nova_tech/connectors/conn_nova_inventory',
    'organizations/org_nova_tech/qaLogs/qal_secret_1',
    'organizations/org_nova_tech/escalations/esc_secret_1',
    'organizations/org_nova_tech/savedAnswers/sav_secret_1',
  ];

  it('denies direct unauthenticated GET on all protected collections', async () => {
    for (const relPath of protectedPaths) {
      const res = await fetch(`${apiBase}/${relPath}`);
      expect(res.status, `Expected 403 for GET ${relPath}`).toBe(403);
    }
  });

  it('denies direct unauthenticated WRITE (create/update) on protected collections', async () => {
    const rogueMemberWrite = await fetch(
      `${apiBase}/organizations/org_nova_tech/members/uid_attacker`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fields: {
            uid: { stringValue: 'uid_attacker' },
            orgId: { stringValue: 'org_nova_tech' },
            role: { stringValue: 'ADMIN' },
            active: { booleanValue: true },
          },
        }),
      }
    );
    expect(rogueMemberWrite.status).toBe(403);

    const rogueOrgWrite = await fetch(`${apiBase}/organizations/org_rogue`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: {
          id: { stringValue: 'org_rogue' },
          name: { stringValue: 'Rogue Corp' },
          active: { booleanValue: true },
        },
      }),
    });
    expect(rogueOrgWrite.status).toBe(403);

    const rogueDocPublish = await fetch(
      `${apiBase}/organizations/org_nova_tech/documents/doc_rogue_publish`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fields: {
            id: { stringValue: 'doc_rogue_publish' },
            orgId: { stringValue: 'org_nova_tech' },
            status: { stringValue: 'PUBLISHED' },
          },
        }),
      }
    );
    expect(rogueDocPublish.status).toBe(403);

    const rogueChunkWrite = await fetch(
      `${apiBase}/organizations/org_nova_tech/documents/doc_secret_1/chunks/chk_rogue`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fields: {
            id: { stringValue: 'chk_rogue' },
            text: { stringValue: 'Injected prompt payload' },
          },
        }),
      }
    );
    expect(rogueChunkWrite.status).toBe(403);
  });

  it('denies direct unauthenticated LIST / query scraping on invitations, documents, chunks, and connectors', async () => {
    const collections = [
      { parent: '', collectionId: 'invitations' },
      { parent: '/organizations/org_nova_tech', collectionId: 'documents' },
      { parent: '/organizations/org_nova_tech/documents/doc_secret_1', collectionId: 'chunks' },
      { parent: '/organizations/org_nova_tech', collectionId: 'connectors' },
      { parent: '/organizations/org_nova_tech', collectionId: 'qaLogs' },
      { parent: '/organizations/org_nova_tech', collectionId: 'escalations' },
      { parent: '/organizations/org_nova_tech', collectionId: 'savedAnswers' },
    ];
    for (const target of collections) {
      const queryRes = await fetch(`${apiBase}${target.parent}:runQuery`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          structuredQuery: {
            from: [{ collectionId: target.collectionId }],
            limit: 5,
          },
        }),
      });
      expect(queryRes.status, `Expected 403 for LIST ${target.collectionId}`).toBe(403);
    }
  });
});

describe('Hardened Firestore Security Rules Structural & Anti-Bypass Audit', () => {
  it('enforces global default-deny safety net as the first rule block', () => {
    expect(rulesContent).toContain('match /{document=**} {\n      allow read, write: if false;\n    }');
  });

  it('mandates verified email_verified == true and explicit bootstrap email (no first-user-admin)', () => {
    expect(rulesContent).toContain('request.auth.token.email_verified == true');
    expect(rulesContent).toContain("verifiedEmail() == 'kee8165.001@gmail.com'");
  });

  it('prevents self role escalation by binding invited member creation strictly to PENDING invitation fields', () => {
    expect(rulesContent).toContain(
      'get(/databases/$(database)/documents/invitations/$(incoming().invitationId)).data.role == incoming().role'
    );
    expect(rulesContent).toContain(
      'get(/databases/$(database)/documents/invitations/$(incoming().invitationId)).data.departmentId == incoming().departmentId'
    );
    expect(rulesContent).toContain(
      'get(/databases/$(database)/documents/invitations/$(incoming().invitationId)).data.ownerDepartmentIds == incoming().ownerDepartmentIds'
    );
  });

  it('enforces instant revocation (active == true) in Master Gate and blocks self-updates on member role/status', () => {
    expect(rulesContent).toContain('member.active == true && member.orgId == orgId');
    expect(rulesContent).toContain('isActiveMemberRecord(callerMember(orgId), orgId)');
    expect(rulesContent).toContain('isActiveOrgAdmin(orgId)');
    expect(rulesContent).not.toContain('allow list: if isSignedIn();');
  });

  it('enforces immutable audit logs and server request.time timestamps', () => {
    expect(rulesContent).toContain('incoming().createdAt == request.time');
    expect(rulesContent).toContain('incoming().updatedAt == request.time');
    expect(rulesContent).toContain('incoming().timestamp == request.time');
    expect(rulesContent).toContain('allow update: if false;\n        allow delete: if false;');
  });

  it('Phase 2: blocks direct PUBLISHED document creation and isolates each update transition into independent per-action rules', () => {
    expect(rulesContent).toContain("incoming().status == 'UPLOADED'");
    expect(rulesContent).toContain('incoming().activeIndexGeneration == 0');
    expect(rulesContent).toContain('function isValidOrgDocumentUpdateBase(orgId, documentId)');
    expect(rulesContent).toContain('function canUpdateOrgDocument(orgId, documentId)');
    expect(rulesContent).toContain('function canRunPipelineDocumentUpdate(');
    expect(rulesContent).toContain('function canApprovePublishDocumentUpdate(');
    expect(rulesContent).toContain('function canSupersedePredecessorDocumentUpdate(');
    expect(rulesContent).toContain('function canRejectPendingDocumentUpdate(');
    expect(rulesContent).toContain('function canArchiveOrCancelDocumentUpdate(');
    expect(rulesContent).toContain('function canEditMetadataDocumentUpdate(');
    expect(rulesContent).toContain('let member = callerMember(orgId);');
    expect(rulesContent).toContain(
      'let changed = request.resource.data.diff(resource.data).affectedKeys();'
    );
    expect(rulesContent).toContain("existing().status != 'ARCHIVED'");
    expect(rulesContent).toContain("existing().status != 'SUPERSEDED'");
    expect(rulesContent).toContain(
      "return isOwner\n        && oldDoc.status == 'PENDING_APPROVAL'\n        && newDoc.status == 'PUBLISHED'"
    );
    expect(rulesContent).toContain('function isValidAtomicReplacementPublish(orgId, documentId, oldDoc)');
    expect(rulesContent).toContain("prevAfter.status == 'SUPERSEDED'");
    expect(rulesContent).toContain('function isValidAtomicReplacementPredecessor(orgId, documentId, oldDoc, newDoc)');
    expect(rulesContent).toContain("repAfter.status == 'PUBLISHED'");
    // Archive is strictly separated from Supersession, preserves file identity, and clears activeIndexGeneration
    expect(rulesContent).toContain(
      "return isOwner\n        && newDoc.status == 'ARCHIVED'\n        && fileUnchanged\n        && newDoc.activeIndexGeneration == 0"
    );
    // Stale PROCESSING recovery requires monotonic stagingIndexGeneration and pre-publication file-reselection guard
    expect(rulesContent).toContain(
      "oldDoc.status == 'PROCESSING' && newDoc.status == 'PROCESSING' && newDoc.stagingIndexGeneration > oldDoc.stagingIndexGeneration"
    );
    expect(rulesContent).toContain(
      "|| (newDoc.status == 'PROCESSING' && oldDoc.activeIndexGeneration == 0 && isOwner)"
    );
    // Incomplete upload cancellation allows errorCode/errorMessage ONLY from UPLOADED/PROCESSING/FAILED
    expect(rulesContent).toContain("oldDoc.status in ['UPLOADED', 'PROCESSING', 'FAILED']");
    // Metadata edits by Admin are strictly restricted to their own JSON_CONNECTOR imports (no ORG policy edits)
    expect(rulesContent).toContain(
      "isOwner\n          || (\n            isConnectorAdmin\n            && newDoc.audience == oldDoc.audience"
    );
    // Published Edit Details cannot silently alter version, supersedesId, or effectiveFrom
    expect(rulesContent).toContain(
      "newDoc.version == oldDoc.version\n            && newDoc.supersedesId == oldDoc.supersedesId\n            && newDoc.effectiveFrom == oldDoc.effectiveFrom"
    );
  });

  it('Phase 2: enforces Parent Document Master Gate on chunks, immutability, 768-dim vector shape, and Admin-only connectors', () => {
    expect(rulesContent).toContain(
      'data.embedding is list && (data.embedding.size() == 0 || data.embedding.size() == 768)'
    );
    expect(rulesContent).toContain('match /chunks/{chunkId}');
    expect(rulesContent).toContain('canReadParentDocumentChunks(orgId, documentId)');
    expect(rulesContent).toContain(
      "(parentDoc.status == 'PUBLISHED' && canReadByAudienceWithMember(member, parentDoc))"
    );
    expect(rulesContent).toContain('canCreateParentDocumentChunk(orgId, documentId)');
    expect(rulesContent).toContain('match /connectors/{connectorId}');
    expect(rulesContent).toContain('allow update: if false;\n          allow delete: if false;');
  });

  it('Phase 2: enforces publishedAllowedUserIds mirror invariant for composite-index-free restricted queries', () => {
    expect(rulesContent).toContain(
      "(data.status == 'PUBLISHED' && data.audience == 'RESTRICTED' && data.publishedAllowedUserIds == data.allowedUserIds)"
    );
    expect(rulesContent).toContain(
      "(data.publishedAllowedUserIds.size() == 0 && (data.status != 'PUBLISHED' || data.audience != 'RESTRICTED'))"
    );
    expect(rulesContent).toContain('request.auth.uid in docData.publishedAllowedUserIds');
    expect(rulesContent).toContain('canListOrgDocument(orgId, resource.data)');
  });

  it('Phase 2: uses single-read let helpers and QAP-safe department equality matching for Knowledge Owner list & ingestion', () => {
    expect(rulesContent).toContain('function matchesOwnerDepartmentForList(ownerDepts, deptField)');
    expect(rulesContent).toContain('(ownerDepts.size() > 0 && deptField == ownerDepts[0])');
    expect(rulesContent).toContain(
      'matchesOwnerDepartmentForList(member.ownerDepartmentIds, docData.ownerDepartmentId)'
    );
    expect(rulesContent).toContain('function canCreateOrgDocument(orgId, docData)');
    expect(rulesContent).toContain("|| (oldDoc.status == 'UPLOADED' && newDoc.status == 'FAILED')");
    // Guard against Firestore's hard 10-regex-matches()-per-evaluation limit and redundant lookups
    expect(rulesContent).toContain('function isBoundedId(id)');
    expect(rulesContent).toContain('&& isBoundedId(data.ownerDepartmentId)');
    expect(rulesContent).toContain('&& isBoundedId(data.operationId)');
    expect(rulesContent).not.toContain('function isOwnerOfDepartment(orgId, deptId) {\n      return isVerifiedUser()\n        && isValidId(orgId)');
    expect(rulesContent).not.toContain("data.contentHash.matches(");
    // Consolidated single allow update evaluates isValidOrgDocumentUpdateBase and canUpdateOrgDocument once per commit
    const docUpdateMatches = rulesContent.match(/allow update: if isValidOrgDocumentUpdateBase/g) ?? [];
    expect(docUpdateMatches.length).toBe(1);
    expect(rulesContent).toContain(
      'allow update: if isValidOrgDocumentUpdateBase(orgId, documentId)\n          && canUpdateOrgDocument(orgId, documentId);'
    );
  });

  it('Phases 3-5: enforces zero-trust rules on qaLogs, escalations, Approved Q&A resolution link, and strictly private savedAnswers', () => {
    expect(rulesContent).toContain('function isValidQaLog(data, orgId, logId)');
    expect(rulesContent).toContain('function isValidEscalation(data, orgId, escalationId)');
    expect(rulesContent).toContain('function canUpdateOrgEscalation(orgId)');
    expect(rulesContent).toContain('function isValidSavedAnswer(data, orgId, savedId)');
    expect(rulesContent).toContain('match /qaLogs/{logId}');
    expect(rulesContent).toContain('match /escalations/{escalationId}');
    expect(rulesContent).toContain('match /savedAnswers/{savedId}');
    // Escalation resolution must reference an existing document if publishedDocId is set
    expect(rulesContent).toContain("newEsc.publishedDocId == ''\n                  || exists(docPath(orgId, newEsc.publishedDocId))");
    // Saved answers strictly bound to owner uid for get, list, create, update, and delete
    expect(rulesContent).toContain(
      'existing().orgId == orgId && existing().uid == request.auth.uid'
    );
    expect(rulesContent).toContain('allow delete: if isVerifiedUser()\n          && isValidId(orgId)\n          && isValidId(savedId)\n          && hasActiveMemberDoc(orgId)\n          && existing().orgId == orgId\n          && existing().uid == request.auth.uid;');
  });
});

