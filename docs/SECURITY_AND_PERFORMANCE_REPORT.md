# Z-Brain — Security Hardening & Performance Report

## 1. Zero-Trust Authorization & Firestore Security Rules

- **Strict Master Gate:** Every member-scoped collection requires verified authentication (`email_verified == true`), matching `orgId`, and an active member document (`member.active == true`).
- **Role-Locked Capabilities:**
  - No `SUPER_ADMIN` or custom per-operation toggles exist; all checks use the 3 frozen roles (`ADMIN`, `OWNER`, `EMPLOYEE`) in `shared/authorization.ts` and `firestore.rules`.
  - Document writes check `isOwnerOfDepartmentRecord(member, orgId, doc.ownerDepartmentId)` for Knowledge Owners or explicit own `JSON_CONNECTOR` constraints for Administrators.
  - Approval (`canApprovePublishDocumentUpdate`) & Predecessor Supersession (`canSupersedePredecessorDocumentUpdate`) enforce immutable `id`, `orgId`, `ownerDepartmentId`, `createdBy`, `createdAt`, `contentHash`, server `request.time` timestamps, and strict predecessor matching.
- **Secret Hygiene:** No Firebase service-account `firebase-admin` DB bypass exists; all API persistence operates via user-scoped Firebase ID tokens (`X-Firebase-Auth`), and no credentials or tokens are logged or committed.

## 2. Injection, SSRF & Input Controls

- **Prompt Injection Defense:** `server/services/qaService.ts` wraps retrieved text and structured rows inside `<untrusted_document_content>...</untrusted_document_content>` delimiters and instructs Gemini to treat retrieved passages solely as passive data.
- **Citation Grounding:** `answerQuestion` filters `citedRefIds` deterministically against retrieved `S1..S6` passages for the caller's authorised role scope; ungrounded or empty citations force `INSUFFICIENT_EVIDENCE`.
- **SSRF Protection:** `validateAllowlistedConnectorUrl` (`server/services/connectorService.ts`) mandates HTTPS, rejects embedded credentials, enforces exact match on origin, pathname, and configured allowlist query parameters, blocks local/metadata hostnames, and inspects resolved DNS IPs to defeat DNS rebinding into private CIDR ranges.
- **Input Sanitization & Quotas:** Control characters are stripped via `sanitizePlainText`; uploads enforce a 5 MB per-file cap, 100 chunks/file cap, and 500 active published chunks/organisation cap (accounting accurately for both `v1` and future-scheduled `v2` until cutover).

## 3. Performance & Observability Measurements

- **Structured Timing Telemetry (No PII/Tokens):**
  - Ingestion (`[Z-Brain Ingestion] stage=COMPLETE`): logs `chunks`, `embedMs`, `writeMs`, `totalMs`.
  - Recovery (`[Z-Brain Recovery] stage=COMPLETE`): logs recovery path, `chunks`, `embedMs`, `writeMs`, `totalMs`.
  - Q&A (`[Z-Brain Q&A]`): logs `answerStatus`, `reliability`, `docs`, `chunks`, `citations`, `totalMs`.
- **Bounded Upstream Timeouts & Fallbacks:**
  - Parsing timeout: `15s` (`PARSE_TIMEOUT_MS`), Embedding timeout: `35s` (`EMBEDDING_TIMEOUT_MS`), Q&A model HTTP timeout: `12s` (`ThinkingLevel.LOW` on `gemini-4-hydrogen` with automatic retry fallback to `gemini-3.5-flash-lite`).
- **Observed Test Harness Latency (Local In-Memory Store, No Network RTT):**
  - Full 44-test automated Vitest suite (including real PDF/DOCX/XLSX parsing + 22 Q&A pipeline runs): `~14.0s` total; individual mocked Q&A pipeline invocations completed in `<25ms` CPU time (`<250ms` assertion threshold). Live network latency depends on external Gemini and Cloud Firestore Enterprise round-trips.
