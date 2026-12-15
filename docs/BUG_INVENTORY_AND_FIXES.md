# Z-Brain — Bug Inventory and Verified Fixes

## 1. Future-Effective Policy v2 Scheduling & Replacement Conflicts

- **Symptom:** Approving a replacement document (`v2`) with a future `effectiveFrom` date failed with `400 FUTURE_SUPERSESSION_BLOCKED`, preventing Knowledge Owners from approving upcoming policy updates ahead of time. Additionally, nothing stopped parallel competing drafts from targeting the same `supersedesId`.
- **Root Cause:** `approveAndPublishDocument` (`server/services/documentService.ts`) rejected `doc.effectiveFrom > today` instead of keeping the active predecessor `PUBLISHED` until the scheduled cutover date, and `firestore.rules` required `prevAfter.status == 'SUPERSEDED'` during replacement publication.
- **Fix Implemented:**
  - Removed the `FUTURE_SUPERSESSION_BLOCKED` rejection in `approveAndPublishDocument` (`server/services/documentService.ts`); `v2` publishes as `PUBLISHED` (`activeIndexGeneration > 0`) while `v1` stays `PUBLISHED` and active until `v2.effectiveFrom`.
  - Added `validateNoConflictingReplacement` across upload, metadata update, and approval (`409 CONFLICTING_REPLACEMENT`).
  - Added dynamic retrieval exclusion in `getPublishedRetrievableDocuments` and persistent `SUPERSEDED` reconciliation (`reconcileDuePublishedReplacements`) once `effectiveFrom <= today`, plus scheduled-replacement freshness detection in `savedInsightsService.ts`.
  - Updated `isValidAtomicReplacementPublish` in `firestore.rules`, validated with `npm run lint:rules`, and deployed via `fax.DeployRules`.
  - Updated `KnowledgeHubView.tsx` to display `Scheduled (YYYY-MM-DD)` for approved future-effective documents and clear scheduled confirmation banners.

## 2. Password-Protected Upload Classification

- **Symptom:** Encrypted or password-protected PDF, DOCX, and XLSX uploads were misreported as generic corruption errors (`CORRUPT_PDF`, `CORRUPT_DOCX`, `CORRUPT_XLSX`).
- **Root Cause:** Parser `catch` blocks did not inspect error signatures for password/encryption indicators.
- **Fix Implemented:** Added `isPasswordProtectedError` in `server/services/documentParser.ts` returning `422 PASSWORD_PROTECTED` with plain-language remediation text, reflected in `getFriendlyErrorExplanation` inside `src/components/KnowledgeHubView.tsx`.

## 3. Stalled/Misleading UI Progress Timers & Modal Ergonomics

- **Symptom:** `KnowledgeHubView.tsx` used fixed `350ms` and `1100ms` timers (`stageTimer1`, `stageTimer2`) that advanced step badges even if the upload API call was slow, and modals lacked consistent `Escape` dismissal.
- **Root Cause:** UI state depended on synthetic timeouts rather than actual request in-flight status.
- **Fix Implemented:** Removed fabricated `window.setTimeout` progress timers in `handleUploadSubmit` and `handleResumeSubmit`, added keyboard `Escape` dismissal guarded by in-flight locks, and expanded user-friendly error messages.

## 4. Citation `contentHash` Missing on Saved Answers & Conflict/Math Q&A Gaps

- **Symptom:** `AskZBrainView.tsx` saved `contentHash: ''` into `savedAnswers`, `qaService.ts` had no explicit untrusted-content prompt delimiters or numeric column aggregation summary for XLSX sheets, and conflicting active sources were not surfaced distinctly.
- **Root Cause:** `QaCitation` omitted `contentHash`, `AskResponse` lacked `reliabilityStatus`, and `defaultGenerateGroundedAnswer` passed raw chunks directly.
- **Fix Implemented:**
  - Extended `shared/types.ts` (`QaCitation.contentHash`, `AskResponse.reliabilityStatus`).
  - Added `computeStructuredNumericFacts`, `<untrusted_document_content>` boundary wrappers, and `CONFLICTING`/`PARTIAL` classification in `server/services/qaService.ts`.
  - Updated `AskZBrainView.tsx` to persist `c.contentHash || ''`, display conflict/partial callout banners with quick clarification escalation, and provide a Retry button on transient failures.

## 5. Escalation Duplicate Guard, Repeated Gaps, Turnaround Analytics & Connector Query Guard

- **Symptom:** Repeated submissions of the same unanswered question created duplicate open escalation tickets; Insights did not track average resolution turnaround time or aggregated repeated gap topics; `validateAllowlistedConnectorUrl` checked origin/pathname without verifying query parameters.
- **Root Cause:** Missing deduplication check in `createEscalation`, missing aggregation in `getScopedInsights`, and missing `allowParsed.search` comparison in `connectorService.ts`.
- **Fix Implemented:** Added `409 DUPLICATE_ESCALATION` check in `server/services/escalationService.ts`, `resolvedAvgHours` and `repeatedGaps` in `server/services/savedInsightsService.ts` + `src/components/InsightsView.tsx`, and query-parameter equality verification in `server/services/connectorService.ts`.

## 6. Dedicated Employee Onboarding View

- **Symptom:** Selecting Onboarding / Knowledge Library rendered only the generic document table without an onboarding orientation summary or starter prompts.
- **Fix Implemented:** Created `src/components/OnboardingLibraryView.tsx` and wired it into `src/components/WorkspaceShell.tsx` with org-wide handbooks, department starting guides derived from live permitted documents, saved/request activity counts, and one-click Ask Z-Brain launcher prompts.

## 7. Historical Browser Console Observations (External)

- `TypeError: Cannot set property fetch of #<Window> which has only a getter` originated from third-party browser extension script `chrome-extension://eppiocemhmnlbhjplcgkofciiegomcon/libs/requests.js` outside Z-Brain.
- Historical `doc_0d0a32c4cd6a4671` permission failure occurred prior to the `1,000`-expression rule fix below.

## 8. Firestore `UPDATE` `403 PERMISSION_DENIED` (1,000-Expression Evaluation Limit)

- **Symptom:** Knowledge Hub uploads, processing transitions (`UPLOADED -> PROCESSING -> PENDING_APPROVAL`), recovery/cancel updates, and Admin `JSON_CONNECTOR` imports (`POST /api/connectors/import`) intermittently/persistently failed on Cloud Firestore with `403 PERMISSION_DENIED`.
- **Root Cause:** Local Firestore Emulator diagnostics (`firestore-debug.log`) revealed that `allow update` on `/organizations/{orgId}/documents/{documentId}` re-evaluated the full 34-key `isValidDocument()` validator plus all 6 `canUpdateOrgDocument()` action branches, exceeding Firestore's hard **1,000-expression evaluation limit** per request (`Unable to evaluate the expression as the maximum of 1000 expressions to evaluate has been reached`).
- **Fix Implemented:**
  - Replaced full-doc re-validation on `update` in `firestore.rules` with `isValidDocumentUpdateInvariants(incoming())` (validating mutable invariants while preserving immutable anchor checks in `isValidOrgDocumentUpdateBase`) and guarded each `canUpdateOrgDocument()` branch by `oldDoc.status`/`newDoc.status` short-circuiting.
  - Verified with `npm run lint:rules`, `tests/firestore.rules.test.ts` (`13/13`), local Firestore Emulator (`29/29` transitions and adversarial denials), and deployed to Cloud Firestore database `ai-studio-a2cc949d-9e25-4f6c-b902-3f59b5d31985` via Firebase CLI (`firebase.json`, `.firebaserc`).

## 9. Multi-Section `gemini-embedding-2` Batch Mismatch (`EMBEDDING_COUNT_MISMATCH`)

- **Symptom:** Multi-section (`>= 2` chunks) `DOCX`, `XLSX`, and `Employee Handbook PDF` documents failed with `EMBEDDING_COUNT_MISMATCH`: `Expected 2 embeddings from gemini-embedding-2, received 1.`
- **Root Cause:** Passing a raw `string[]` (`contents: batch`) to `@google/genai`'s `ai.models.embedContent` caused `gemini-embedding-2` to treat multiple strings as parts of a single `Content` item returning 1 aggregate vector.
- **Fix Implemented:** Updated `server/services/embeddingService.ts` to map each chunk string to `{ role: 'user', parts: [{ text }] }` so `gemini-embedding-2` returns one 768-dimensional vector per chunk. Verified live with `[1, 2, 3]` chunks and end-to-end browser ingestion/recovery of `DOCX`, `XLSX`, and `Employee Handbook PDF`.

## 10. Ask Z-Brain `/chunks` QAP Query Denial, Saved Answers QAP Query & Auth Redirect Fallback

- **Symptom:** Live `POST /api/ask` queries failed against deployed rules with `403/422` on `QUERY .../chunks`; cross-department Saved Answers freshness checks and cross-department Admin connector imports violated Firestore QAP `list` filters; Windows diagnostic logging wrote to POSIX `/tmp`; popup-blocked environments prevented Google OAuth completion.
- **Root Cause:** `qaService.ts` queried `/chunks` with only `indexGeneration` without `orgId` and `documentId` equality filters required by `/chunks` `allow list`; `savedInsightsService.ts` and `documentService.ts` used un-scoped queries; `firestoreRest.ts` hardcoded `/tmp`; `firebase.ts` had no `signInWithRedirect` fallback on `auth/popup-blocked`.
- **Fix Implemented:**
  - Added `orgId` + `documentId` filters to `/chunks` query in `server/services/qaService.ts` (plus regression assertion in `tests/phase6.qa_and_security.test.ts`).
  - Scoped `savedInsightsService.ts` via `listPermittedDocuments`, added `sourceType: JSON_CONNECTOR` filter, padded 1-char titles, handled 404 in `getDocumentRecoveryStatus`, bounded chunk batch concurrency, and used `os.tmpdir()` in `server/firestoreRest.ts`.
  - Added `signInWithRedirect` + `completeGoogleRedirectSignIn` fallback in `src/lib/firebase.ts` and `src/App.tsx`.
  - Added `Archive` action on `FAILED` documents in `KnowledgeHubView.tsx`, clickable Source Viewer links in `OnboardingLibraryView.tsx`, and department fallback in `EscalationsView.tsx`.

## 11. Independent QA Audit — Saved Answers Revocation Leak & Employee Supersession Misclassification (P0)

- **Symptom:** (1) When `freshness === 'ACCESS_REVOKED'`, `listSavedAnswersWithFreshness` returned full `answerText` and `citations` excerpts and `SavedAnswersView.tsx` rendered them; (2) When an `ORG` policy was immediately superseded (`SUPERSEDED`) or archived (`ARCHIVED`), Employees received HTTP `403` from Firestore rules on `loadDoc(citation.documentId)` and falsely saw `ACCESS_REVOKED` instead of `SUPERSEDED` + replacement link.
- **Root Cause:** `evaluateCitationFreshness` checked `!liveDoc` before checking `publishedBySupersedesId`, and `listSavedAnswersWithFreshness` / `SavedAnswersView.tsx` did not redact/hide content on `ACCESS_REVOKED`.
- **Fix Implemented:** Updated `server/services/savedInsightsService.ts` to check `publishedBySupersedesId` before returning `ACCESS_REVOKED`, redact `answerText`/`citations` server-side on `ACCESS_REVOKED`, and updated `src/components/SavedAnswersView.tsx` to hide content when revoked. Verified in `tests/phase7.qa_certification.test.ts`.

## 12. Independent QA Audit — Tamil Tokenizer, Prompt Breakout Escaping, Parser & SSRF Hardening (P1/P2)

- **Symptom:** `tokenizeQuery` stripped non-ASCII/Tamil characters; document titles/locators sat outside `<untrusted_document_content>` tags; malformed Gemini JSON aborted without retry; transient embedding outages failed hard; OLE2 encrypted DOCX/XLSX were reported as corrupt; `sanitizePlainText` stripped `< 10` math comparisons; XLSX banner/duplicate headers & 8,000-char slicing could lose data; SSRF missed `fe80::/10` (`fe80`–`febf`) and empty allowlist query strings; Admin `View` button triggered 403 on unpublished drafts.
- **Fix Implemented:**
  - `server/services/qaService.ts`: Unicode `\p{L}\p{N}` tokenizer, full `<untrusted_document_content>` metadata wrapping + tag escaping, Zod response schema + 1x malformed-JSON retry, keyword-only degraded fallback on retryable embedding errors, and tightened verbatim-number prompt Rule 2.
  - `server/services/documentParser.ts`: OLE2 `EncryptedPackage` detection (`422 PASSWORD_PROTECTED`), HTML-only tag stripping, banner-row header detection + duplicate header disambiguation + dynamic XLSX chunk flush.
  - `server/services/connectorService.ts`: Full `fe80::/10` IPv6 link-local block + unconditional `reqParsed.search !== allowParsed.search`.
  - `server/services/documentService.ts`, `escalationService.ts`, `api.ts`, `apiClient.ts`, `EscalationsView.tsx`: Deterministic `doc_qa_<id>` idempotency, `RESTRICTED` `APPROVED_QA` audience, and mode-switch state reset.
  - `KnowledgeHubView.tsx`, `PeopleDepartmentsView.tsx`, `server.ts`: `canMemberReadChunks` `View` gating, `5 MB` client check, fresh `progressDoc` reload, self-edit session refresh, and `X-Frame-Options: DENY`.
  - Restored `package-lock.json` (`npm i --package-lock-only --legacy-peer-deps`) for reproducible npm installs and `npm audit`.
