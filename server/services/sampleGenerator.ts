import { Document as DocxDocument, HeadingLevel, Packer, Paragraph, TextRun } from 'docx';
import ExcelJS from 'exceljs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import type { SampleResourceInfo } from '../../shared/types.ts';

/**
 * Synthetic Nova Technologies demonstration resources.
 * Explicitly labeled as fictional demo files; NEVER auto-published into any organisation.
 */
export const SYNTHETIC_SAMPLE_CATALOG: SampleResourceInfo[] = [
  {
    id: 'employee-handbook',
    fileName: 'NovaTech_Employee_Handbook.pdf',
    title: 'Nova Technologies Employee Handbook (Synthetic Demo)',
    format: 'PDF',
    recommendedDepartment: 'Human Resources',
    recommendedAudience: 'ORG',
    recommendedCategory: 'GUIDE',
    recommendedVersion: '1.0',
    recommendedPolicyKey: 'employee-handbook',
    description:
      'Synthetic multi-page onboarding guide covering core working hours, remote work eligibility, IT support hours, and workplace conduct.',
    isSyntheticDemo: true,
  },
  {
    id: 'hr-leave-policy-v1',
    fileName: 'NovaTech_HR_Leave_Policy_v1.pdf',
    title: 'Nova Technologies Annual Leave Policy v1 (Synthetic Demo)',
    format: 'PDF',
    recommendedDepartment: 'Human Resources',
    recommendedAudience: 'ORG',
    recommendedCategory: 'POLICY',
    recommendedVersion: '1.0',
    recommendedPolicyKey: 'hr-leave-policy',
    description:
      'Synthetic baseline leave policy (10 annual paid leave days, 5 sick days) designed to test explicit policy versioning and supersession.',
    isSyntheticDemo: true,
  },
  {
    id: 'hr-leave-policy-v2',
    fileName: 'NovaTech_HR_Leave_Policy_v2.pdf',
    title: 'Nova Technologies Annual Leave Policy v2 (Synthetic Demo)',
    format: 'PDF',
    recommendedDepartment: 'Human Resources',
    recommendedAudience: 'ORG',
    recommendedCategory: 'POLICY',
    recommendedVersion: '2.0',
    recommendedPolicyKey: 'hr-leave-policy',
    description:
      'Synthetic updated leave policy (12 annual paid leave days, 7 sick days, carry-over cap of 5 days) to supersede v1 under policyKey hr-leave-policy.',
    isSyntheticDemo: true,
  },
  {
    id: 'it-software-access-guide',
    fileName: 'NovaTech_IT_Software_Access_Guide.docx',
    title: 'Nova Technologies IT Software & Access Guide (Synthetic Demo)',
    format: 'DOCX',
    recommendedDepartment: 'IT Operations',
    recommendedAudience: 'ORG',
    recommendedCategory: 'GUIDE',
    recommendedVersion: '1.2',
    recommendedPolicyKey: 'it-software-access',
    description:
      'Synthetic structured DOCX handbook with headings covering SSO enrollment, VPN setup, SaaS license approvals, and incident SLA.',
    isSyntheticDemo: true,
  },
  {
    id: 'finance-expense-policy',
    fileName: 'NovaTech_Finance_Expense_Policy.pdf',
    title: 'Nova Technologies Finance Expense & Reimbursement Policy (Synthetic Demo)',
    format: 'PDF',
    recommendedDepartment: 'Finance',
    recommendedAudience: 'DEPARTMENT',
    recommendedCategory: 'POLICY',
    recommendedVersion: '1.0',
    recommendedPolicyKey: 'finance-expense-policy',
    description:
      'Synthetic department-scoped finance policy covering approval thresholds, travel per-diems, and receipt documentation rules.',
    isSyntheticDemo: true,
  },
  {
    id: 'project-budget-2026',
    fileName: 'NovaTech_Project_Budget_2026.xlsx',
    title: 'Nova Technologies 2026 Department Project Budget (Synthetic Demo)',
    format: 'XLSX',
    recommendedDepartment: 'Finance',
    recommendedAudience: 'DEPARTMENT',
    recommendedCategory: 'FINANCIAL',
    recommendedVersion: '2026-Q1',
    recommendedPolicyKey: 'project-budget-2026',
    description:
      'Synthetic multi-sheet spreadsheet with typed numeric allocations, spent amounts, and quarterly forecasts for deterministic citation & arithmetic testing.',
    isSyntheticDemo: true,
  },
  {
    id: 'hr-benefits-announcement',
    fileName: 'NovaTech_HR_Benefits_Announcement.eml',
    title: 'Nova Technologies 2026 Wellness & Learning Stipend Announcement (Synthetic Demo)',
    format: 'EML',
    recommendedDepartment: 'Human Resources',
    recommendedAudience: 'ORG',
    recommendedCategory: 'ANNOUNCEMENT',
    recommendedVersion: '2026.1',
    recommendedPolicyKey: 'hr-benefits-2026',
    description:
      'Synthetic RFC822 company email announcement detailing the $1,200 annual learning stipend and quarterly wellness reimbursement.',
    isSyntheticDemo: true,
  },
  {
    id: 'internal-inventory-json',
    fileName: 'NovaTech_Internal_Inventory.json',
    title: 'Nova Technologies Internal IT Hardware & License Inventory (Synthetic Fixture)',
    format: 'JSON',
    recommendedDepartment: 'IT Operations',
    recommendedAudience: 'ORG',
    recommendedCategory: 'SYSTEM_RECORD',
    recommendedVersion: '2026.1',
    recommendedPolicyKey: 'it-hardware-inventory',
    description:
      'Synthetic JSON system export used by the built-in read-only Internal System Connector fixture (also downloadable for inspection).',
    isSyntheticDemo: true,
  },
];

export const SYNTHETIC_INVENTORY_FIXTURE_RECORDS = [
  {
    recordId: 'INV-1001',
    assetName: 'Standard Engineering Laptop (16-inch Pro, 32GB RAM)',
    category: 'Hardware',
    department: 'IT Operations',
    stockAvailable: 14,
    unitCostUsd: 2450,
    approvalRequired: 'Manager',
    slaFulfillmentDays: 3,
    status: 'ACTIVE',
  },
  {
    recordId: 'INV-1002',
    assetName: 'Business Ultrabook (14-inch, 16GB RAM)',
    category: 'Hardware',
    department: 'IT Operations',
    stockAvailable: 22,
    unitCostUsd: 1480,
    approvalRequired: 'Auto-Approved Onboarding',
    slaFulfillmentDays: 2,
    status: 'ACTIVE',
  },
  {
    recordId: 'INV-1003',
    assetName: '27-inch 4K Ergonomic Monitor',
    category: 'Peripheral',
    department: 'IT Operations',
    stockAvailable: 19,
    unitCostUsd: 420,
    approvalRequired: 'Manager',
    slaFulfillmentDays: 4,
    status: 'ACTIVE',
  },
  {
    recordId: 'INV-1004',
    assetName: 'Hardware Security Key (FIDO2 USB-C)',
    category: 'Security',
    department: 'IT Operations',
    stockAvailable: 45,
    unitCostUsd: 55,
    approvalRequired: 'Mandatory All Staff',
    slaFulfillmentDays: 1,
    status: 'ACTIVE',
  },
  {
    recordId: 'INV-1005',
    assetName: 'Enterprise Design Suite Annual Seat',
    category: 'Software License',
    department: 'IT Operations',
    stockAvailable: 8,
    unitCostUsd: 540,
    approvalRequired: 'Department Owner',
    slaFulfillmentDays: 2,
    status: 'ACTIVE',
  },
  {
    recordId: 'INV-1006',
    assetName: 'Cloud Analytics BI Viewer License',
    category: 'Software License',
    department: 'IT Operations',
    stockAvailable: 31,
    unitCostUsd: 180,
    approvalRequired: 'Manager',
    slaFulfillmentDays: 1,
    status: 'ACTIVE',
  },
  {
    recordId: 'INV-1007',
    assetName: 'Encrypted External SSD (2TB)',
    category: 'Security',
    department: 'IT Operations',
    stockAvailable: 9,
    unitCostUsd: 210,
    approvalRequired: 'IT Security Owner',
    slaFulfillmentDays: 3,
    status: 'ACTIVE',
  },
  {
    recordId: 'INV-1008',
    assetName: 'Noise-Cancelling Conference Headset',
    category: 'Peripheral',
    department: 'IT Operations',
    stockAvailable: 27,
    unitCostUsd: 195,
    approvalRequired: 'Auto-Approved Onboarding',
    slaFulfillmentDays: 2,
    status: 'ACTIVE',
  },
];

async function buildSimplePdf(
  title: string,
  subtitle: string,
  pages: Array<{ heading: string; paragraphs: string[] }>
): Promise<Buffer> {
  const pdfDoc = await PDFDocument.create();
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);

  const wrapLine = (text: string, maxChars = 84): string[] => {
    const words = text.split(/\s+/);
    const lines: string[] = [];
    let current = '';
    for (const w of words) {
      if ((current + ' ' + w).trim().length > maxChars) {
        if (current) lines.push(current.trim());
        current = w;
      } else {
        current = (current + ' ' + w).trim();
      }
    }
    if (current) lines.push(current.trim());
    return lines;
  };

  pages.forEach((p, idx) => {
    const page = pdfDoc.addPage([612, 792]);
    let y = 740;

    page.drawText('SYNTHETIC DEMONSTRATION DOCUMENT — NOVA TECHNOLOGIES (FICTIONAL)', {
      x: 50,
      y,
      size: 8,
      font: fontBold,
      color: rgb(0.06, 0.46, 0.43),
    });
    y -= 22;

    if (idx === 0) {
      page.drawText(title, {
        x: 50,
        y,
        size: 16,
        font: fontBold,
        color: rgb(0.06, 0.09, 0.16),
      });
      y -= 18;
      page.drawText(subtitle, {
        x: 50,
        y,
        size: 10,
        font: fontRegular,
        color: rgb(0.35, 0.4, 0.48),
      });
      y -= 26;
    }

    page.drawText(p.heading, {
      x: 50,
      y,
      size: 13,
      font: fontBold,
      color: rgb(0.06, 0.09, 0.16),
    });
    y -= 20;

    for (const para of p.paragraphs) {
      const lines = wrapLine(para);
      for (const line of lines) {
        if (y < 70) break;
        page.drawText(line, {
          x: 50,
          y,
          size: 10.5,
          font: fontRegular,
          color: rgb(0.15, 0.2, 0.28),
        });
        y -= 15;
      }
      y -= 10;
    }

    page.drawText(`Nova Technologies Synthetic Demo — Page ${idx + 1} of ${pages.length}`, {
      x: 50,
      y: 36,
      size: 8.5,
      font: fontRegular,
      color: rgb(0.45, 0.5, 0.58),
    });
  });

  const bytes = await pdfDoc.save();
  return Buffer.from(bytes);
}

async function buildItAccessDocx(): Promise<Buffer> {
  const doc = new DocxDocument({
    sections: [
      {
        children: [
          new Paragraph({
            heading: HeadingLevel.HEADING_1,
            children: [
              new TextRun('Nova Technologies IT Software & Access Guide (Synthetic Demo)'),
            ],
          }),
          new Paragraph({
            children: [
              new TextRun(
                'Notice: This is a fictional Nova Technologies demonstration document created for testing Z-Brain DOCX extraction and heading locators.'
              ),
            ],
          }),
          new Paragraph({
            heading: HeadingLevel.HEADING_2,
            children: [new TextRun('1. Single Sign-On and Hardware MFA')],
          }),
          new Paragraph({
            children: [
              new TextRun(
                'All Nova Technologies employees must enroll a FIDO2 USB-C hardware security key within 48 hours of their start date. Standard email and workspace access is authenticated exclusively via corporate SSO with phishing-resistant MFA enabled.'
              ),
            ],
          }),
          new Paragraph({
            heading: HeadingLevel.HEADING_2,
            children: [new TextRun('2. Software License Requests and Approvals')],
          }),
          new Paragraph({
            children: [
              new TextRun(
                'Standard productivity licenses (workspace suite, messaging, code editors) are auto-provisioned during onboarding. Paid specialized tools exceeding $250 per year require written approval from the employee department manager and the IT Knowledge Owner. Approved licenses are provisioned within 2 business days.'
              ),
            ],
          }),
          new Paragraph({
            heading: HeadingLevel.HEADING_2,
            children: [new TextRun('3. VPN and Remote Access Policy')],
          }),
          new Paragraph({
            children: [
              new TextRun(
                'Direct access to staging databases and internal financial tools requires the corporate WireGuard VPN client with device posture checks enabled. Shared credentials are strictly prohibited; all service accounts rotate keys every 90 days.'
              ),
            ],
          }),
          new Paragraph({
            heading: HeadingLevel.HEADING_2,
            children: [new TextRun('4. IT Service Desk Support Hours and SLA')],
          }),
          new Paragraph({
            children: [
              new TextRun(
                'The IT Service Desk operates Monday through Friday from 08:00 to 19:00 local time. Severity 1 security or account-lockout incidents have a 30-minute response target. Standard software access requests carry a 2-business-day fulfillment SLA.'
              ),
            ],
          }),
        ],
      },
    ],
  });

  return Packer.toBuffer(doc);
}

async function buildProjectBudgetXlsx(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Nova Technologies Synthetic Demo Generator';

  const sheet1 = workbook.addWorksheet('2026_Department_Budgets');
  sheet1.addRow([
    'ProjectCode',
    'Department',
    'Initiative',
    'AllocatedBudgetUSD',
    'SpentToDateUSD',
    'RemainingUSD',
    'OwnerRole',
  ]);
  sheet1.addRow(['PRJ-HR-01', 'Human Resources', 'Onboarding Portal Refresh', 45000, 18500, 26500, 'HR Knowledge Owner']);
  sheet1.addRow(['PRJ-HR-02', 'Human Resources', 'Annual Learning Stipend Pool', 120000, 42000, 78000, 'HR Knowledge Owner']);
  sheet1.addRow(['PRJ-IT-01', 'IT Operations', 'Zero-Trust Hardware MFA Rollout', 85000, 61200, 23800, 'IT Knowledge Owner']);
  sheet1.addRow(['PRJ-IT-02', 'IT Operations', 'Cloud Security Telemetry Upgrade', 110000, 54000, 56000, 'IT Knowledge Owner']);
  sheet1.addRow(['PRJ-FIN-01', 'Finance', 'Automated Expense Audit Controls', 64000, 29000, 35000, 'Finance Knowledge Owner']);
  sheet1.addRow(['PRJ-OPS-01', 'General Operations', 'Hybrid Office Equipment Reserve', 52000, 19300, 32700, 'Operations Manager']);

  const sheet2 = workbook.addWorksheet('Quarterly_Forecast');
  sheet2.addRow(['Quarter', 'PlannedSpendUSD', 'HardwareUSD', 'SoftwareUSD', 'TrainingUSD']);
  sheet2.addRow(['2026-Q1', 112000, 42000, 48000, 22000]);
  sheet2.addRow(['2026-Q2', 124500, 38500, 56000, 30000]);
  sheet2.addRow(['2026-Q3', 119000, 31000, 58000, 30000]);
  sheet2.addRow(['2026-Q4', 120500, 28500, 54000, 38000]);

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}

function buildBenefitsAnnouncementEml(): Buffer {
  const eml = [
    'From: People Operations <hr-announcements@novatech-demo.invalid>',
    'To: All Nova Technologies Employees <all-staff@novatech-demo.invalid>',
    'Subject: 2026 Wellness & Learning Stipend Policy Update (Synthetic Demo)',
    'Date: Mon, 12 Jan 2026 09:30:00 +0000',
    'Message-ID: <benefits-2026-demo@novatech-demo.invalid>',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    '',
    'SYNTHETIC DEMONSTRATION EMAIL — NOVA TECHNOLOGIES (FICTIONAL DATA)',
    '',
    'Hello Nova Technologies team,',
    '',
    'We are pleased to share the confirmed 2026 Learning and Wellness benefits available to all full-time employees who have completed their 30-day onboarding period.',
    '',
    '1. Annual Learning & Certification Stipend: Each employee receives $1,200 USD per calendar year for job-relevant courses, technical certifications, books, and conference registrations. Manager pre-approval is required for single purchases above $500 USD.',
    '',
    '2. Quarterly Wellness Reimbursement: Employees may claim up to $150 USD per quarter ($600 USD per year) for gym memberships, ergonomic desk accessories, or preventive wellness classes. Receipts must be submitted within 30 days of purchase.',
    '',
    '3. Unused Balances: Learning and wellness stipends reset on December 31 each year and do not roll over into the next calendar year.',
    '',
    'Best regards,',
    'Nova Technologies People Operations (Synthetic Demo)',
  ].join('\r\n');

  return Buffer.from(eml, 'utf8');
}

export async function generateSyntheticSampleFile(
  sampleId: string
): Promise<{ info: SampleResourceInfo; buffer: Buffer; contentType: string } | null> {
  const info = SYNTHETIC_SAMPLE_CATALOG.find((s) => s.id === sampleId);
  if (!info) return null;

  switch (sampleId) {
    case 'employee-handbook': {
      const buffer = await buildSimplePdf(
        'Nova Technologies Employee Handbook',
        'Version 1.0 | Effective 2026-01-01 | Scope: All Employees (Synthetic Demo)',
        [
          {
            heading: 'Section 1: Core Hours & Hybrid Work Guidelines',
            paragraphs: [
              'Nova Technologies operates a hybrid work model. Core collaboration hours are 10:00 to 15:00 local time, Monday through Friday. Employees may work remotely up to three days per week with team coordination.',
              'New hires complete a structured 14-day onboarding schedule covering security setup, department orientation, and knowledge tools.',
            ],
          },
          {
            heading: 'Section 2: Equipment, Conduct & Escalation',
            paragraphs: [
              'Company-issued laptops and FIDO2 hardware keys remain the property of Nova Technologies and must have full-disk encryption enabled at all times.',
              'Employees who cannot locate an authoritative policy answer should escalate the question to the relevant department Knowledge Owner rather than relying on informal chat messages.',
            ],
          },
        ]
      );
      return { info, buffer, contentType: 'application/pdf' };
    }

    case 'hr-leave-policy-v1': {
      const buffer = await buildSimplePdf(
        'Nova Technologies Annual Leave Policy (Version 1.0)',
        'Policy Key: hr-leave-policy | Version 1.0 | Effective 2025-01-01 (Synthetic Demo)',
        [
          {
            heading: '1. Annual Paid Leave Entitlement (v1.0)',
            paragraphs: [
              'Under Version 1.0 of the Nova Technologies Annual Leave Policy, full-time employees accrue 10 paid annual leave days per calendar year and 5 paid sick leave days per calendar year.',
              'Leave requests of 3 or more consecutive business days must be submitted to the direct manager at least 10 business days in advance.',
              'Up to 3 unused annual leave days may carry over into the first quarter of the following calendar year.',
            ],
          },
        ]
      );
      return { info, buffer, contentType: 'application/pdf' };
    }

    case 'hr-leave-policy-v2': {
      const buffer = await buildSimplePdf(
        'Nova Technologies Annual Leave Policy (Version 2.0)',
        'Policy Key: hr-leave-policy | Version 2.0 | Effective 2026-01-01 | Supersedes v1.0 (Synthetic Demo)',
        [
          {
            heading: '1. Updated Annual Paid Leave Entitlement (v2.0)',
            paragraphs: [
              'Effective January 1, 2026, Version 2.0 replaces Version 1.0 of the Nova Technologies Annual Leave Policy. Full-time employees now receive 12 paid annual leave days per calendar year and 7 paid sick leave days per calendar year.',
              'Leave requests of 3 or more consecutive business days require manager approval at least 7 business days in advance.',
              'Up to 5 unused annual leave days may carry over into the following calendar year; days beyond the 5-day cap expire on December 31.',
            ],
          },
        ]
      );
      return { info, buffer, contentType: 'application/pdf' };
    }

    case 'it-software-access-guide': {
      const buffer = await buildItAccessDocx();
      return {
        info,
        buffer,
        contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      };
    }

    case 'finance-expense-policy': {
      const buffer = await buildSimplePdf(
        'Nova Technologies Finance Expense & Reimbursement Policy',
        'Policy Key: finance-expense-policy | Version 1.0 | Audience: Finance Department (Synthetic Demo)',
        [
          {
            heading: '1. Approval Thresholds & Receipt Verification',
            paragraphs: [
              'Expenses under $250 USD require itemized receipts and direct manager approval. Expenses between $250 USD and $2,500 USD require Finance review before disbursement.',
              'Any single vendor commitment above $2,500 USD requires a formal purchase order approved by the Finance Knowledge Owner prior to purchase.',
            ],
          },
          {
            heading: '2. Travel Per-Diem & Reimbursement Timing',
            paragraphs: [
              'Domestic business travel meal reimbursement is capped at $75 USD per day with itemized receipts. International business travel meals are capped at $105 USD per day.',
              'Approved expense reports submitted by the 20th of the month are reimbursed in the end-of-month payroll cycle.',
            ],
          },
        ]
      );
      return { info, buffer, contentType: 'application/pdf' };
    }

    case 'project-budget-2026': {
      const buffer = await buildProjectBudgetXlsx();
      return {
        info,
        buffer,
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      };
    }

    case 'hr-benefits-announcement': {
      const buffer = buildBenefitsAnnouncementEml();
      return { info, buffer, contentType: 'message/rfc822' };
    }

    case 'internal-inventory-json': {
      const payload = {
        systemName: 'Nova Technologies Internal IT Hardware & License Inventory',
        isSyntheticDemo: true,
        notice: 'Synthetic demonstration fixture for Nova Technologies (fictional data).',
        exportedAt: '2026-01-15T00:00:00.000Z',
        records: SYNTHETIC_INVENTORY_FIXTURE_RECORDS,
      };
      return {
        info,
        buffer: Buffer.from(JSON.stringify(payload, null, 2), 'utf8'),
        contentType: 'application/json',
      };
    }

    default:
      return null;
  }
}
