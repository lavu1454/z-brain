import dotenv from 'dotenv';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AskResponse,
  EscalationQueuePayload,
  EscalationTicket,
  InsightsPayload,
  KnowledgeDocument,
  Member,
  SavedAnswerView,
} from '../shared/types.ts';
import type { GroundedCandidatePassage } from '../server/services/qaService.ts';
import { generateSyntheticSampleFile } from '../server/services/sampleGenerator.ts';

dotenv.config();

const store = new Map<string, Record<string, unknown>>();

const TOKEN_USERS: Record<
  string,
  { uid: string; emailLower: string; emailVerified: boolean; displayName: string }
> = {
  'tok-admin': {
    uid: 'uid_admin',
    emailLower: 'kee8165.001@gmail.com',
    emailVerified: true,
    displayName: 'Alex Admin',
  },
  'tok-hr-owner': {
    uid: 'uid_hr_owner',
    emailLower: 'hr.owner@novatech.example',
    emailVerified: true,
    displayName: 'Rose Lavanya',
  },
  'tok-fin-owner': {
    uid: 'uid_fin_owner',
    emailLower: 'fin.owner@novatech.example',
    emailVerified: true,
    displayName: 'Fiona Finance',
  },
  'tok-emp-hr': {
    uid: 'uid_emp_hr',
    emailLower: 'emp.hr@novatech.example',
    emailVerified: true,
    displayName: 'Emma HR Employee',
  },
  'tok-emp-it': {
    uid: 'uid_emp_it',
    emailLower: 'emp.it@novatech.example',
    emailVerified: true,
    displayName: 'Eli IT Employee',
  },
};

vi.mock('../server/firebaseAuth.ts', () => ({
  verifyFirebaseIdToken: vi.fn(async (token: string) => {
    const user = TOKEN_USERS[token];
    if (!user) throw new Error('Invalid token');
    return user;
  }),
}));

vi.mock('../server/firestoreRest.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/firestoreRest.ts')>();
  return {
    ...actual,
    getFirestoreDoc: vi.fn(async (_token: string, docPath: string) => {
      const clean = docPath.replace(/^\/+/, '');
      const doc = store.get(clean);
      return doc ? structuredClone(doc) : null;
    }),
    queryFirestoreCollection: vi.fn(
      async (
        _token: string,
        parentPath: string,
        collectionId: string,
        filters: Array<{ field: string; op: string; value: unknown }>
      ) => {
        const cleanParent = parentPath.replace(/^\/+|\/+$/g, '');
        const prefix = cleanParent ? `${cleanParent}/${collectionId}/` : `${collectionId}/`;
        const results: Record<string, unknown>[] = [];
        for (const [path, doc] of store.entries()) {
          if (!path.startsWith(prefix)) continue;
          const rest = path.slice(prefix.length);
          if (rest.includes('/')) continue;
          const matches = filters.every((f) => {
            if (f.op === 'EQUAL') return doc[f.field] === f.value;
            if (f.op === 'ARRAY_CONTAINS') {
              return Array.isArray(doc[f.field]) && (doc[f.field] as unknown[]).includes(f.value);
            }
            return true;
          });
          if (matches) results.push(structuredClone(doc));
        }
        return results;
      }
    ),
    commitFirestoreWrites: vi.fn(
      async (
        _token: string,
        writes: Array<{
          type: 'create' | 'update';
          path: string;
          fields: Record<string, unknown>;
          serverTimestamps?: string[];
        }>
      ) => {
        const now = new Date().toISOString();
        for (const w of writes) {
          const clean = w.path.replace(/^\/+/, '');
          const tsFields: Record<string, string> = {};
          for (const ts of w.serverTimestamps ?? []) {
            tsFields[ts] = now;
          }
          if (w.type === 'create') {
            if (store.has(clean)) {
              throw new actual.FirestoreRestError(409, 'CONFLICT', 'Already exists');
            }
            store.set(clean, structuredClone({ ...w.fields, ...tsFields }));
          } else {
            const existing = store.get(clean);
            if (!existing) {
              throw new actual.FirestoreRestError(404, 'NOT_FOUND', 'Not found');
            }
            store.set(clean, structuredClone({ ...existing, ...w.fields, ...tsFields }));
          }
        }
      }
    ),
    deleteFirestoreDoc: vi.fn(async (_token: string, docPath: string) => {
      const clean = docPath.replace(/^\/+/, '');
      store.delete(clean);
    }),
  };
});

import { createApiRouter } from '../server/routes/api.ts';

function deterministicEmbed(texts: string[]): number[][] {
  return texts.map((text) => {
    const vec = new Array(768).fill(0);
    const lower = text.toLowerCase();
    // Deterministic topic anchors so vector cosine works reliably offline in tests
    if (lower.includes('leave') || lower.includes('annual') || lower.includes('carryover')) {
      vec[0] = 0.9;
      vec[1] = 0.3;
    } else if (lower.includes('vpn') || lower.includes('mfa') || lower.includes('sso')) {
      vec[2] = 0.9;
      vec[3] = 0.3;
    } else if (lower.includes('meal') || lower.includes('travel') || lower.includes('budget')) {
      vec[4] = 0.9;
      vec[5] = 0.3;
    } else if (lower.includes('carry-over') || lower.includes('sabbatical') || lower.includes('contractor')) {
      vec[6] = 0.95;
    } else {
      vec[7] = 0.8;
    }
    return vec;
  });
}

function seedFixture() {
  store.clear();
  const now = new Date().toISOString();
  store.set('organizations/org_nova', {
    id: 'org_nova',
    name: 'Nova Technologies',
    active: true,
    createdBy: 'uid_admin',
    createdAt: now,
    updatedAt: now,
  });

  const depts = [
    { id: 'dept_general', name: 'General Operations' },
    { id: 'dept_hr', name: 'Human Resources' },
    { id: 'dept_it', name: 'IT Operations' },
    { id: 'dept_fin', name: 'Finance' },
  ];
  for (const d of depts) {
    store.set(`organizations/org_nova/departments/${d.id}`, {
      id: d.id,
      orgId: 'org_nova',
      name: d.name,
      description: '',
      active: true,
      createdBy: 'uid_admin',
      createdAt: now,
      updatedAt: now,
    });
  }

  const members: Member[] = [
    {
      uid: 'uid_admin',
      orgId: 'org_nova',
      verifiedEmail: 'kee8165.001@gmail.com',
      displayName: 'Alex Admin',
      role: 'ADMIN',
      departmentId: 'dept_general',
      ownerDepartmentIds: [],
      active: true,
      invitationId: '',
      createdAt: now,
      updatedAt: now,
    },
    {
      uid: 'uid_hr_owner',
      orgId: 'org_nova',
      verifiedEmail: 'hr.owner@novatech.example',
      displayName: 'Rose Lavanya',
      role: 'OWNER',
      departmentId: 'dept_hr',
      ownerDepartmentIds: ['dept_general', 'dept_hr'],
      active: true,
      invitationId: 'inv_hr',
      createdAt: now,
      updatedAt: now,
    },
    {
      uid: 'uid_fin_owner',
      orgId: 'org_nova',
      verifiedEmail: 'fin.owner@novatech.example',
      displayName: 'Fiona Finance',
      role: 'OWNER',
      departmentId: 'dept_fin',
      ownerDepartmentIds: ['dept_fin'],
      active: true,
      invitationId: 'inv_fin',
      createdAt: now,
      updatedAt: now,
    },
    {
      uid: 'uid_emp_hr',
      orgId: 'org_nova',
      verifiedEmail: 'emp.hr@novatech.example',
      displayName: 'Emma HR Employee',
      role: 'EMPLOYEE',
      departmentId: 'dept_hr',
      ownerDepartmentIds: [],
      active: true,
      invitationId: 'inv_emp_hr',
      createdAt: now,
      updatedAt: now,
    },
    {
      uid: 'uid_emp_it',
      orgId: 'org_nova',
      verifiedEmail: 'emp.it@novatech.example',
      displayName: 'Eli IT Employee',
      role: 'EMPLOYEE',
      departmentId: 'dept_it',
      ownerDepartmentIds: [],
      active: true,
      invitationId: 'inv_emp_it',
      createdAt: now,
      updatedAt: now,
    },
  ];

  for (const m of members) {
    store.set(`organizations/org_nova/members/${m.uid}`, m as unknown as Record<string, unknown>);
    store.set(`userDirectory/${m.uid}`, {
      uid: m.uid,
      orgId: 'org_nova',
      createdAt: now,
      updatedAt: now,
    });
  }
}

let server: http.Server;
let baseUrl = '';
let lastPromptedPassages: GroundedCandidatePassage[] = [];
let mockAnswerMode: 'NORMAL' | 'HALLUCINATE_REF' | 'INSUFFICIENT' = 'NORMAL';

beforeAll(async () => {
  const mockEmbed = async (texts: string[]) => ({
    vectors: deterministicEmbed(texts),
    model: 'gemini-embedding-2',
    dimensions: 768,
  });

  const mockGenerateAnswer = async ({
    question,
    passages,
  }: {
    question: string;
    passages: GroundedCandidatePassage[];
  }) => {
    lastPromptedPassages = passages;
    if (mockAnswerMode === 'INSUFFICIENT') {
      return {
        grounded: false,
        answer: '',
        citedRefIds: [],
        insufficientReason: 'Mocked insufficient evidence for explicit escalation check.',
      };
    }
    if (mockAnswerMode === 'HALLUCINATE_REF') {
      return {
        grounded: true,
        answer: 'Supposed answer with fake ref [S99].',
        citedRefIds: ['S99'],
      };
    }
    const first = passages[0];
    if (!first) {
      return { grounded: false, answer: '', citedRefIds: [] };
    }
    return {
      grounded: true,
      answer: `Grounded answer for "${question.slice(0, 60)}" based on ${first.document.title} [${first.refId}]: ${first.chunk.text.slice(0, 140)}`,
      citedRefIds: [first.refId],
    };
  };

  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    createApiRouter(
      { embedTexts: mockEmbed },
      {
        qaDeps: {
          embedTexts: mockEmbed,
          generateAnswer: mockGenerateAnswer,
        },
        escalationDeps: {
          embedTexts: mockEmbed,
        },
      }
    )
  );

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  seedFixture();
  lastPromptedPassages = [];
  mockAnswerMode = 'NORMAL';
});

async function uploadAndPublishSample(
  token: string,
  sampleId: string,
  overrides: {
    departmentId: string;
    audience: 'ORG' | 'DEPARTMENT' | 'RESTRICTED';
    category?: string;
    version?: string;
    policyKey?: string;
    supersedesId?: string;
    allowedUserIds?: string[];
    publish?: boolean;
  }
): Promise<KnowledgeDocument> {
  const sample = await generateSyntheticSampleFile(sampleId);
  expect(sample).not.toBeNull();
  const form = new FormData();
  form.append(
    'file',
    new Blob([new Uint8Array(sample!.buffer)], { type: sample!.contentType }),
    sample!.info.fileName
  );
  form.append('ownerDepartmentId', overrides.departmentId);
  form.append('audience', overrides.audience);
  form.append('category', overrides.category ?? sample!.info.recommendedCategory);
  form.append('title', `${sample!.info.title} (${overrides.version ?? '1.0'})`);
  form.append('version', overrides.version ?? '1.0');
  if (overrides.policyKey) form.append('policyKey', overrides.policyKey);
  if (overrides.supersedesId) form.append('supersedesId', overrides.supersedesId);
  if (overrides.allowedUserIds) {
    form.append('allowedUserIds', JSON.stringify(overrides.allowedUserIds));
  }

  const uploadRes = await fetch(`${baseUrl}/api/documents/upload`, {
    method: 'POST',
    headers: { 'X-Firebase-Auth': token },
    body: form,
  });
  expect(uploadRes.status).toBe(201);
  const uploaded = ((await uploadRes.json()) as { data: { document: KnowledgeDocument } }).data.document;
  expect(uploaded.status).toBe('PENDING_APPROVAL');

  if (overrides.publish === false) {
    return uploaded;
  }

  const approveRes = await fetch(`${baseUrl}/api/documents/${uploaded.id}/approve`, {
    method: 'POST',
    headers: { 'X-Firebase-Auth': token },
  });
  expect(approveRes.status).toBe(200);
  return ((await approveRes.json()) as { data: { document: KnowledgeDocument } }).data.document;
}

describe('Z-Brain Phases 2–5 Integrated Lifecycle, Security & Regression Tests', () => {
  it('Phase 2 Regression + Phase 3 Q&A: strictly searches ONLY permitted applicable PUBLISHED sources and blocks pending/cross-dept/restricted leaks', async () => {
    // 1. HR Owner Rose publishes HR Leave Policy v1 (ORG-wide)
    const hrDoc = await uploadAndPublishSample('tok-hr-owner', 'hr-leave-policy-v1', {
      departmentId: 'dept_hr',
      audience: 'ORG',
      policyKey: 'hr-leave-policy',
      version: '1.0',
    });

    // 2. HR Owner uploads a PENDING_APPROVAL DOCX guide (must NEVER appear in Q&A prompts)
    const pendingDoc = await uploadAndPublishSample('tok-hr-owner', 'it-software-access-guide', {
      departmentId: 'dept_hr',
      audience: 'ORG',
      version: '0.9',
      publish: false,
    });

    // 3. Finance Owner publishes Finance Budget XLSX as DEPARTMENT-only (Finance employees only!)
    const finDeptDoc = await uploadAndPublishSample('tok-fin-owner', 'project-budget-2026', {
      departmentId: 'dept_fin',
      audience: 'DEPARTMENT',
      version: '1.0',
    });

    // Employee in IT asks about annual leave -> gets grounded answer citing hrDoc
    const itAskRes = await fetch(`${baseUrl}/api/ask`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Firebase-Auth': 'tok-emp-it',
      },
      body: JSON.stringify({ question: 'How many annual leave days and carryover days apply?' }),
    });
    expect(itAskRes.status).toBe(200);
    const itAnswer = ((await itAskRes.json()) as { data: AskResponse }).data;
    expect(itAnswer.status).toBe('ANSWERED');
    expect(itAnswer.citations.length).toBeGreaterThan(0);
    expect(itAnswer.citations.some((c) => c.documentId === hrDoc.id)).toBe(true);
    // Ensure pendingDoc & finDeptDoc were NEVER passed to Gemini prompt
    expect(lastPromptedPassages.some((p) => p.document.id === pendingDoc.id)).toBe(false);
    expect(lastPromptedPassages.some((p) => p.document.id === finDeptDoc.id)).toBe(false);

    // Employee in IT asks about Finance travel meal limit (which is DEPARTMENT=Finance) -> INSUFFICIENT_EVIDENCE
    const crossDeptAskRes = await fetch(`${baseUrl}/api/ask`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Firebase-Auth': 'tok-emp-it',
      },
      body: JSON.stringify({ question: 'What is the daily meal and travel budget reimbursement?' }),
    });
    expect(crossDeptAskRes.status).toBe(200);
    const crossDeptAnswer = ((await crossDeptAskRes.json()) as { data: AskResponse }).data;
    expect(crossDeptAnswer.status).toBe('INSUFFICIENT_EVIDENCE');
    expect(crossDeptAnswer.canEscalate).toBe(true);
    expect(crossDeptAnswer.suggestedDepartmentId).toBe('dept_fin');

    // Hallucinated citation refId (e.g. [S99] not in retrieved chunks) is stripped -> safe insufficient evidence
    mockAnswerMode = 'HALLUCINATE_REF';
    const hallucinationRes = await fetch(`${baseUrl}/api/ask`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Firebase-Auth': 'tok-emp-hr',
      },
      body: JSON.stringify({ question: 'How many annual leave days do we have?' }),
    });
    expect(hallucinationRes.status).toBe(200);
    const hallucinationData = ((await hallucinationRes.json()) as { data: AskResponse }).data;
    expect(hallucinationData.status).toBe('INSUFFICIENT_EVIDENCE');
    expect(hallucinationData.citations.length).toBe(0);
  });

  it('Phase 4 Escalation Lifecycle -> Approved Q&A Publishing closes the self-improving loop into Phase 3 Search', async () => {
    // 1. Employee Emma hits an unanswered question and creates an Escalation
    const escCreateRes = await fetch(`${baseUrl}/api/escalations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Firebase-Auth': 'tok-emp-hr',
      },
      body: JSON.stringify({
        targetDepartmentId: 'dept_fin',
        question: 'Can contractors claim carry-over sabbatical meal stipends?',
        contextNotes: 'Asking for Q4 contractor onboarding',
      }),
    });
    expect(escCreateRes.status).toBe(201);
    const esc = ((await escCreateRes.json()) as { data: { escalation: EscalationTicket } }).data
      .escalation;
    expect(esc.status).toBe('OPEN');

    // 2. Admin routes escalation to HR Dept & assigns Rose Lavanya
    const routeRes = await fetch(`${baseUrl}/api/escalations/${esc.id}/route`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Firebase-Auth': 'tok-admin',
      },
      body: JSON.stringify({
        targetDepartmentId: 'dept_hr',
        assignedOwnerUid: 'uid_hr_owner',
      }),
    });
    expect(routeRes.status).toBe(200);
    const routed = ((await routeRes.json()) as { data: { escalation: EscalationTicket } }).data
      .escalation;
    expect(routed.targetDepartmentId).toBe('dept_hr');
    expect(routed.assignedOwnerUid).toBe('uid_hr_owner');

    // Security check: Employee cannot resolve escalation, Admin cannot resolve escalation, Cross-dept Finance Owner cannot resolve HR escalation
    for (const badToken of ['tok-emp-hr', 'tok-admin', 'tok-fin-owner']) {
      const deniedRes = await fetch(`${baseUrl}/api/escalations/${esc.id}/resolve`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Firebase-Auth': badToken,
        },
        body: JSON.stringify({ resolutionAnswer: 'Unauthorized resolution' }),
      });
      expect(deniedRes.status).toBe(403);
    }

    // 3. HR Owner Rose claims & requests clarification
    const clarifyRes = await fetch(`${baseUrl}/api/escalations/${esc.id}/clarify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Firebase-Auth': 'tok-hr-owner',
      },
      body: JSON.stringify({ clarificationPrompt: 'Is the contractor full-time or part-time?' }),
    });
    expect(clarifyRes.status).toBe(200);
    const clarified = ((await clarifyRes.json()) as { data: { escalation: EscalationTicket } }).data
      .escalation;
    expect(clarified.status).toBe('NEEDS_CLARIFICATION');

    // 4. Original requester replies
    const replyRes = await fetch(`${baseUrl}/api/escalations/${esc.id}/reply`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Firebase-Auth': 'tok-emp-hr',
      },
      body: JSON.stringify({ reply: 'Full-time 12-month contract in Engineering.' }),
    });
    expect(replyRes.status).toBe(200);
    const replied = ((await replyRes.json()) as { data: { escalation: EscalationTicket } }).data
      .escalation;
    expect(replied.status).toBe('IN_REVIEW');

    // 5. HR Owner resolves and publishes as Approved Q&A (ORG-wide)
    const resolveRes = await fetch(`${baseUrl}/api/escalations/${esc.id}/resolve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Firebase-Auth': 'tok-hr-owner',
      },
      body: JSON.stringify({
        resolutionAnswer: 'Full-time 12-month contractors do not receive sabbatical stipends, but may claim standard client-approved per diem up to USD 60 per day.',
        publishAsApprovedQa: true,
        qaTitle: 'Contractor Sabbatical & Per Diem Guidance',
        qaAudience: 'ORG',
      }),
    });
    expect(resolveRes.status).toBe(200);
    const resolvedData = (
      (await resolveRes.json()) as {
        data: { escalation: EscalationTicket; publishedDocument: KnowledgeDocument };
      }
    ).data;
    expect(resolvedData.escalation.status).toBe('RESOLVED');
    expect(resolvedData.publishedDocument.status).toBe('PUBLISHED');
    expect(resolvedData.publishedDocument.category).toBe('APPROVED_QA');
    expect(resolvedData.escalation.publishedDocId).toBe(resolvedData.publishedDocument.id);

    // 6. Self-improving loop: Next employee asking that exact question gets the Approved Q&A cited!
    const followUpAskRes = await fetch(`${baseUrl}/api/ask`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Firebase-Auth': 'tok-emp-it',
      },
      body: JSON.stringify({ question: 'Can contractors claim carry-over sabbatical stipends?' }),
    });
    expect(followUpAskRes.status).toBe(200);
    const followUpData = ((await followUpAskRes.json()) as { data: AskResponse }).data;
    expect(followUpData.status).toBe('ANSWERED');
    expect(
      followUpData.citations.some((c) => c.documentId === resolvedData.publishedDocument.id)
    ).toBe(true);
  });

  it('Phase 5 Saved Answers Freshness Detection & Scoped Insights Fidelity', async () => {
    // 1. HR Owner publishes HR Leave Policy v1 & Emma asks & saves answer
    const v1Doc = await uploadAndPublishSample('tok-hr-owner', 'hr-leave-policy-v1', {
      departmentId: 'dept_hr',
      audience: 'ORG',
      policyKey: 'hr-leave-policy',
      version: '1.0',
    });

    const askRes = await fetch(`${baseUrl}/api/ask`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Firebase-Auth': 'tok-emp-hr',
      },
      body: JSON.stringify({ question: 'How many annual leave days do we get?' }),
    });
    const askData = ((await askRes.json()) as { data: AskResponse }).data;
    expect(askData.status).toBe('ANSWERED');

    const saveRes = await fetch(`${baseUrl}/api/saved-answers`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Firebase-Auth': 'tok-emp-hr',
      },
      body: JSON.stringify({
        title: 'Annual Leave Allowance',
        question: askData.question,
        answerText: askData.answer,
        citations: askData.citations.map((c) => ({
          documentId: c.documentId,
          documentTitle: c.documentTitle,
          documentVersion: c.documentVersion,
          departmentId: c.departmentId,
          departmentName: c.departmentName,
          sourceType: c.sourceType,
          chunkId: c.chunkId,
          locatorLabel: c.locator.label,
          excerpt: c.excerpt,
          contentHash: '',
        })),
        qaLogId: askData.qaLogId,
      }),
    });
    expect(saveRes.status).toBe(201);
    const savedId = ((await saveRes.json()) as { data: { savedAnswer: { id: string } } }).data
      .savedAnswer.id;

    // 2. Initially freshness is CURRENT
    const list1 = await fetch(`${baseUrl}/api/saved-answers`, {
      headers: { 'X-Firebase-Auth': 'tok-emp-hr' },
    });
    const saved1 = ((await list1.json()) as { data: { savedAnswers: SavedAnswerView[] } }).data
      .savedAnswers[0];
    expect(saved1.freshness).toBe('CURRENT');

    // Privacy check: another user cannot see or delete Emma's saved answer
    const otherListRes = await fetch(`${baseUrl}/api/saved-answers`, {
      headers: { 'X-Firebase-Auth': 'tok-emp-it' },
    });
    expect(
      ((await otherListRes.json()) as { data: { savedAnswers: SavedAnswerView[] } }).data
        .savedAnswers.length
    ).toBe(0);

    const crossDeleteRes = await fetch(`${baseUrl}/api/saved-answers/${savedId}`, {
      method: 'DELETE',
      headers: { 'X-Firebase-Auth': 'tok-emp-it' },
    });
    expect(crossDeleteRes.status).toBe(403);

    // 3. HR Owner publishes v2 superseding v1 (using hr-leave-policy-v2 fixture)
    const v2Doc = await uploadAndPublishSample('tok-hr-owner', 'hr-leave-policy-v2', {
      departmentId: 'dept_hr',
      audience: 'ORG',
      policyKey: 'hr-leave-policy',
      version: '2.0',
      supersedesId: v1Doc.id,
    });

    // Freshness check automatically detects SUPERSEDED & links replacement v2Doc!
    const list2 = await fetch(`${baseUrl}/api/saved-answers`, {
      headers: { 'X-Firebase-Auth': 'tok-emp-hr' },
    });
    const saved2 = ((await list2.json()) as { data: { savedAnswers: SavedAnswerView[] } }).data
      .savedAnswers[0];
    expect(saved2.freshness).toBe('SUPERSEDED');
    expect(saved2.notices[0].replacementDocId).toBe(v2Doc.id);
    expect(saved2.notices[0].replacementVersion).toBe('2.0');

    // 4. Delete private saved answer cleanly
    const delRes = await fetch(`${baseUrl}/api/saved-answers/${savedId}`, {
      method: 'DELETE',
      headers: { 'X-Firebase-Auth': 'tok-emp-hr' },
    });
    expect(delRes.status).toBe(200);

    // 5. Role-scoped Insights: Employee gets 403, Finance Owner gets only Finance dept, Admin gets org-wide
    const empInsights = await fetch(`${baseUrl}/api/insights`, {
      headers: { 'X-Firebase-Auth': 'tok-emp-hr' },
    });
    expect(empInsights.status).toBe(403);

    const finInsightsRes = await fetch(`${baseUrl}/api/insights`, {
      headers: { 'X-Firebase-Auth': 'tok-fin-owner' },
    });
    expect(finInsightsRes.status).toBe(200);
    const finInsights = ((await finInsightsRes.json()) as { data: InsightsPayload }).data;
    expect(finInsights.scope).toBe('DEPARTMENT');
    expect(finInsights.scopedDepartmentIds).toEqual(['dept_fin']);
    // HR docs should not inflate Finance Owner's scoped counts
    expect(finInsights.summary.publishedDocs).toBe(0);

    const adminInsightsRes = await fetch(`${baseUrl}/api/insights`, {
      headers: { 'X-Firebase-Auth': 'tok-admin' },
    });
    expect(adminInsightsRes.status).toBe(200);
    const adminInsights = ((await adminInsightsRes.json()) as { data: InsightsPayload }).data;
    expect(adminInsights.scope).toBe('ORG');
    expect(adminInsights.summary.publishedDocs).toBe(1);
    expect(adminInsights.summary.totalQuestionsAsked).toBeGreaterThanOrEqual(1);
  });

  it('Verification: Health reports phase=5 and Admin escalation queue returns active owner candidates', async () => {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    expect(healthRes.status).toBe(200);
    const health = ((await healthRes.json()) as { data: { phase: number } }).data;
    expect(health.phase).toBe(5);

    const queueRes = await fetch(`${baseUrl}/api/escalations/queue`, {
      headers: { 'X-Firebase-Auth': 'tok-admin' },
    });
    expect(queueRes.status).toBe(200);
    const queue = ((await queueRes.json()) as { data: EscalationQueuePayload }).data;
    expect(queue.ownerCandidates.some((o) => o.uid === 'uid_hr_owner')).toBe(true);
    expect(queue.ownerCandidates.some((o) => o.uid === 'uid_fin_owner')).toBe(true);
  });
});
