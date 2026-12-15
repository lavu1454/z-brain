import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Pencil,
  Plus,
  RefreshCw,
  UserPlus,
  X,
} from 'lucide-react';
import type {
  AuditLog,
  Department,
  Invitation,
  Member,
  Organization,
  Role,
} from '../../shared/types';
import { api, ApiClientError } from '../lib/apiClient';

type AdminTab = 'members' | 'invitations' | 'departments' | 'organisation';

const ROLE_LABELS: Record<Role, string> = {
  ADMIN: 'Administrator',
  OWNER: 'Knowledge Owner',
  EMPLOYEE: 'Employee',
};

function formatDate(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

interface PeopleDepartmentsViewProps {
  organization: Organization;
  currentMember: Member;
  departments: Department[];
  onRefreshSession: () => Promise<void>;
}

export function PeopleDepartmentsView({
  organization,
  currentMember,
  departments,
  onRefreshSession,
}: PeopleDepartmentsViewProps) {
  const [activeTab, setActiveTab] = useState<AdminTab>('members');
  const [members, setMembers] = useState<Member[]>([]);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Invite form state
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<Role>('EMPLOYEE');
  const [inviteDeptId, setInviteDeptId] = useState(departments[0]?.id || '');
  const [inviteOwnerDepts, setInviteOwnerDepts] = useState<string[]>([]);
  const [inviting, setInviting] = useState(false);

  // Create department state
  const [deptName, setDeptName] = useState('');
  const [deptDesc, setDeptDesc] = useState('');
  const [creatingDept, setCreatingDept] = useState(false);

  // Edit member modal/panel state
  const [editingMember, setEditingMember] = useState<Member | null>(null);
  const [editRole, setEditRole] = useState<Role>('EMPLOYEE');
  const [editDeptId, setEditDeptId] = useState('');
  const [editOwnerDepts, setEditOwnerDepts] = useState<string[]>([]);
  const [editActive, setEditActive] = useState(true);
  const [savingMember, setSavingMember] = useState(false);

  // Org rename state
  const [orgNameInput, setOrgNameInput] = useState(organization.name);
  const [savingOrg, setSavingOrg] = useState(false);

  // Revoke/toggle busy tracking
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    setOrgNameInput(organization.name);
  }, [organization.name]);

  useEffect(() => {
    if (!inviteDeptId && departments.length > 0) {
      const activeFirst = departments.find((d) => d.active) || departments[0];
      setInviteDeptId(activeFirst.id);
    }
  }, [departments, inviteDeptId]);

  const deptMap = useMemo(() => {
    const map = new Map<string, Department>();
    for (const d of departments) {
      map.set(d.id, d);
    }
    return map;
  }, [departments]);

  const activeDepartments = useMemo(
    () => departments.filter((d) => d.active),
    [departments]
  );

  const loadAdminData = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [usersRes, invitesRes, logsRes] = await Promise.all([
        api.getUsers(),
        api.getInvitations(),
        api.getAuditLogs(),
      ]);
      setMembers(usersRes.members);
      setInvitations(invitesRes.invitations);
      setAuditLogs(logsRes.auditLogs);
    } catch (err) {
      const msg =
        err instanceof ApiClientError
          ? err.message
          : 'Unable to load organisation directory data.';
      setLoadError(msg);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAdminData();
  }, [loadAdminData]);

  function openEditMember(member: Member) {
    setEditingMember(member);
    setEditRole(member.role);
    setEditDeptId(member.departmentId);
    setEditOwnerDepts(member.ownerDepartmentIds);
    setEditActive(member.active);
    setBanner(null);
  }

  function toggleDeptInList(list: string[], deptId: string): string[] {
    return list.includes(deptId) ? list.filter((id) => id !== deptId) : [...list, deptId];
  }

  async function handleInviteSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (inviting) return;
    setBanner(null);

    if (!inviteDeptId) {
      setBanner({ type: 'error', text: 'Create or select an active department first.' });
      return;
    }

    setInviting(true);
    try {
      const ownerScope =
        inviteRole === 'OWNER'
          ? inviteOwnerDepts.length > 0
            ? inviteOwnerDepts
            : [inviteDeptId]
          : [];
      const res = await api.inviteUser({
        email: inviteEmail.trim(),
        role: inviteRole,
        departmentId: inviteDeptId,
        ownerDepartmentIds: ownerScope,
      });
      setInvitations((prev) => [res.invitation, ...prev]);
      setInviteEmail('');
      setInviteRole('EMPLOYEE');
      setInviteOwnerDepts([]);
      setBanner({
        type: 'success',
        text: `Invitation issued for ${res.invitation.emailLower} as ${ROLE_LABELS[res.invitation.role]}.`,
      });
      void loadAdminData();
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof ApiClientError ? err.message : 'Unable to send invitation.',
      });
    } finally {
      setInviting(false);
    }
  }

  async function handleRevokeInvitation(invitationId: string) {
    if (busyId) return;
    setBusyId(invitationId);
    setBanner(null);
    try {
      const res = await api.revokeInvitation(invitationId);
      setInvitations((prev) =>
        prev.map((inv) => (inv.id === invitationId ? res.invitation : inv))
      );
      setBanner({ type: 'success', text: `Revoked invitation for ${res.invitation.emailLower}.` });
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof ApiClientError ? err.message : 'Unable to revoke invitation.',
      });
    } finally {
      setBusyId(null);
    }
  }

  async function handleSaveMember(e: React.FormEvent) {
    e.preventDefault();
    if (!editingMember || savingMember) return;
    setSavingMember(true);
    setBanner(null);
    try {
      const res = await api.updateUser(editingMember.uid, {
        role: editRole,
        departmentId: editDeptId,
        ownerDepartmentIds:
          editRole === 'OWNER'
            ? editOwnerDepts.length > 0
              ? editOwnerDepts
              : [editDeptId]
            : [],
        active: editActive,
      });
      setMembers((prev) => prev.map((m) => (m.uid === res.member.uid ? res.member : m)));
      const editedSelf = editingMember.uid === currentMember.uid;
      setEditingMember(null);
      setBanner({
        type: 'success',
        text: `Updated access for ${res.member.displayName}.`,
      });
      if (editedSelf) {
        await onRefreshSession();
      }
      void loadAdminData();
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof ApiClientError ? err.message : 'Unable to update member.',
      });
    } finally {
      setSavingMember(false);
    }
  }

  async function handleCreateDepartment(e: React.FormEvent) {
    e.preventDefault();
    if (creatingDept) return;
    setBanner(null);
    setCreatingDept(true);
    try {
      const res = await api.createDepartment({
        name: deptName.trim(),
        description: deptDesc.trim(),
      });
      setDeptName('');
      setDeptDesc('');
      setBanner({ type: 'success', text: `Created department "${res.department.name}".` });
      await onRefreshSession();
      void loadAdminData();
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof ApiClientError ? err.message : 'Unable to create department.',
      });
    } finally {
      setCreatingDept(false);
    }
  }

  async function handleToggleDepartment(dept: Department) {
    if (busyId) return;
    setBusyId(dept.id);
    setBanner(null);
    try {
      const res = await api.updateDepartment(dept.id, { active: !dept.active });
      setBanner({
        type: 'success',
        text: `${res.department.name} is now ${res.department.active ? 'active' : 'inactive'}.`,
      });
      await onRefreshSession();
      void loadAdminData();
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof ApiClientError ? err.message : 'Unable to update department.',
      });
    } finally {
      setBusyId(null);
    }
  }

  async function handleSaveOrgName(e: React.FormEvent) {
    e.preventDefault();
    if (savingOrg) return;
    setSavingOrg(true);
    setBanner(null);
    try {
      await api.updateOrganization(orgNameInput.trim());
      setBanner({ type: 'success', text: 'Organisation name updated.' });
      await onRefreshSession();
      void loadAdminData();
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof ApiClientError ? err.message : 'Unable to update organisation.',
      });
    } finally {
      setSavingOrg(false);
    }
  }

  const pendingCount = invitations.filter((i) => i.status === 'PENDING').length;

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            People & Departments
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Manage verified organisation members, role-bound invitations, and department scopes.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            void onRefreshSession();
            void loadAdminData();
          }}
          disabled={loading}
          className="inline-flex items-center gap-2 self-start px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60 transition-colors whitespace-nowrap"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {/* Segmented control tabs */}
      <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
        {(
          [
            ['members', `Members (${members.length})`],
            ['invitations', `Invitations (${pendingCount} pending)`],
            ['departments', `Departments (${departments.length})`],
            ['organisation', 'Organisation & Audit'],
          ] as Array<[AdminTab, string]>
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => {
              setActiveTab(id);
              setBanner(null);
            }}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap tabular-nums ${
              activeTab === id
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {banner && (
        <div
          role={banner.type === 'error' ? 'alert' : 'status'}
          className={`flex items-start justify-between gap-3 rounded-lg border px-4 py-3 text-sm ${
            banner.type === 'error'
              ? 'border-red-200 bg-red-50 text-red-800'
              : 'border-teal-200 bg-teal-50 text-teal-900'
          }`}
        >
          <div className="flex items-start gap-2.5">
            {banner.type === 'error' ? (
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-red-600" />
            ) : (
              <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0 text-teal-700" />
            )}
            <span>{banner.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setBanner(null)}
            aria-label="Dismiss message"
            className="text-current opacity-60 hover:opacity-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {loadError && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-white p-6 flex items-center justify-between gap-4"
        >
          <div className="text-sm text-red-800">{loadError}</div>
          <button
            type="button"
            onClick={() => void loadAdminData()}
            className="px-3.5 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap"
          >
            Retry
          </button>
        </div>
      )}

      {/* TAB 1: MEMBERS */}
      {activeTab === 'members' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Active & Disabled Members</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Disabling a member immediately revokes both API and database access.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setActiveTab('invitations')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-teal-700 rounded-lg hover:bg-teal-800 transition-colors whitespace-nowrap"
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>Invite member</span>
            </button>
          </div>

          {loading ? (
            <div className="p-6 space-y-3">
              {[1, 2, 3].map((n) => (
                <div key={n} className="h-11 rounded-lg bg-slate-100 animate-pulse" />
              ))}
            </div>
          ) : members.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              No members found in this organisation yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-600">
                    <th className="py-3 px-6">Member</th>
                    <th className="py-3 px-4">Role</th>
                    <th className="py-3 px-4">Department</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-6 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-sm">
                  {members.map((m) => {
                    const dept = deptMap.get(m.departmentId);
                    const ownerNames = m.ownerDepartmentIds
                      .map((id) => deptMap.get(id)?.name || id)
                      .join(', ');
                    const isSelf = m.uid === currentMember.uid;
                    return (
                      <tr key={m.uid} className="hover:bg-slate-50/60 transition-colors">
                        <td className="py-3.5 px-6">
                          <div className="font-medium text-slate-900">
                            {m.displayName}
                            {isSelf && (
                              <span className="ml-2 text-xs font-normal text-slate-500">(You)</span>
                            )}
                          </div>
                          <div className="text-xs text-slate-500">{m.verifiedEmail}</div>
                        </td>
                        <td className="py-3.5 px-4 text-slate-800">
                          <div>{ROLE_LABELS[m.role]}</div>
                          {m.role === 'OWNER' && ownerNames && (
                            <div className="text-xs text-slate-500 mt-0.5">
                              Owns: {ownerNames}
                            </div>
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-slate-700">
                          {dept?.name || m.departmentId}
                        </td>
                        <td className="py-3.5 px-4">
                          <span
                            className={`text-xs font-medium ${
                              m.active ? 'text-emerald-700' : 'text-red-700'
                            }`}
                          >
                            {m.active ? 'Active' : 'Disabled'}
                          </span>
                        </td>
                        <td className="py-3.5 px-6 text-right">
                          <button
                            type="button"
                            onClick={() => openEditMember(m)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors"
                          >
                            <Pencil className="w-3 h-3" />
                            <span>Edit</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {editingMember && (
            <div className="border-t border-slate-200 bg-slate-50 p-6">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Edit member — {editingMember.displayName}
                  </h3>
                  <p className="text-xs text-slate-500">{editingMember.verifiedEmail}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setEditingMember(null)}
                  className="text-slate-500 hover:text-slate-900"
                  aria-label="Close editor"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <form onSubmit={handleSaveMember} className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">Role</label>
                  <select
                    value={editRole}
                    disabled={editingMember.uid === currentMember.uid}
                    onChange={(e) => setEditRole(e.target.value as Role)}
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 disabled:bg-slate-100"
                  >
                    <option value="EMPLOYEE">Employee</option>
                    <option value="OWNER">Knowledge Owner</option>
                    <option value="ADMIN">Administrator</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Primary department
                  </label>
                  <select
                    value={editDeptId}
                    onChange={(e) => setEditDeptId(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900"
                  >
                    {departments.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                        {!d.active ? ' (Inactive)' : ''}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Account status
                  </label>
                  <select
                    value={editActive ? 'active' : 'disabled'}
                    disabled={editingMember.uid === currentMember.uid}
                    onChange={(e) => setEditActive(e.target.value === 'active')}
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 disabled:bg-slate-100"
                  >
                    <option value="active">Active</option>
                    <option value="disabled">Disabled</option>
                  </select>
                </div>

                {editRole === 'OWNER' && (
                  <div className="sm:col-span-3">
                    <span className="block text-xs font-medium text-slate-700 mb-2">
                      Managed departments (Knowledge Owner publishing scope)
                    </span>
                    <div className="flex flex-wrap gap-2">
                      {departments.map((d) => {
                        const checked = editOwnerDepts.includes(d.id);
                        return (
                          <label
                            key={d.id}
                            className={`inline-flex items-center gap-2 px-3 py-1.5 text-xs rounded-lg border cursor-pointer transition-colors ${
                              checked
                                ? 'border-teal-700 bg-teal-50 text-teal-900 font-medium'
                                : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setEditOwnerDepts((prev) => toggleDeptInList(prev, d.id))
                              }
                              className="accent-teal-700"
                            />
                            <span>{d.name}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="sm:col-span-3 flex items-center justify-end gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={() => setEditingMember(null)}
                    className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingMember}
                    className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-60"
                  >
                    {savingMember ? 'Saving...' : 'Save changes'}
                  </button>
                </div>
              </form>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: INVITATIONS */}
      {activeTab === 'invitations' && (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-xl p-6">
            <h2 className="text-base font-semibold text-slate-900">Invite a team member</h2>
            <p className="mt-1 text-xs text-slate-500">
              Invitations bind a verified email address to an organisation role and department. When
              the invited user signs in with that verified email, membership activates automatically.
            </p>

            <form onSubmit={handleInviteSubmit} className="mt-5 grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label htmlFor="inv-email" className="block text-xs font-medium text-slate-700 mb-1.5">
                  Email address
                </label>
                <input
                  id="inv-email"
                  type="email"
                  required
                  maxLength={254}
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  placeholder="colleague@company.com"
                  className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:border-teal-700 focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="inv-role" className="block text-xs font-medium text-slate-700 mb-1.5">
                  Role
                </label>
                <select
                  id="inv-role"
                  value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value as Role)}
                  className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:border-teal-700 focus:outline-none"
                >
                  <option value="EMPLOYEE">Employee</option>
                  <option value="OWNER">Knowledge Owner</option>
                  <option value="ADMIN">Administrator</option>
                </select>
              </div>

              <div>
                <label htmlFor="inv-dept" className="block text-xs font-medium text-slate-700 mb-1.5">
                  Department
                </label>
                <select
                  id="inv-dept"
                  value={inviteDeptId}
                  onChange={(e) => setInviteDeptId(e.target.value)}
                  className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:border-teal-700 focus:outline-none"
                >
                  {activeDepartments.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </div>

              {inviteRole === 'OWNER' && (
                <div className="sm:col-span-3">
                  <span className="block text-xs font-medium text-slate-700 mb-2">
                    Departments this Knowledge Owner may publish for (defaults to primary department)
                  </span>
                  <div className="flex flex-wrap gap-2">
                    {activeDepartments.map((d) => {
                      const checked = inviteOwnerDepts.includes(d.id);
                      return (
                        <label
                          key={d.id}
                          className={`inline-flex items-center gap-2 px-3 py-1.5 text-xs rounded-lg border cursor-pointer transition-colors ${
                            checked
                              ? 'border-teal-700 bg-teal-50 text-teal-900 font-medium'
                              : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setInviteOwnerDepts((prev) => toggleDeptInList(prev, d.id))
                            }
                            className="accent-teal-700"
                          />
                          <span>{d.name}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="sm:col-span-3 flex justify-end">
                <button
                  type="submit"
                  disabled={inviting || activeDepartments.length === 0}
                  className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-teal-700 rounded-lg hover:bg-teal-800 disabled:opacity-60 transition-colors"
                >
                  <UserPlus className="w-4 h-4" />
                  <span>{inviting ? 'Issuing invitation...' : 'Create invitation'}</span>
                </button>
              </div>
            </form>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200">
              <h2 className="text-base font-semibold text-slate-900">Invitation History</h2>
            </div>

            {loading ? (
              <div className="p-6 space-y-3">
                {[1, 2].map((n) => (
                  <div key={n} className="h-11 rounded-lg bg-slate-100 animate-pulse" />
                ))}
              </div>
            ) : invitations.length === 0 ? (
              <div className="p-10 text-center text-sm text-slate-500">
                No invitations issued yet. Use the form above to invite employees or knowledge owners.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-600">
                      <th className="py-3 px-6">Invited email</th>
                      <th className="py-3 px-4">Assigned role</th>
                      <th className="py-3 px-4">Department</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-4">Created</th>
                      <th className="py-3 px-6 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-sm">
                    {invitations.map((inv) => (
                      <tr key={inv.id} className="hover:bg-slate-50/60 transition-colors">
                        <td className="py-3.5 px-6 font-medium text-slate-900">{inv.emailLower}</td>
                        <td className="py-3.5 px-4 text-slate-700">{ROLE_LABELS[inv.role]}</td>
                        <td className="py-3.5 px-4 text-slate-700">
                          {deptMap.get(inv.departmentId)?.name || inv.departmentId}
                        </td>
                        <td className="py-3.5 px-4">
                          <span
                            className={`text-xs font-medium ${
                              inv.status === 'PENDING'
                                ? 'text-amber-700'
                                : inv.status === 'ACCEPTED'
                                  ? 'text-emerald-700'
                                  : 'text-slate-500'
                            }`}
                          >
                            {inv.status === 'PENDING'
                              ? 'Pending'
                              : inv.status === 'ACCEPTED'
                                ? 'Accepted'
                                : 'Revoked'}
                          </span>
                        </td>
                        <td className="py-3.5 px-4 text-xs text-slate-500 font-mono tabular-nums">
                          {formatDate(inv.createdAt)}
                        </td>
                        <td className="py-3.5 px-6 text-right">
                          {inv.status === 'PENDING' ? (
                            <button
                              type="button"
                              disabled={busyId === inv.id}
                              onClick={() => void handleRevokeInvitation(inv.id)}
                              className="px-3 py-1.5 text-xs font-medium text-red-700 bg-white border border-red-200 rounded-md hover:bg-red-50 disabled:opacity-60 transition-colors"
                            >
                              {busyId === inv.id ? 'Revoking...' : 'Revoke'}
                            </button>
                          ) : (
                            <span className="text-xs text-slate-400">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: DEPARTMENTS */}
      {activeTab === 'departments' && (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-xl p-6">
            <h2 className="text-base font-semibold text-slate-900">Add a department</h2>
            <p className="mt-1 text-xs text-slate-500">
              Departments scope document visibility, knowledge ownership, and escalation routing.
            </p>
            <form onSubmit={handleCreateDepartment} className="mt-5 grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="dept-name" className="block text-xs font-medium text-slate-700 mb-1.5">
                  Department name
                </label>
                <input
                  id="dept-name"
                  type="text"
                  required
                  minLength={2}
                  maxLength={100}
                  value={deptName}
                  onChange={(e) => setDeptName(e.target.value)}
                  placeholder="Human Resources"
                  className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:border-teal-700 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="dept-desc" className="block text-xs font-medium text-slate-700 mb-1.5">
                  Description (optional)
                </label>
                <input
                  id="dept-desc"
                  type="text"
                  maxLength={300}
                  value={deptDesc}
                  onChange={(e) => setDeptDesc(e.target.value)}
                  placeholder="Leave policies, onboarding, and employee benefits"
                  className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:border-teal-700 focus:outline-none"
                />
              </div>
              <div className="sm:col-span-2 flex justify-end">
                <button
                  type="submit"
                  disabled={creatingDept}
                  className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-60 transition-colors"
                >
                  <Plus className="w-4 h-4" />
                  <span>{creatingDept ? 'Adding...' : 'Add department'}</span>
                </button>
              </div>
            </form>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200">
              <h2 className="text-base font-semibold text-slate-900">Organisation Departments</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-600">
                    <th className="py-3 px-6">Department</th>
                    <th className="py-3 px-4">Description</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-6 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-sm">
                  {departments.map((d) => (
                    <tr key={d.id} className="hover:bg-slate-50/60 transition-colors">
                      <td className="py-3.5 px-6 font-medium text-slate-900">{d.name}</td>
                      <td className="py-3.5 px-4 text-slate-600">{d.description || '—'}</td>
                      <td className="py-3.5 px-4">
                        <span
                          className={`text-xs font-medium ${
                            d.active ? 'text-emerald-700' : 'text-slate-500'
                          }`}
                        >
                          {d.active ? 'Active' : 'Inactive'}
                        </span>
                      </td>
                      <td className="py-3.5 px-6 text-right">
                        <button
                          type="button"
                          disabled={busyId === d.id}
                          onClick={() => void handleToggleDepartment(d)}
                          className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-60 transition-colors"
                        >
                          {busyId === d.id
                            ? 'Updating...'
                            : d.active
                              ? 'Deactivate'
                              : 'Activate'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: ORGANISATION & AUDIT */}
      {activeTab === 'organisation' && (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-xl p-6">
            <h2 className="text-base font-semibold text-slate-900">Organisation Settings</h2>
            <form onSubmit={handleSaveOrgName} className="mt-4 flex flex-col sm:flex-row gap-3 max-w-xl">
              <input
                type="text"
                required
                minLength={2}
                maxLength={120}
                value={orgNameInput}
                onChange={(e) => setOrgNameInput(e.target.value)}
                aria-label="Organisation name"
                className="flex-1 px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:border-teal-700 focus:outline-none"
              />
              <button
                type="submit"
                disabled={savingOrg || orgNameInput.trim() === organization.name}
                className="px-4 py-2 text-sm font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                {savingOrg ? 'Saving...' : 'Save name'}
              </button>
            </form>
            <p className="mt-3 text-xs text-slate-500 font-mono">
              Organisation ID: {organization.id}
            </p>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200">
              <h2 className="text-base font-semibold text-slate-900">Governance Audit Log</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Append-only administrative activity log (no confidential document content stored).
              </p>
            </div>
            {auditLogs.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                No audit events recorded yet.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-600">
                      <th className="py-3 px-6">Time</th>
                      <th className="py-3 px-4">Action</th>
                      <th className="py-3 px-4">Summary</th>
                      <th className="py-3 px-6 text-right">Outcome</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-xs">
                    {auditLogs.map((log) => (
                      <tr key={log.id} className="hover:bg-slate-50/60">
                        <td className="py-3 px-6 text-slate-500 font-mono tabular-nums whitespace-nowrap">
                          {formatDate(log.timestamp)}
                        </td>
                        <td className="py-3 px-4 font-medium text-slate-800 whitespace-nowrap">
                          {log.action}
                        </td>
                        <td className="py-3 px-4 text-slate-600">{log.summary}</td>
                        <td className="py-3 px-6 text-right font-medium text-emerald-700">
                          {log.outcome}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
