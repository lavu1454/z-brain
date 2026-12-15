# Z-Brain — Automated Test & AI Evaluation Report

## Test Suites Executed (Exact Recorded Outputs)

All tests and linters below were executed directly in `/app/applet` after the final code edit:

| Check | Command | Result | Scope & Mode |
| --- | --- | --- | --- |
| Automated Vitest Suite | `npm test` | **5 files passed, 44 tests passed, 0 failed** (`~14.0s`) | Contract & integration tests against in-memory/mocked Firestore & mocked Gemini adapters (`phase1.api.test.ts`, `phase2.ingestion.test.ts`, `phase3_5.lifecycle.test.ts`, `phase6.qa_and_security.test.ts`) + **Live REST unauthenticated 403 checks** (`firestore.rules.test.ts`) |
| TypeScript Verification | `npm run lint` (`tsc --noEmit`) | **Passed (exit code 0)** | Full shared, Express server, React frontend, and Vitest test suite strict TypeScript checking |
| Security Rules Lint | `npm run lint:rules` (`eslint firestore.rules`) | **Passed (exit code 0)** | `@firebase/eslint-plugin-security-rules` static validation of `firestore.rules` |
| Rules Deployment | `fax.DeployRules` | **Succeeded (`{}`)** | Live Cloud Firestore Enterprise database rules deployed |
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

## Explicit Testing Boundaries & Remaining Manual Checks

- **Local Java Firestore Emulator:** Not executed because `java` is not installed in this container runtime; Firebase rule logic is verified via `@firebase/eslint-plugin-security-rules`, structural assertions, and live unauthenticated HTTP 403 checks (`tests/firestore.rules.test.ts`), and authenticated rule behavior should be re-confirmed in a signed-in browser session.
- **Authenticated Interactive Browser Sign-In:** Headless Chromium verified unauthenticated load, layout stability, and API auth gating, while authenticated role sessions require interactive Firebase Google/Email sign-in in a full browser.
