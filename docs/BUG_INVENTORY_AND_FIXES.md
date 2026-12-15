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
- Historical `doc_0d0a32c4cd6a4671` permission failure occurred prior to updated rules deployments; latest `firestore.rules` passed `eslint.config.js` security rule checks and deployed cleanly.
