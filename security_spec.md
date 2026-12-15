# Z-Brain Phase 1 Security Specification (Payload-First TDD)

## 1. Core Data Invariants
1. **Default Deny**: Any collection or path not explicitly matched is denied for all reads and writes.
2. **Verified Identity Gate**: Every read and write requires `request.auth != null` and `request.auth.token.email_verified == true`.
3. **Explicit Bootstrap Admin Only**: Only the explicitly configured verified bootstrap admin email may create the initial organisation and self-assign `ADMIN` membership atomically. No "first-user-is-admin" rule exists.
4. **No Self-Assigned Membership or Role Escalation**: Non-bootstrap users may create a member record ONLY by atomically accepting an existing `PENDING` invitation addressed to their exact verified lowercase email, with exact matching `orgId`, `role`, `departmentId`, and `ownerDepartmentIds`.
5. **Immutable Role & Membership Isolation**: Users may NEVER update their own `role`, `active`, `departmentId`, `ownerDepartmentIds`, `orgId`, or `verifiedEmail`. Only an active `ADMIN` of the same `orgId` may manage members, departments, and invitations.
6. **Instant Revocation (Master Gate)**: Setting `active: false` on `/organizations/{orgId}/members/{uid}` immediately revokes access across all subcollections and APIs.
7. **Cross-Organisation Isolation**: Every subcollection check binds `orgId` from the path and `resource.data.orgId` against the caller's verified active membership in that exact `orgId`.
8. **PII Isolation**: Member records (containing `verifiedEmail`), invitations (containing `emailLower`), and `userDirectory` records are strictly isolated—no blanket `isSignedIn()` reads or member enumeration by employees/owners.
9. **Immutable Audit Trail**: Audit logs are append-only (`update` and `delete` denied for all callers) and contain no raw confidential content.
10. **Strict Schema & Server Timestamps**: Every write enforces `isValidId()`, strict `hasAll`/`hasOnly` keys (no shadow fields), string/list size bounds, and `request.time` server timestamps.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unverified Email Spoof**: Caller claims bootstrap admin email with `email_verified: false` -> `PERMISSION_DENIED`.
2. **Public Self-Registration as Admin**: Non-bootstrap verified user attempts to create `/organizations/org_rogue/members/{uid}` with `role: "ADMIN"` -> `PERMISSION_DENIED`.
3. **Invitation Role Escalation**: User invited as `EMPLOYEE` tries to create member doc with `role: "OWNER"` or `"ADMIN"` -> `PERMISSION_DENIED`.
4. **Invitation Department Hijack**: User invited to `dept_eng` tries to create member doc with `departmentId: "dept_hr"` -> `PERMISSION_DENIED`.
5. **Stolen Invitation Claim**: User A tries to accept a `PENDING` invitation issued for User B's email -> `PERMISSION_DENIED`.
6. **Self Role Upgrade (Update)**: Active `EMPLOYEE` attempts `update` on own `/organizations/{orgId}/members/{uid}` changing `role` to `"ADMIN"` -> `PERMISSION_DENIED`.
7. **Shadow Field Injection**: Active `ADMIN` attempts to create a department with extra ghost field `isSystemOverride: true` -> `PERMISSION_DENIED`.
8. **Cross-Org Department Read**: Active member of `org_a` attempts to `get` or `list` `/organizations/org_b/departments` -> `PERMISSION_DENIED`.
9. **Disabled Account Access**: Member with `active: false` attempts to read `/organizations/{orgId}/departments/{deptId}` or create an audit log -> `PERMISSION_DENIED`.
10. **Employee PII Scraping**: Active `EMPLOYEE` attempts to `list` `/organizations/{orgId}/members` or `get` another member's document -> `PERMISSION_DENIED`.
11. **Audit Log Tampering**: Active `ADMIN` attempts to `update` or `delete` an existing `/organizations/{orgId}/auditLogs/{logId}` -> `PERMISSION_DENIED`.
12. **Client Timestamp / Resource Poisoning**: Active `ADMIN` attempts to create a department with a forged past `createdAt` (`!= request.time`) or a 500-char ID -> `PERMISSION_DENIED`.

---

# Z-Brain Phase 2 Security Specification (Knowledge Hub, Chunks & Connectors)

## 3. Phase 2 Core Data Invariants
1. **No Direct Publish on Create**: Every newly created document under `/organizations/{orgId}/documents/{documentId}` MUST start in `status: "UPLOADED"` with `activeIndexGeneration: 0`, `stagingIndexGeneration: 0`, `chunkCount: 0`, and `approvedBy: ""`. Direct creation as `PUBLISHED` is denied at Firestore rules.
2. **Strict Department Ownership & Role Separation**:
   - `EMPLOYEE` callers can NEVER create, edit, approve, reject, supersede, archive documents, or write chunks.
   - `ADMIN` callers can ONLY create `JSON_CONNECTOR` documents (`ORG` or `DEPARTMENT` audience) into the `UPLOADED -> PROCESSING -> PENDING_APPROVAL` pipeline; `ADMIN` can NEVER approve/publish, reject, supersede, or archive policies, and can NEVER read `RESTRICTED` documents unless explicitly listed in `allowedUserIds`.
   - ONLY an active `OWNER` whose `ownerDepartmentIds` includes `ownerDepartmentId` can upload departmental policies, approve/publish (`PENDING_APPROVAL -> PUBLISHED`), reject (`PENDING_APPROVAL -> REJECTED`), atomically supersede (`PUBLISHED -> SUPERSEDED`), or archive (`-> ARCHIVED`).
3. **Audience & Lifecycle Gate on Documents and Chunks**:
   - Both `/documents/{documentId}` and `/documents/{documentId}/chunks/{chunkId}` enforce identical audience rules (`ORG`, `DEPARTMENT` matching caller's `departmentId`, `RESTRICTED` matching caller's `uid` in `allowedUserIds`).
   - Unapproved (`UPLOADED`, `PROCESSING`, `PENDING_APPROVAL`, `FAILED`, `REJECTED`), `SUPERSEDED`, and `ARCHIVED` documents and chunks are NEVER readable by employees or retrievable for future RAG search.
4. **Atomic Explicit Supersession**: Marking a predecessor `SUPERSEDED` requires an atomic commit where the replacement document transitions to `PUBLISHED` with matching non-empty `policyKey`, explicit `supersedesId == predecessorId`, and `predecessor.supersededById == newDocId`.
5. **Immutable Generation Chunks**: Chunks are write-once per `indexGeneration` (`update: false`, `delete: false`), bounded to `<= 100` chunks/file, `<= 8000` chars/chunk, and `0` or `768`-dimension numeric vectors.
6. **Connector SSRF & Admin Isolation**: `/organizations/{orgId}/connectors/{connectorId}` is readable/writable strictly by active org `ADMIN`. Server-side `ALLOWLISTED_HTTPS` fetches strictly match `CONNECTOR_ALLOWLIST_URL`, reject redirects (`redirect: "error"`), reject private/loopback/link-local/metadata IPs, enforce 1 MB max response and 5s timeout, and validate payload schema before entering `PENDING_APPROVAL`.
7. **Starter Tier Option A Transparent Boundary**: Under Option A (caller-authenticated Firestore), `firestore.rules` enforces department ownership, schema, and 768-element numeric vector shape, but cannot cryptographically prove that an authenticated Owner's direct Firestore chunk write originated from Gemini's embedding endpoint rather than a custom numeric vector. All cross-org, employee, non-owner-department, and restricted-document bypasses are strictly blocked at Firestore itself.

## 4. Phase 2 Adversarial Payloads
13. **Employee Direct Publish**: Active `EMPLOYEE` attempts to create `/organizations/{orgId}/documents/{docId}` with `status: "PUBLISHED"` -> `PERMISSION_DENIED`.
14. **Admin Direct Policy Approval**: Active `ADMIN` attempts to update a `PENDING_APPROVAL` document to `status: "PUBLISHED"` -> `PERMISSION_DENIED`.
15. **Cross-Department Owner Hijack**: HR Owner (`ownerDepartmentIds: ["dept_hr"]`) attempts to upload or approve a document with `ownerDepartmentId: "dept_it"` -> `PERMISSION_DENIED`.
16. **Restricted Chunk Scraping**: Employee or Admin not in `allowedUserIds` attempts to `get` or `list` `/organizations/{orgId}/documents/{restrictedDoc}/chunks` -> `PERMISSION_DENIED`.
17. **Unpublished Draft Leak**: Active `EMPLOYEE` attempts to read a `PENDING_APPROVAL` or `REJECTED` ORG-audience document or its chunks -> `PERMISSION_DENIED`.
18. **Unauthenticated Direct Firestore Probe**: Unauthenticated HTTP request to `/organizations/{orgId}/documents/{docId}`, `/chunks/{chunkId}`, or `/connectors/{connectorId}` -> `403 PERMISSION_DENIED`.
19. **Connector SSRF Injection**: Admin calls `POST /api/connectors/import` targeting `http://169.254.169.254/latest/meta-data/` or an arbitrary non-allowlisted HTTPS domain -> `400 SSRF_BLOCKED`.
20. **Silent Supersession Without Replacement**: Owner attempts to set a `PUBLISHED` doc to `SUPERSEDED` without an atomic replacement `PUBLISHED` doc referencing `supersedesId` and matching `policyKey` -> `PERMISSION_DENIED`.

---

# Z-Brain Phases 3–5 Security Specification (Q&A, Escalations, Saved Answers & Scoped Insights)

## 5. Phases 3–5 Core Data Invariants
1. **Strict Grounded Q&A Pre-Retrieval Gate**: `POST /api/ask` ONLY retrieves chunks belonging to `PUBLISHED`, currently applicable (`effectiveFrom <= today <= effectiveTo`), audience-permitted documents for the verified caller. Citations are strictly mapped to permitted chunk IDs retrieved during that request.
2. **Department-Scoped Escalation Authority**:
   - Any active member may open an escalation in `status: "OPEN"` (`requesterUid == request.auth.uid`).
   - Only `ADMIN` may route (`targetDepartmentId` / `assignedOwnerUid`) active escalations without modifying answers or publishing Q&A.
   - Only an active `OWNER` assigned to `targetDepartmentId` may claim, ask clarification, reject, or resolve an escalation (including optionally publishing an `APPROVED_QA` knowledge document in that same department).
   - Only the original `requesterUid` may reply when status is `NEEDS_CLARIFICATION`.
3. **Private Saved Answers**: `/organizations/{orgId}/savedAnswers/{savedId}` is strictly isolated to `uid == request.auth.uid`. Cross-user reads, listings, or writes are denied at Firestore rules, and freshness verification never leaks replacement document details unless the caller is permitted to access that replacement.
4. **Scoped Insights**: `qaLogs` contain zero confidential document chunk text; `OWNER` insights strictly aggregate owned departments only; `ADMIN` insights aggregate org-wide status counts without exposing `RESTRICTED` documents.

## 6. Phases 3–5 Adversarial Payloads
21. **Escalation Self-Resolution by Requester**: Employee attempts to update own escalation directly to `status: "RESOLVED"` -> `PERMISSION_DENIED`.
22. **Admin Resolution Bypass**: Active `ADMIN` attempts to set `resolutionAnswer` or `status: "RESOLVED"` on an escalation -> `PERMISSION_DENIED`.
23. **Cross-Department Owner Resolution**: IT Owner attempts to resolve or publish `APPROVED_QA` for an HR escalation -> `PERMISSION_DENIED`.
24. **Cross-User Saved Answer Scraping**: Employee B attempts to `get` or `list` Employee A's `savedAnswers` -> `PERMISSION_DENIED`.
25. **Unauthenticated Probe on Phase 3–5 Collections**: Unauthenticated HTTP GET/LIST/WRITE on `qaLogs`, `escalations`, or `savedAnswers` -> `403 PERMISSION_DENIED`.


