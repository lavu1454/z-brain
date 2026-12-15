# Z-Brain — Automated Test & AI Evaluation Report

## Test Suites Executed (Exact Recorded Outputs)

All tests and linters below were executed directly in `D:\Projects\Z-Brain` on branch `feature/zbrain-enhancements` after the final code edit:

| Check | Command | Result | Scope & Mode |
| --- | --- | --- | --- |
| Automated Vitest Suite | `npm test` | **6 files passed, 51 tests passed, 0 failed** | Contract, ingestion, lifecycle, Q&A, security & independent QA certification (`phase1`, `phase2`, `phase3_5`, `phase6`, `phase7.qa_certification`, plus live REST `firestore.rules.test.ts` `13/13`) |
| TypeScript Verification | `npm run lint` (`tsc --noEmit`) | **Passed (exit code 0)** | Full shared, Express server, React frontend, and Vitest test suite strict TypeScript checking |
| Security Rules Lint | `npm run lint:rules` (`eslint firestore.rules`) | **Passed (exit code 0)** | `@firebase/eslint-plugin-security-rules` static validation of `firestore.rules` |
| Firestore Emulator Lifecycle | `firebase emulators:exec --only firestore "node test_all_transitions.mjs"` | **29/29 checks passed** | Full document `UPDATE` lifecycle (`ADMIN` connector, `OWNER` upload/processing/chunk/publish/immediate supersession/future replacement/reject/fail-resume-cancel/archive) + 7 adversarial permission denials |
| Firestore Emulator RBAC/Isolation | `firebase emulators:exec --only firestore "node test_rbac_isolation.mjs"` | **10/10 checks passed** | Employee read denials (`RESTRICTED`, `SUPERSEDED`, `ARCHIVED`), cross-org isolation, inactive/revoked user denial, saved-answer privacy, cross-dept escalation denial, mid-session Owner demotion |
| Live 14-Scenario Gemini Eval | `npx tsx scratch/live_ai_eval.ts` | **14/14 passed (`100%`, `0` hallucinations/leaks)** | Fresh synthetic multi-format corpus using live `gemini-embedding-2` + `gemini-3.5-flash-lite` after Rule 2 & Rule 7 refinements + unwrapped PDF fixture fix (`$1,500 USD` condition, `$32,000` Excel math, `CONFLICTING` tag, prompt-breakout refusal, restricted isolation) |
| Rules Deployment | `firebase deploy --only firestore:rules` | **Deploy complete!** | Deployed verified rules to `skillful-gearing-6c43l` / `ai-studio-a2cc949d-9e25-4f6c-b902-3f59b5d31985` |
| Production Build | `npm run build` (`vite build`) | **Passed (exit code 0)** | 1,694 modules compiled into `dist/` |

## Phase 6 Q&A Evaluation Breakdown (`tests/phase6.qa_and_security.test.ts`)

- Evaluated **22 end-to-end synthetic retrieval & citation cases** through `answerQuestion` (using deterministic 768-dim test embeddings and grounded mock synthesis over real parsed PDF/DOCX/XLSX/TXT/Approved-Q&A chunks):
  - **2/2** baseline current Policy v1 questions (`ANSWERED`, excluded future-effective v2).
  - **2/2** scheduled future Policy v2 cutover questions evaluated after `effectiveFrom` (`ANSWERED`, dynamically excluded v1 and reconciled v1 -> `SUPERSEDED` on Owner read).
  - **2/2** structured DOCX software/access questions (`ANSWERED`).
  - **2/2** XLSX project budget questions + unit verification of `computeStructuredNumericFacts` (`sum=400`, `avg=2`).
  - **2/2** department isolation checks: HR employee retrieved `HR Internal Relocation`, IT employee returned `INSUFFICIENT_EVIDENCE` with `citations: []`.
  - **2/2** conflicting active policy detection cases (`reliabilityStatus: 'CONFLICTING'` surfacing both sources).
  - **2/2** out-of-scope refusal checks (`INSUFFICIENT_EVIDENCE`, zero citations).
  - **2/2** prompt-injection defense cases (`<untrusted_document_content>` boundary wrapping verified).
  - **2/2** Approved Q&A retrieval cases following escalation resolution.
  - **4/4** multi-source cross-department synthesis queries (`>=2` valid citations with SHA-256 `contentHash`).

## Live Dev Server & Headless Chromium Verification (`http://127.0.0.1:3000`)

Executed via headless Chrome CDP (`/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell`) against the restarted Express + Vite server:

- **HTTP API Probes:**
  - `GET /api/health` -> `200` (`status: "ok"`, `firebaseConfigured: true`, `geminiConfigured: true`)
  - `GET /api/me` (unauthenticated) -> `401`
  - `GET /api/nonexistent-check` -> `404`
- **Responsive Viewport Render Checks:**
  - Desktop (`1440x900`): `scrollWidth === 1440` (`overflowX: false`), `0` console errors, `0` runtime exceptions
  - Tablet (`768x1024`): `scrollWidth === 768` (`overflowX: false`), `0` console errors, `0` runtime exceptions
  - Mobile (`390x844`): `scrollWidth === 390` (`overflowX: false`), `0` console errors, `0` runtime exceptions

## Live Authenticated Browser End-to-End Verification (`http://localhost:3000`)

Executed in live authenticated Chrome webview sessions against Cloud Firestore (`skillful-gearing-6c43l` / `ai-studio-a2cc949d-9e25-4f6c-b902-3f59b5d31985`) and Gemini (`gemini-embedding-2` 768-dim + `gemini-3.5-flash-lite`) with **0 unexpected failed HTTP requests (`>= 400`)** and **0 browser console errors**:

- **Knowledge Owner (`lavu09c@gmail.com`):**
  - Cancelled 6 stranded incomplete uploads (`HTTP 200`, zero `403`).
  - Uploaded & published `NovaTech_HR_Leave_Policy_v1.pdf` (`doc_407f7942d4e84451`, `935 ms` processing), `NovaTech_HR_Benefits_Announcement.eml` (`3,141 ms`), `NovaTech_Quick_FAQ.txt` (`2,935 ms`), plus recovered & published 2-section `NovaTech_Employee_Handbook.pdf`, `NovaTech_Project_Budget_2026.xlsx` (`2,238 ms`, structured rows in Source Viewer), and `NovaTech_IT_Software_Access_Guide.docx` (`2,304 ms`).
  - Verified Policy v2 immediate supersession (`NovaTech_HR_Leave_Policy_v2.pdf`, `1,649 ms` server ingestion), Saved Answer freshness flagging (`sav_81be0a2659f743f3` -> `Updated version available`), metadata edit persistence, `REJECTED` (`NovaTech_Finance_Expense_Policy.pdf`), `ARCHIVED` exclusion from retrieval, Escalation -> Resolution -> Approved Q&A retrieval (`esc_a093ca34985146a7` -> `doc_a7cf2c7c6b2542c7`), prompt-injection safe refusal (`2,275 ms`), and Department Insights (`HTTP 200`).
- **Administrator (`kee8165.001@gmail.com`):**
  - Executed `JSON_CONNECTOR` import (`POST /api/connectors/import` -> `HTTP 201` in `3,429 ms`, `doc_7a0a7d2b99dd4541`, `PENDING_APPROVAL`, Admin self-approval blocked), confirmed custom URL SSRF control, invited `lavs09c@gmail.com` as HR `EMPLOYEE` (`inv_7f9e86d756af4dfb`, `HTTP 201`), and verified Routing Queue, Organisation Insights, and Ask Z-Brain (`2,920 ms`).
- **Employee (`lavs09c@gmail.com`):**
  - Confirmed invite-only rejection prior to invite and 4-item Employee navigation post-invite, opened Onboarding & Knowledge Library + `NovaTech Employee Handbook` Source Viewer (`HTTP 200`), verified v2 Ask Z-Brain citations + Saved Answer, verified non-leakage of `PENDING_APPROVAL`/`REJECTED`/`ARCHIVED` docs (`3,650 ms`), submitted Employee escalation (`esc_269aaf00ffcb45e9`, `HTTP 201`) in `My Requests`, confirmed unauthenticated direct `/api/admin/users` and `/api/insights` probes return `401 UNAUTHENTICATED`, and verified `375x812` mobile drawer responsiveness.
