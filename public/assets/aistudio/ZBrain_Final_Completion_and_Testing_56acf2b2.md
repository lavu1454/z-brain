# Z-BRAIN — FINAL APPLICATION COMPLETION, CRITICAL BUG RESOLUTION AND COMPREHENSIVE END-TO-END QUALITY ASSURANCE

## 1. Your responsibility
Act as a senior full-stack engineer, architect, database engineer, AI engineer, security engineer, QA automation engineer and UI/UX specialist. Complete the existing Z-Brain application before December 15, 2026, 1:00 PM IST. Phases 1–5 are reportedly implemented but live browser testing still fails. Inspect, reproduce, diagnose, fix, test and retest; do not merely produce reports. Continue through Phase 6 without separate approval except for necessary authentication, destructive operations, architectural migration or external permissions. Prioritise working functionality.

## 2. Original problem statement
Organisations store valuable business information across PDFs, Excel sheets, company policies, training materials, emails and internal management systems. Employees often struggle to locate relevant information quickly and depend on colleagues or management for answers to routine questions. This reduces productivity, delays decision-making and complicates employee onboarding. Organisations need a secure and centralised approach to accessing internal knowledge, retrieving relevant information and obtaining accurate answers based on authorised company resources.

## 3. Product objective
Z-Brain is a self-improving, evidence-backed business knowledge assistant: Find. Verify. Act. Learn. Deliver interconnected centralised Knowledge Hub, multi-format retrieval, citations, RBAC, policy version intelligence, actionable guidance, Escalate Learn and Reuse, Knowledge Gap Intelligence, Saved Answer Impact Tracking, onboarding and structured connectors.

## 4. Critical existing bug — release blocker
Actual error: **Permission denied while updating the document record. Only an active member with the required role and department authority can perform this action.** Uploads are slow, records stall in UPLOADED/PROCESSING, original bytes disappear, resume and archive fail, and built-in samples cannot reliably complete ingestion. Prior in-memory tests passed despite live failures. The HR owner membership was confirmed active, OWNER, with matching department and ownerDepartmentIds. Do not ask for repeated role changes or additional permissions. Verify the current caller and selected department for each failing operation.

## 5. Inspect before changing
Create a recoverable checkpoint. Inspect repository, dependencies, deployed Firestore rules and database configuration, authentication, membership, shared authorization, ingestion, REST serialization, Gemini retries, API endpoints, frontend request handling, lifecycle and existing tests. Create a requirement traceability matrix. Identify incomplete or inconsistent functionality; preserve working modules.

## 6. Freeze three-role authorization
- **Administrator:** organisation, departments, invitations, activation, roles, owner authority, connectors, unassigned request routing, aggregate analytics, authorised reading, questions, saved answers and requests. No implicit confidential access or departmental policy approval. Route connector imports to authorised owners for review.
- **Knowledge Owner:** assigned departments only: upload, process, resume, retry, cancel, review, edit permitted metadata, approve, publish, reject, replace, archive, history, resolve requests, clarification, approved Q&A and departmental analytics. Also authorised reading, questions and saved answers. No extra administrator permission for permitted operations.
- **Employee:** authorised published knowledge, questions, citations, guidance, escalation, clarification, personal requests, saved answers, feedback and onboarding. No document mutation or publication.

Align invitations, membership, shared/authorization.ts, frontend, Express, services, Firestore rules, retrieval, source viewer, escalation, saved answers, analytics and connectors. Use consistent identifiers and status enums. No new roles or per-action permission complexity.

## 7. Resolve Knowledge Hub permission failures
Trace actual authenticated Firestore COMMIT: path, caller, old/new document, field masks, serialization, timestamps, immutable fields, generations, lifecycle, schema, rule limits, atomicity, audit writes, legacy records and deployed rules/database. Identify exact failing condition before fixing; no speculative repeated patches. Use actual rules with @firebase/rules-unit-testing and emulator if possible; investigate compatible Java installation. If unavailable, use a narrowly scoped authenticated diagnostic via existing browser session. Never expose tokens or credentials. Unauthenticated 403 probes and in-memory tests do not prove authorised operations work.

If current caller-authenticated REST cannot be stabilised, evaluate trusted backend database access while preserving Firebase Auth and UI. Verify credentials, runtime, durable persistence, migration, cost and security first. No billing, open rules, admin workaround, ephemeral storage or destructive migration without approval.

## 8. Document ingestion and performance
Verify actual workflow: selection → validation → record creation → processing → extraction → chunking → embeddings → index validation → pending approval → owner approval → published → authorised retrieval. Support PDF, DOCX, XLSX, EML, TXT, JSON and approved Q&A. Test actual built-in samples.

Validate unsupported, corrupt, empty, oversized, duplicate, scanned/OCR-required, password-protected files, malformed spreadsheets/JSON and processing limits. Do not silently truncate. Preserve PDF pages, DOCX headings, spreadsheet sheets/headers/rows/columns/typed values, email sender/subject/date/body, TXT sections/lines and JSON source IDs. Never execute macros, scripts or embedded instructions.

Measure validation, database writes, parsing, chunking, embedding, persistence and total latency. Optimise duplicate detection, bounded concurrency and embedding batches within real quotas. Use bounded backoff for 429/503/network failures; do not endlessly retry permanent authorization failures. Show real progress, not fabricated percentages.

Handle interrupted requests, refresh, restarts, stale locks, missing bytes, partial chunks, failed embeddings and duplicate retries. Reach pending approval or actionable failure. Reselect original file and verify identity when bytes are lost; recover same ID. Use idempotency, generations and concurrency controls; prevent stale attempts overwriting newer results. Never publish partial data. Recover or safely retire stranded HR v1/v2 without fake content; test a fresh sample separately.

## 9. Document lifecycle
- UPLOADED: view, resume, cancel.
- PROCESSING: progress, recovery when genuinely stalled.
- PENDING_APPROVAL: view, edit, approve/publish, reject.
- PUBLISHED: view, edit, upload new version, archive, history.
- FAILED: error, retry/cancel.
- REJECTED: reason, authorised correction/resubmission.
- SUPERSEDED/ARCHIVED: authorised view/history.

Never archive v1 before replacing it. Keep v1 applicable until approved v2 becomes effective. Failed/rejected/future v2 must not prematurely supersede v1. Implement future-effective reconciliation, prevent conflicting replacements, preserve version relationships. Archive excludes current retrieval but retains history. Preserve audit integrity; reconcile separated audit writes reliably.

## 10. Ask Z-Brain
Authenticated question → authorised scope → retrieve applicable sources → rank evidence → reliability checks → grounded generation → citation validation → answer/next steps. Use verified Gemini models and embedding dimensions; test supported fallbacks. Exclude unapproved, failed, rejected, archived, superseded, expired, future-effective, restricted and cross-org sources. Authorize before sending content to AI and recheck before returning citations or source viewer. Treat documents as untrusted data.

Provide direct answer, supporting evidence, inline citations, title, page/section/sheet/row/record, version and supported next steps. Never invent policies, amounts, deadlines or procedures. Distinguish supported, partial, conflicting, clarification-needed, insufficient evidence and temporary AI failure. Outages are not knowledge gaps. Use deterministic spreadsheet calculations where applicable; verify units, currency and totals.

## 11. Reliability and conflict intelligence
Check approval, effective/expiry dates, explicit supersession, authority and conflicts. Newest is not automatically authoritative. If precedence is unclear, explain conflict and offer escalation. Do not equate similarity scores with factual accuracy. Source viewer must highlight actual supporting passage.

## 12. Escalate, Learn and Reuse
Verify employee question → insufficient evidence/conflict → escalation → routing → owner review → clarification if needed → employee response → resolution → approved reusable Q&A → indexing → future authorised employee answer. Support creation, department identification, admin routing, assignment, permitted claiming, clarification, resolution, rejection reason, tracking and duplicate handling. Provide unassigned queue. Owner explicitly approves answer and audience. Preserve question, answer, owner, department, approval time, references, audience, applicability and version. Never automatically publish AI guesses or private employee information. Test retrieval by a different authorised employee.

## 13. Saved answers and impact tracking
Save/remove personal answers, persist across sessions, track source IDs/versions. Detect applicable, updated, superseded, archived, expired and revoked access. Show freshness and revalidation/reask option. Never expose restricted historical content or silently rewrite saved answers.

## 14. Knowledge Gap Intelligence
Use real persisted events, not fabricated analytics. Admin: aggregate coverage, escalation trends, unresolved gaps, departmental statistics, resolution performance. Owner: assigned department gaps, repeated unanswered questions, pending/resolved requests, approved Q&A, document coverage. Employee: personal requests, saves and activity. Protect confidential questions and sources; handle empty data and update after real activity.

## 15. Onboarding
Verify or implement lightweight department-specific starting resources, organisation policies, training, FAQ, suggested questions, authorised document links and Ask Z-Brain integration. Use actual published knowledge; do not invent company tasks.

## 16. Connectors
Verify structured JSON connector configuration, imports, invalid responses, source IDs, sync timestamps, deduplication, department/audience, owner review/publication and employee retrieval. External endpoints require allowlisting, HTTPS, timeouts, size limits and SSRF protection including private-network/metadata endpoints. Label synthetic fixtures; do not claim real Gmail/Outlook/ERP integrations unless implemented and tested.

## 17. Application-wide bug audit
Inspect every page, button, form, menu, dialog and API. Fix broken actions/links/navigation, missing handlers, role mismatches, defaults, empty pages, infinite loading, exceptions, duplicate submissions, stale data, invalid transitions, refresh, validation, races, misleading success, API errors, empty states, persistence, naming, citations, orphan records and dead ends. Every visible action must work or clearly state unavailable; no fake placeholders.

## 18. UI/UX
Preserve professional navy/white/slate/teal identity. Clean, responsive, accessible, consistent role-specific navigation. Avoid clutter and jargon. Use progressive disclosure, meaningful loading, duplicate-submit prevention, clear confirmation and actionable errors. Dialogs safely close; preserve recoverable form data. No raw stack traces or Firestore errors for users; provide safe diagnostic IDs.

## 19. Comprehensive testing — execute, do not merely describe

| Category | Required coverage |
|---|---|
| Unit | Authorization, validation, parsers, metadata, lifecycle, versions, applicability, deduplication, chunking, citations, arithmetic, escalation, freshness, analytics |
| Integration | Auth/Express/Firestore; upload/extraction/embeddings/index; approval/retrieval; AI/citations/viewer; escalation/queues/Q&A; versioning/saves; analytics; connectors |
| End-to-end | Real authenticated browser journeys using Playwright or supported framework; representative roles; no auth weakening |
| Regression | Entire suite including X-Firebase-Auth gateway, bootstrap, invitations, department assignment, upload/update/publish/archive/replace, retrieval, escalation, saves |
| Functional | Every feature against original requirements |
| Negative | Invalid/unverified/disabled/uninvited users, invalid files/fields, duplicates, unauthorised actions, missing docs, unsupported questions, bad connectors, expired sessions, API failures, invalid transitions |
| Security | Auth bypass, privilege escalation, cross-org/dept, direct Firestore, restricted retrieval/citations/updates/requests/saves, injection, XSS, document prompt injection, secrets, SSRF, dependencies; actual authenticated rules tests |
| Performance | Startup, login, hub load, upload, parsing, embeddings, Q&A, viewer, dashboards; measured timings, bounded prototype workload |
| Recovery | Network interruption, restart, refresh during processing, Gemini 429/503, Firestore failure, partial writes, repeated submissions, stale locks |
| Compatibility | Chrome/Edge priority; Firefox/WebKit where available; desktop/tablet/mobile. Distinguish viewport simulation from actual browser tests |
| Usability | Admin invitation, owner upload/publish, employee question/citation/escalation, owner resolution, second employee retrieval; clicks, labels, dead ends; distinguish human from automated tests |
| Accessibility | Keyboard, focus, labels, dialogs, contrast, screen-reader semantics, error announcements, responsive controls |
| Integrity/concurrency | No duplicate records/approvals/escalations, orphan active chunks, invalid generations, inconsistent versions, premature supersession, cross-user corruption; concurrent operations |
| AI quality | At least 20 manually verified synthetic questions subject to quotas: direct, multi-source, numeric, procedure, outdated, conflict, missing, restricted, injection, approved Q&A; evaluate correctness, citations, refusal, applicability, permissions, arithmetic |
| Smoke/sanity | Focused checks after corrections; full regression and production build at end |
| Acceptance | Original business requirements and golden scenario |

Keep Gemini keys server-side. Use synthetic data only for free-tier AI tests. Do not exhaust quotas or fabricate accuracy/test results.

## 20. Mandatory golden end-to-end scenario
1. Admin signs in, verifies organisation, departments, HR owner and employee membership.
2. Owner downloads actual built-in HR Leave Policy v1, uploads via real Knowledge Hub, completes processing, opens extracted content, approves/publishes, refreshes and verifies persistence.
3. Employee asks known policy question, checks answer against actual policy, opens citation, saves answer, asks genuinely absent question, verifies abstention and escalates.
4. Admin or authorised routing sends request to correct HR owner.
5. Owner resolves with clearly labelled synthetic approved answer, publishes Approved Q&A, verifies indexing.
6. Another authorised employee asks same question and receives newly approved answer with valid citation.
7. Owner uploads v2 using Upload New Version; v1 stays applicable while pending; approve applicable v2; verify supersession and correct subsequent answer; saved answer detects update.
8. Verify actual analytics, onboarding, denied unauthorised mutation/retrieval and persistence after refresh.

Do not declare full success if any steps are unexecuted; identify them explicitly.

## 21. Bug fixing and retesting
For each defect: reproduce, record expected/actual, identify root cause, classify severity, implement smallest reliable correction, add regression test, rerun failing and related tests, check regressions.
- P0: authentication, authorization, ingestion, integrity, leakage and core blockers.
- P1: answers, citations, escalation, Q&A, versioning and required functionality.
- P2: performance, usability, compatibility, secondary functionality.
- P3: cosmetics.
Complete P0/P1 first. Do not repeatedly patch without new evidence.

## 22. Technology and cost
Preserve React, Vite, TypeScript, Express, Firebase Auth, Firestore, verified Gemini models and parsers where possible. Free-tier/open-source only; no billing, mandatory paid APIs, secret exposure, unnecessary Firebase recreation, data reset, mock substitution or heavyweight dependencies. Label synthetic data.

## 23. Final release deliverables
- Working interconnected application and stable recoverable checkpoint.
- Bug report: ID, severity, root cause, modified files, fix and verification.
- Requirement traceability matrix.
- Test report: category, executed/passed/failed/skipped counts, environment, evidence, limitations. Separate real authenticated browser, live Firestore, emulator, in-memory, unit, static, manual and unexecuted tests.
- Measured performance report and security report with risks/restrictions.
- Simple role-specific user guide.
- Verified synthetic samples, demo questions and signature innovation walkthrough.
- Deployment/startup/configuration, backup and recovery instructions.

## 24. Release acceptance
Authentication and all roles work; actual sample upload/publish succeeds; recurring permission error resolved; processing recoverable; authorised grounded answers and accurate citations; unsupported answers abstain; escalation and approved Q&A retrieval work; versioning and saved freshness work; real analytics, onboarding and supported connectors work; security boundaries intact; production build and relevant tests pass; no known P0/P1 blockers.

Do not claim bug-free software. If environment prevents a test, identify exact blocker and shortest necessary manual verification. Never report unexecuted tests as passed or local build as live deployment. Do not stop at a plan or implementation summary. Inspect, implement, execute, diagnose, correct, retest and complete Phase 6 now.
