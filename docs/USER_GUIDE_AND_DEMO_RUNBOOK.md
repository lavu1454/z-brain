# Z-Brain — User Guide & Demo Verification Runbook

## Overview

Z-Brain organizes enterprise knowledge across three roles: **Administrator**, **Knowledge Owner**, and **Employee**. Every answer returned by Ask Z-Brain is grounded strictly in active, published sources permitted for the signed-in user's role and department.

## Quick Verification Runbook

### 1. Administrator Setup
1. Sign in with the configured bootstrap Administrator account.
2. Open **People & Departments** to confirm active departments (e.g., Human Resources, IT Operations, Finance) and verify assigned `ownerDepartmentIds` for each department's Knowledge Owner.
3. Open **Connectors & Knowledge** to optionally run a read-only synthetic JSON inventory import into a department's `Pending Approval` queue.

### 2. Knowledge Owner: Upload, Review, Approve & Schedule Policy v2
1. Sign in as a department Knowledge Owner and open **Knowledge Hub**.
2. Click **Demo Sample Files** to download synthetic test files (`NovaTech_HR_Leave_Policy_v1.pdf`, `NovaTech_HR_Leave_Policy_v2.pdf`, `NovaTech_IT_Software_Access_Guide.docx`, `NovaTech_Project_Budget_2026.xlsx`, etc.).
3. Upload **Leave Policy v1** (`effectiveFrom`: today or earlier) -> verify extraction completes (`Pending Approval`) -> click **Approve & Publish** -> confirm status is `Published`.
4. Click **Upload New Version** on Leave Policy v1 to upload **Leave Policy v2**:
   - **Immediate Cutover:** Keep `effectiveFrom` as today and approve -> `v2` becomes `Published` and `v1` automatically transitions to `Superseded`.
   - **Scheduled Future Cutover:** Set a future `effectiveFrom` date -> approve `v2` -> `v2` displays `Scheduled (YYYY-MM-DD)` while `v1` remains `Published` and active for employee Q&A until the scheduled date arrives.
5. Note on Password-Protected or Scanned Files: Z-Brain blocks password-protected (`PASSWORD_PROTECTED`) and image-only scanned PDFs (`OCR_REQUIRED`) cleanly without publishing broken chunks. Incomplete uploads or transient failures can be recovered in-place via **Resume Processing**, **Retry Processing**, or **Cancel Upload**.

### 3. Employee: Onboarding, Ask Z-Brain, Escalations & Saved Answers
1. Sign in as an Employee and open **Onboarding & Library** to view org-wide handbooks, department starting guides, personal request/saved counters, and launch pre-filled starter questions.
2. Open **Ask Z-Brain**, ask questions spanning policies and spreadsheets, inspect inline `[S1]` citations, and click **View Source** to verify exact passages/tables.
3. Click **Save Answer** on verified responses; monitor **Saved Answers** to see automatic freshness alerts (`Current`, `Superseded` with newer version reference, `Expired`, or `Access Revoked`).
4. For unanswered topics (or conflicting policies flagged in amber), click **Escalate to Knowledge Owner** (duplicate active tickets for the same question and department are prevented automatically), and track progress in **My Requests**.
5. Knowledge Owners can resolve escalations cleanly in **Review Queue -> Escalated Questions** and optionally publish the verified answer as an **Approved Q&A**, closing the self-improving knowledge loop.
