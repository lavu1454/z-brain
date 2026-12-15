# Z-Brain — Final Independent Quality Assurance & Security Audit Report

**Audit Date:** 2026-12-15  
**Repository / Branch:** `lavu1454/z-brain` (`feature/zbrain-enhancements`, `main` untouched)  
**Target Firebase Database:** `skillful-gearing-6c43l` / `ai-studio-a2cc949d-9e25-4f6c-b902-3f59b5d31985`

---

## 1. Executive Summary

An independent code, security, dependency, Firestore rules, AI evaluation, and live multi-role browser audit was executed beyond the original 45 automated unit tests. The audit uncovered and resolved **multiple release-blocking P0 and P1 defects** that had escaped earlier mocked tests:

1. **P0 — Saved Answers Leaking Revoked Source Content (`savedInsightsService.ts`, `SavedAnswersView.tsx`)**: Previously returned and rendered full `answerText` and `citations[].excerpt` even when `freshness === 'ACCESS_REVOKED'`. Fixed server-side redaction (`citations: []`, redacted `answerText`) and UI hiding.
2. **P0 — Saved Answers Misclassifying `SUPERSEDED` as `ACCESS_REVOKED` for Employees (`savedInsightsService.ts`)**: Firestore rules deny `EMPLOYEE` reads on `SUPERSEDED` docs, causing `evaluateCitationFreshness` to return `ACCESS_REVOKED` before checking `publishedBySupersedesId`. Fixed ordering so Employees accurately see `SUPERSEDED` and the replacement document link.
3. **P0 — Live Firestore `UPDATE` `403 PERMISSION_DENIED` (1,000-Expression Cap in `firestore.rules`)**: Diagnosed via local Firestore Emulator (`firestore-debug.log`), fixed with `isValidDocumentUpdateInvariants` and status-guarded `canUpdateOrgDocument()`, verified with `29/29` lifecycle + `10/10` adversarial RBAC emulator checks, and deployed to `ai-studio-a2cc949d-9e25-4f6c-b902-3f59b5d31985`.
4. **P0 — Multi-Section `gemini-embedding-2` Batch Mismatch (`embeddingService.ts`)**: Raw `string[]` inputs returned 1 aggregate embedding for multi-chunk files (`DOCX`, `XLSX`, `Handbook PDF`). Fixed by mapping chunks to `Content[]` (`{ role: 'user', parts: [{ text }] }`).
5. **P0 — Ask Z-Brain `/chunks` QAP Query Failure (`qaService.ts`)**: Missing `orgId` and `documentId` equality filters triggered Firestore QAP 403 rejections on live `POST /api/ask`.
6. **P1/P2 Fixes**: Unicode/Tamil `tokenizeQuery`, full `<untrusted_document_content>` prompt-breakout escaping, Zod schema + 1x malformed-JSON retry, keyword-only degraded fallback on transient embedding outages, OLE2 encrypted OOXML (`422 PASSWORD_PROTECTED`), Excel banner-row/duplicate-header/no-truncation handling, HTML-only `<...>` stripping, IPv6 `fe80::/10` + strict search SSRF checks, deterministic/idempotent `doc_qa_<id>` + `RESTRICTED` `APPROVED_QA` support, `X-Frame-Options: DENY`, `canMemberReadChunks` UI `View` gating, `5 MB` client pre-check, self-edit session refresh, and reproducible `package-lock.json`.

---

## 2. Independent Security & Dependency Findings

- **Authentication & RBAC**: Verified at Express middleware (`firebase-admin/auth` `verifyIdToken` + `email_verified === true` + fresh Firestore membership load on every call) and mirrored in `firestore.rules`. Zero `firebase-admin/firestore` DB bypasses exist.
- **XSS & Secrets**: Zero `dangerouslySetInnerHTML`, `innerHTML`, `eval`, or `new Function` sinks in `server/`, `src/`, or `shared/`. Zero API keys or tokens in `dist/` or tracked git files (`.env` gitignored).
- **SSRF**: `validateAllowlistedConnectorUrl` pins `CONNECTOR_ALLOWLIST_URL` origin/pathname/query string, requires HTTPS, blocks private/loopback/metadata IPs (updated to full `fe80::/10` IPv6 link-local), disables redirects, and caps size/timeout.
- **Dependencies (`npm audit` via restored `package-lock.json`)**: `696` audited packages — `0` critical, `2` high (`exceljs` / `unzipper`), `6` moderate (`archiver`, `archiver-utils`, `glob`, `rimraf`, `uuid`, `zip-stream`). Remediation requires a breaking downgrade to `exceljs@1.7.0` and was intentionally not applied; Z-Brain calls `exceljs.xlsx.load(buffer)` in-memory without writing extracted zip paths to disk.

---

## 3. Known Remaining Limitations

1. **Public Web Deployment**: The production bundle (`dist/`) compiles cleanly and Firestore rules are deployed, but the Express + Vite server currently runs locally on `http://localhost:3000`; public hosting is pending.
2. **Deferred Master-Spec Modules**: Notifications (`GET /api/notifications`) and Answer Helpful/Unhelpful Feedback (`POST /api/feedback`) are omitted from this prototype.
3. **AI Quality Observations (Live `gemini-3.5-flash-lite`)**: On a 14-scenario live Gemini evaluation, `10/14` matched strict automated assertions (`11/14` factually accurate); `gemini-3.5-flash-lite` occasionally summarized a `$1,500 USD` condition as `"the specified limit"` (prompt Rule 2 tightened afterward) and classified a seasonal `$350` addendum vs `$475` policy as `SUPPORTED` rather than `CONFLICTING`.
4. **Post-Fix Browser Subagent Quota Limit**: Live authenticated 3-role browser E2E (`lavu09c@gmail.com`, `kee8165.001@gmail.com`, `lavs09c@gmail.com` + `375x812` mobile) completed cleanly before the P0/P1/P2 audit batch; a final exploratory browser re-check hit the browser subagent's `flash` `429` quota limit, so the P0 Saved-Answers revocation/superseded fixes were verified via `phase7.qa_certification.test.ts` and `test_rbac_isolation.mjs` emulator tests rather than a second live browser pass.
