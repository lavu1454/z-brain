import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// In-memory store faithfully modeling Firestore paths & server timestamps for Express integration tests
const store = new Map<string, Record<string, unknown>>();

function resetStore() {
  store.clear();
}

const TOKEN_USERS: Record<
  string,
  { uid: string; emailLower: string; emailVerified: boolean; displayName: string }
> = {
  'tok-bootstrap-admin': {
    uid: 'uid_admin_1',
    emailLower: 'kee8165.001@gmail.com',
    emailVerified: true,
    displayName: 'Alex Admin',
  },
  'tok-unverified-admin': {
    uid: 'uid_spoof_admin',
    emailLower: 'kee8165.001@gmail.com',
    emailVerified: false,
    displayName: 'Spoofed Admin',
  },
  'tok-uninvited': {
    uid: 'uid_uninvited_1',
    emailLower: 'outsider@example.com',
    emailVerified: true,
    displayName: 'Outsider User',
  },
  'tok-hr-owner': {
    uid: 'uid_hr_owner',
    emailLower: 'hr.owner@novatech.example',
    emailVerified: true,
    displayName: 'Hannah HR',
  },
  'tok-emp-1': {
    uid: 'uid_emp_1',
    emailLower: 'employee1@novatech.example',
    emailVerified: true,
    displayName: 'Ethan Employee',
  },
  'tok-org2-admin': {
    uid: 'uid_org2_admin',
    emailLower: 'admin@otherorg.example',
    emailVerified: true,
    displayName: 'Other Org Admin',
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
          if (rest.includes('/')) continue; // direct children only
          const matches = filters.every((f) => {
            if (f.op === 'EQUAL') return doc[f.field] === f.value;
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
  };
});

import { createExpressApp } from '../server.ts';

let server: http.Server;
let baseUrl: string;

async function reqJson(
  path: string,
  options: {
    method?: string;
    token?: string;
    useCustomHeader?: boolean;
    webClient?: boolean;
    body?: unknown;
  } = {}
) {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.token) {
    if (options.useCustomHeader) {
      headers['X-Firebase-Auth'] = options.token;
    } else {
      headers.Authorization = `Bearer ${options.token}`;
    }
  }
  if (options.webClient) {
    headers['X-ZBrain-Client'] = 'web';
  }
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${path}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const json = (await res.json()) as Record<string, any>;
  return { status: res.status, headers: res.headers, json };
}

beforeAll(async () => {
  const app = createExpressApp();
  server = app.listen(0);
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  resetStore();
});

describe('Phase 1 Express API Acceptance Tests', () => {
  it('GET /api/health returns minimal public status without secrets', async () => {
    const { status, json } = await reqJson('/api/health');
    expect(status).toBe(200);
    expect(json.data.service).toBe('z-brain');
    expect(json.data.phase).toBeGreaterThanOrEqual(1);
    expect(json.data.firebaseConfigured).toBe(true);
    expect(JSON.stringify(json)).not.toContain('AIza');
    expect(JSON.stringify(json)).not.toContain('kee8165');
  });

  it('accepts X-Firebase-Auth header and recovers idempotently from partial bootstrap records without duplicates', async () => {
    const now = new Date().toISOString();
    // Simulate a partial prior bootstrap where org and dept exist, but member & userDirectory are missing
    store.set('organizations/org_nova_tech', {
      id: 'org_nova_tech',
      name: 'Nova Technologies',
      active: true,
      createdBy: 'uid_admin_1',
      createdAt: now,
      updatedAt: now,
    });
    store.set('organizations/org_nova_tech/departments/dept_general', {
      id: 'dept_general',
      orgId: 'org_nova_tech',
      name: 'General Operations',
      description: 'Default department',
      active: true,
      createdBy: 'uid_admin_1',
      createdAt: now,
      updatedAt: now,
    });

    const recovered = await reqJson('/api/me', {
      token: 'tok-bootstrap-admin',
      useCustomHeader: true,
    });
    expect(recovered.status).toBe(200);
    expect(recovered.json.data.member.role).toBe('ADMIN');
    expect(recovered.json.data.organization.id).toBe('org_nova_tech');
    expect(store.has('userDirectory/uid_admin_1')).toBe(true);
    expect(store.has('organizations/org_nova_tech/members/uid_admin_1')).toBe(true);

    // Repeated sign-in creates no duplicate orgs, departments, or members
    const repeat = await reqJson('/api/me', {
      token: 'tok-bootstrap-admin',
      useCustomHeader: true,
    });
    expect(repeat.status).toBe(200);
    expect(repeat.json.data.departments.length).toBe(1);
  });

  it('Acceptance #1 & #2: Only verified configured bootstrap admin creates org; unverified spoof and uninvited users are denied', async () => {
    // Unauthenticated denied
    const unauth = await reqJson('/api/me');
    expect(unauth.status).toBe(401);

    // Email spoof with email_verified: false denied
    const spoof = await reqJson('/api/me', { token: 'tok-unverified-admin' });
    expect(spoof.status).toBe(403);
    expect(spoof.json.error.code).toBe('EMAIL_NOT_VERIFIED');

    // Uninvited verified user denied (no first-user-admin fallback)
    const uninvited = await reqJson('/api/me', { token: 'tok-uninvited' });
    expect(uninvited.status).toBe(403);
    expect(uninvited.json.error.code).toBe('NOT_INVITED');
    expect(store.size).toBe(0);

    // Configured verified bootstrap admin succeeds atomically
    const adminMe = await reqJson('/api/me', { token: 'tok-bootstrap-admin' });
    expect(adminMe.status).toBe(200);
    expect(adminMe.json.data.bootstrappedNow).toBe(true);
    expect(adminMe.json.data.member.role).toBe('ADMIN');
    expect(adminMe.json.data.organization.id).toBe('org_nova_tech');
    expect(adminMe.json.data.departments.length).toBe(1);

    // Subsequent refresh/call persists without re-bootstrapping (Acceptance #8)
    const adminReload = await reqJson('/api/me', { token: 'tok-bootstrap-admin' });
    expect(adminReload.status).toBe(200);
    expect(adminReload.json.data.bootstrappedNow).toBe(false);
    expect(adminReload.json.data.member.role).toBe('ADMIN');
  });

  it('Acceptance #3 & #4: Invited users receive exact assigned role/department; Employees blocked from Admin APIs', async () => {
    await reqJson('/api/me', { token: 'tok-bootstrap-admin' });

    // Admin creates HR department
    const hrDeptRes = await reqJson('/api/departments', {
      method: 'POST',
      token: 'tok-bootstrap-admin',
      body: { name: 'Human Resources', description: 'HR policies and onboarding' },
    });
    expect(hrDeptRes.status).toBe(201);
    const hrDeptId = hrDeptRes.json.data.department.id;

    // Admin invites HR Owner and Employee 1
    const ownerInv = await reqJson('/api/admin/invite', {
      method: 'POST',
      token: 'tok-bootstrap-admin',
      body: {
        email: 'hr.owner@novatech.example',
        role: 'OWNER',
        departmentId: hrDeptId,
        ownerDepartmentIds: [hrDeptId],
      },
    });
    expect(ownerInv.status).toBe(201);

    const empInv = await reqJson('/api/admin/invite', {
      method: 'POST',
      token: 'tok-bootstrap-admin',
      body: {
        email: 'employee1@novatech.example',
        role: 'EMPLOYEE',
        departmentId: hrDeptId,
      },
    });
    expect(empInv.status).toBe(201);

    // HR Owner claims invite
    const ownerMe = await reqJson('/api/me', { token: 'tok-hr-owner' });
    expect(ownerMe.status).toBe(200);
    expect(ownerMe.json.data.acceptedInvitationNow).toBe(true);
    expect(ownerMe.json.data.member.role).toBe('OWNER');
    expect(ownerMe.json.data.member.departmentId).toBe(hrDeptId);
    expect(ownerMe.json.data.member.ownerDepartmentIds).toEqual([hrDeptId]);

    // Employee claims invite
    const empMe = await reqJson('/api/me', { token: 'tok-emp-1' });
    expect(empMe.status).toBe(200);
    expect(empMe.json.data.member.role).toBe('EMPLOYEE');
    expect(empMe.json.data.member.departmentId).toBe(hrDeptId);
    expect(empMe.json.data.member.ownerDepartmentIds).toEqual([]);

    // Employee CANNOT access Admin routes even via direct API calls
    const empUsers = await reqJson('/api/admin/users', { token: 'tok-emp-1' });
    expect(empUsers.status).toBe(403);

    const empInviteAttempt = await reqJson('/api/admin/invite', {
      method: 'POST',
      token: 'tok-emp-1',
      body: { email: 'rogue@example.com', role: 'ADMIN', departmentId: hrDeptId },
    });
    expect(empInviteAttempt.status).toBe(403);

    const empSelfEscalate = await reqJson('/api/admin/users/uid_emp_1', {
      method: 'PATCH',
      token: 'tok-emp-1',
      body: { role: 'ADMIN' },
    });
    expect(empSelfEscalate.status).toBe(403);

    const empCreateDept = await reqJson('/api/departments', {
      method: 'POST',
      token: 'tok-emp-1',
      body: { name: 'Shadow Dept' },
    });
    expect(empCreateDept.status).toBe(403);

    // Owner also CANNOT access Admin user management
    const ownerAdminCheck = await reqJson('/api/admin/users', { token: 'tok-hr-owner' });
    expect(ownerAdminCheck.status).toBe(403);
  });

  it('Acceptance #6 & #9: Cross-organisation isolation enforced and disabled accounts lose access immediately', async () => {
    await reqJson('/api/me', { token: 'tok-bootstrap-admin' });
    await reqJson('/api/admin/invite', {
      method: 'POST',
      token: 'tok-bootstrap-admin',
      body: {
        email: 'employee1@novatech.example',
        role: 'EMPLOYEE',
        departmentId: 'dept_general',
      },
    });
    await reqJson('/api/me', { token: 'tok-emp-1' });

    // Seed a second separate organisation directly in store
    const now = new Date().toISOString();
    store.set('organizations/org_other', {
      id: 'org_other',
      name: 'Other Corp',
      active: true,
      createdBy: 'uid_org2_admin',
      createdAt: now,
      updatedAt: now,
    });
    store.set('organizations/org_other/departments/dept_secret', {
      id: 'dept_secret',
      orgId: 'org_other',
      name: 'Secret Dept',
      description: '',
      active: true,
      createdBy: 'uid_org2_admin',
      createdAt: now,
      updatedAt: now,
    });
    store.set('organizations/org_other/members/uid_org2_admin', {
      uid: 'uid_org2_admin',
      orgId: 'org_other',
      verifiedEmail: 'admin@otherorg.example',
      displayName: 'Other Org Admin',
      role: 'ADMIN',
      departmentId: 'dept_secret',
      ownerDepartmentIds: [],
      active: true,
      invitationId: '',
      createdAt: now,
      updatedAt: now,
    });
    store.set('userDirectory/uid_org2_admin', {
      uid: 'uid_org2_admin',
      orgId: 'org_other',
      createdAt: now,
      updatedAt: now,
    });

    // Org2 admin cannot see or modify Org1 member uid_emp_1
    const crossOrgUsers = await reqJson('/api/admin/users', { token: 'tok-org2-admin' });
    expect(crossOrgUsers.status).toBe(200);
    expect(crossOrgUsers.json.data.members.map((m: { uid: string }) => m.uid)).toEqual([
      'uid_org2_admin',
    ]);

    const crossOrgPatch = await reqJson('/api/admin/users/uid_emp_1', {
      method: 'PATCH',
      token: 'tok-org2-admin',
      body: { active: false },
    });
    expect(crossOrgPatch.status).toBe(404);

    // Org1 admin disables uid_emp_1 -> subsequent protected calls immediately fail with 403 ACCOUNT_DISABLED
    const disableRes = await reqJson('/api/admin/users/uid_emp_1', {
      method: 'PATCH',
      token: 'tok-bootstrap-admin',
      body: { active: false },
    });
    expect(disableRes.status).toBe(200);
    expect(disableRes.json.data.member.active).toBe(false);

    const disabledDeptCall = await reqJson('/api/departments', { token: 'tok-emp-1' });
    expect(disabledDeptCall.status).toBe(403);
    expect(disabledDeptCall.json.error.code).toBe('ACCOUNT_DISABLED');

    const disabledMeCall = await reqJson('/api/me', { token: 'tok-emp-1' });
    expect(disabledMeCall.status).toBe(403);
    expect(disabledMeCall.json.error.code).toBe('ACCOUNT_DISABLED');
  });

  it('Auth Regression: preserves raw 403 for direct callers, uses proxy-safe 422+X-ZBrain-Status for web SPA, and passes all Admin endpoints via X-Firebase-Auth', async () => {
    // 1. Direct caller without X-ZBrain-Client receives raw HTTP 403 + X-ZBrain-Server + X-ZBrain-Status
    const directDenied = await reqJson('/api/me', {
      token: 'tok-uninvited',
      useCustomHeader: true,
    });
    expect(directDenied.status).toBe(403);
    expect(directDenied.headers.get('x-zbrain-server')).toBe('1');
    expect(directDenied.headers.get('x-zbrain-status')).toBe('403');
    expect(directDenied.json.error.code).toBe('NOT_INVITED');
    expect(directDenied.json.error.httpStatus).toBeUndefined();

    // 2. Web SPA caller with X-ZBrain-Client: web receives proxy-safe HTTP 422 so nginx error_page 403 never strips JSON
    const webUninvited = await reqJson('/api/me', {
      token: 'tok-uninvited',
      useCustomHeader: true,
      webClient: true,
    });
    expect(webUninvited.status).toBe(422);
    expect(webUninvited.headers.get('x-zbrain-server')).toBe('1');
    expect(webUninvited.headers.get('x-zbrain-status')).toBe('403');
    expect(webUninvited.json.error.code).toBe('NOT_INVITED');
    expect(webUninvited.json.error.httpStatus).toBe(403);

    const webUnverified = await reqJson('/api/me', {
      token: 'tok-unverified-admin',
      useCustomHeader: true,
      webClient: true,
    });
    expect(webUnverified.status).toBe(422);
    expect(webUnverified.headers.get('x-zbrain-status')).toBe('403');
    expect(webUnverified.json.error.code).toBe('EMAIL_NOT_VERIFIED');

    // 3. Admin bootstrap + reload persistence + People/Departments/Invitations/Audit Logs via X-Firebase-Auth + X-ZBrain-Client: web
    const adminMe = await reqJson('/api/me', {
      token: 'tok-bootstrap-admin',
      useCustomHeader: true,
      webClient: true,
    });
    expect(adminMe.status).toBe(200);
    expect(adminMe.headers.get('x-zbrain-server')).toBe('1');
    expect(adminMe.json.data.member.role).toBe('ADMIN');

    const adminReload = await reqJson('/api/me', {
      token: 'tok-bootstrap-admin',
      useCustomHeader: true,
      webClient: true,
    });
    expect(adminReload.status).toBe(200);
    expect(adminReload.json.data.bootstrappedNow).toBe(false);

    for (const endpoint of [
      '/api/departments',
      '/api/admin/users',
      '/api/admin/invitations',
      '/api/admin/audit-logs',
    ]) {
      const res = await reqJson(endpoint, {
        token: 'tok-bootstrap-admin',
        useCustomHeader: true,
        webClient: true,
      });
      expect(res.status, `Expected 200 on ${endpoint}`).toBe(200);
      expect(res.headers.get('x-zbrain-server')).toBe('1');
    }
  });

  it('Frontend Regression Guard: enforces X-Firebase-Auth only (zero Authorization: Bearer) and unified 401 refresh retry in src/', () => {
    const srcDir = path.resolve(process.cwd(), 'src');
    const collectedFiles: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(ts|tsx|js|jsx)$/.test(entry.name)) collectedFiles.push(full);
      }
    };
    walk(srcDir);
    expect(collectedFiles.length).toBeGreaterThan(0);

    for (const filePath of collectedFiles) {
      const content = fs.readFileSync(filePath, 'utf8');
      const withoutComments = content
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
      expect(
        withoutComments,
        `Frontend file ${path.relative(process.cwd(), filePath)} must never send Authorization: Bearer`
      ).not.toMatch(/['"]Authorization['"]\s*:|Authorization:\s*Bearer|headers\s*\.\s*Authorization|headers\[['"]Authorization['"]\]/i);
    }

    const apiClientContent = fs.readFileSync(path.join(srcDir, 'lib/apiClient.ts'), 'utf8');
    expect(apiClientContent).toContain('executeAuthenticatedFetch');
    expect(apiClientContent).toContain("'X-Firebase-Auth'");
    expect(apiClientContent).toContain("'X-ZBrain-Client': 'web'");
    expect(apiClientContent).toContain('getIdToken(true)');
    expect(apiClientContent).toContain("response.headers.get('X-ZBrain-Server')");
  });
});

