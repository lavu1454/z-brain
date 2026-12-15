# Z-Brain — Live Demonstration Guide

## 1. Local Startup & Demo Accounts

- **Application URL**: `http://localhost:3000`
- **Firebase Project / Database**: `skillful-gearing-6c43l` / `ai-studio-a2cc949d-9e25-4f6c-b902-3f59b5d31985`
- **Configured Models**: `GEMINI_MODEL="gemini-3.5-flash-lite"`, `GEMINI_EMBEDDING_MODEL="gemini-embedding-2"` (`768` dims)

| Role | Demo Account | Capabilities |
|---|---|---|
| **Administrator** | `kee8165.001@gmail.com` | People & Departments, Invitations, Routing Queue, Connectors & Knowledge (`JSON_CONNECTOR` import), Organisation Insights, Ask Z-Brain |
| **Knowledge Owner (HR / Ops / IT)** | `lavu09c@gmail.com` | Knowledge Hub (upload, process, approve, reject, version, archive), Review Queue (docs + escalations + Approved Q&A), Department Insights, Ask Z-Brain |
| **Employee (HR)** | `lavs09c@gmail.com` | Knowledge Library & Onboarding, Ask Z-Brain, My Requests (escalations), Saved Answers |

*(Note: Live synthetic documents already published in `org_nova_tech` include `NovaTech HR Leave Policy v2` (`doc_f4cdc0463779444a`), `NovaTech Employee Handbook` (`doc_cf8e4c7105764e9c`), `NovaTech Project Budget 2026` (`doc_bfd73e3d74764b2b`), `NovaTech IT Software Access Guide` (`doc_57672e301e8f425b`), `NovaTech HR Benefits Announcement` (`doc_3607ee1500dc438d`), and `Approved Q&A: pet insurance stipend` (`doc_a7cf2c7c6b2542c7`).)*

---

## 2. Step-by-Step Live Demonstration Flow

### A. Employee Onboarding & Grounded Q&A (`lavs09c@gmail.com`)
1. Sign in with Google as `lavs09c@gmail.com` -> lands on **Knowledge Library** showing `Onboarding & Permitted Starting Resources`, `NovaTech Employee Handbook`, and starter questions.
2. Open **Ask Z-Brain** and ask:
   - `"What is our annual leave and sick leave entitlement?"` -> cites `NovaTech HR Leave Policy v2` (`12` annual leave days, `7` sick leave days, `5` carryover days). Click `[S1]` to inspect `Page 1` in Source Viewer.
   - `"What is the allocated and remaining budget for Cloud Security Telemetry Upgrade (PRJ-IT-02) in Project Budget 2026?"` -> cites XLSX spreadsheet (`$110,000` allocated, `$56,000` remaining).
   - `"What is Nova Technologies' company pet insurance stipend for 2026?"` -> retrieves the published **Approved Q&A** (`doc_a7cf2c7c6b2542c7`).
3. Click **Save Answer** -> open **Saved Answers** to show `Up to Date` tracking.
4. Ask an ungrounded question (e.g., `"Does Nova Technologies reimburse coworking day passes?"`) -> shows **Insufficient Published Evidence** -> click **Escalate to Knowledge Owner** (`HR`).

### B. Administrator Connector & Governance (`kee8165.001@gmail.com`)
1. Sign in as `kee8165.001@gmail.com`.
2. Open **People & Departments** -> show role assignments and pending/accepted invitations.
3. Open **Connectors & Knowledge** -> show `NovaTech_Internal_Inventory.json` imported into `General Operations` (`PENDING_APPROVAL`, awaiting Knowledge Owner approval; Admin cannot self-approve).
4. Open **Organisation Insights** and **Routing Queue** -> show real live counts across departments.

### C. Knowledge Owner: Approval, Escalate-Learn-Reuse & Versioning (`lavu09c@gmail.com`)
1. Sign in as `lavu09c@gmail.com`.
2. Open **Review Queue -> Escalated Questions** -> resolve the open escalation (`esc_269aaf00ffcb45e9` or new demo ticket) with **Also publish as Approved Q&A** enabled -> re-ask as Employee to demonstrate immediate reuse.
3. Open **Knowledge Hub -> Demo Sample Files** to download any sample (`PDF`, `DOCX`, `XLSX`, `EML`, `JSON`) or upload a new policy version (`Upload New Version`) to demonstrate `v1 -> SUPERSEDED` and Saved Answer freshness alerts.
