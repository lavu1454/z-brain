import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  GitBranch,
  Loader2,
  MessageSquarePlus,
  RefreshCw,
} from 'lucide-react';
import type {
  Department,
  EscalationQueuePayload,
  EscalationStatus,
  EscalationTicket,
  Member,
} from '../../shared/types';
import { api, ApiClientError } from '../lib/apiClient';
import { SourceViewerDrawer } from './SourceViewerDrawer';

type EscalationsViewMode = 'my_requests' | 'routing_queue' | 'owner_review';

interface EscalationsViewProps {
  mode: EscalationsViewMode;
  currentMember: Member;
  departments: Department[];
}

const STATUS_LABEL: Record<EscalationStatus, string> = {
  OPEN: 'Open',
  IN_REVIEW: 'In Review',
  NEEDS_CLARIFICATION: 'Needs Clarification',
  RESOLVED: 'Resolved',
  REJECTED: 'Rejected',
};

export function EscalationsView({
  mode,
  currentMember,
  departments,
}: EscalationsViewProps) {
  const activeDepts = departments.filter((d) => d.active);
  const deptNameMap = new Map(departments.map((d) => [d.id, d.name]));

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [tickets, setTickets] = useState<EscalationTicket[]>([]);
  const [ownerCandidates, setOwnerCandidates] = useState<EscalationQueuePayload['ownerCandidates']>(
    []
  );

  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIVE' | EscalationStatus>('ALL');
  const [busyId, setBusyId] = useState<string | null>(null);

  // Employee: new manual request form
  const [showNewForm, setShowNewForm] = useState(false);
  const [newDeptId, setNewDeptId] = useState(
    activeDepts.find((d) => d.id === currentMember.departmentId)?.id ||
      activeDepts[0]?.id ||
      currentMember.departmentId
  );
  const [newQuestion, setNewQuestion] = useState('');
  const [newContext, setNewContext] = useState('');
  const [creating, setCreating] = useState(false);

  // Employee reply draft per ticket
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});

  // Admin routing drafts per ticket
  const [routeDeptDrafts, setRouteDeptDrafts] = useState<Record<string, string>>({});
  const [routeOwnerDrafts, setRouteOwnerDrafts] = useState<Record<string, string>>({});

  // Owner action modal/panel state per ticket
  const [activeAction, setActiveAction] = useState<{
    ticketId: string;
    kind: 'clarify' | 'resolve' | 'reject';
  } | null>(null);
  const [clarifyPrompt, setClarifyPrompt] = useState('');
  const [rejectReason, setRejectReason] = useState('');
  const [resolutionAnswer, setResolutionAnswer] = useState('');
  const [publishAsQa, setPublishAsQa] = useState(true);
  const [qaTitle, setQaTitle] = useState('');
  const [qaAudience, setQaAudience] = useState<'ORG' | 'DEPARTMENT' | 'RESTRICTED'>('ORG');

  const [viewerDocId, setViewerDocId] = useState<string | null>(null);

  async function loadTickets() {
    setLoading(true);
    setError(null);
    try {
      if (mode === 'my_requests') {
        const res = await api.getMyEscalations();
        setTickets(res.escalations);
      } else {
        const res = await api.getEscalationQueue();
        setTickets(res.escalations);
        setOwnerCandidates(res.ownerCandidates);
        const deptInit: Record<string, string> = {};
        const ownerInit: Record<string, string> = {};
        for (const t of res.escalations) {
          deptInit[t.id] = t.targetDepartmentId;
          ownerInit[t.id] = t.assignedOwnerUid || '';
        }
        setRouteDeptDrafts(deptInit);
        setRouteOwnerDrafts(ownerInit);
      }
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : 'Unable to load escalation requests. Please try again.'
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    setActiveAction(null);
    setNotice(null);
    setError(null);
    setClarifyPrompt('');
    setResolutionAnswer('');
    setRejectReason('');
    void loadTickets();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  async function handleCreateManual(e: React.FormEvent) {
    e.preventDefault();
    if (newQuestion.trim().length < 3) return;
    setCreating(true);
    setError(null);
    try {
      await api.createEscalation({
        targetDepartmentId: newDeptId,
        question: newQuestion.trim(),
        contextNotes: newContext.trim(),
      });
      setNewQuestion('');
      setNewContext('');
      setShowNewForm(false);
      setNotice('Escalation request submitted to the selected department.');
      await loadTickets();
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : 'Unable to create escalation request.'
      );
    } finally {
      setCreating(false);
    }
  }

  async function handleReplyClarification(ticketId: string) {
    const reply = (replyDrafts[ticketId] || '').trim();
    if (reply.length < 2) return;
    setBusyId(ticketId);
    setError(null);
    try {
      await api.replyEscalation(ticketId, reply);
      setReplyDrafts((prev) => ({ ...prev, [ticketId]: '' }));
      setNotice('Your clarification reply has been sent to the Knowledge Owner.');
      await loadTickets();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to send reply.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleAdminRoute(ticketId: string) {
    const targetDepartmentId = routeDeptDrafts[ticketId];
    if (!targetDepartmentId) return;
    setBusyId(ticketId);
    setError(null);
    try {
      await api.routeEscalation(ticketId, {
        targetDepartmentId,
        assignedOwnerUid: routeOwnerDrafts[ticketId] || '',
      });
      setNotice('Escalation routing updated.');
      await loadTickets();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to route escalation.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleOwnerClaim(ticketId: string) {
    setBusyId(ticketId);
    setError(null);
    try {
      await api.claimEscalation(ticketId);
      setNotice('Escalation claimed and moved to In Review.');
      await loadTickets();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to claim escalation.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleOwnerSubmitAction(e: React.FormEvent, ticket: EscalationTicket) {
    e.preventDefault();
    if (!activeAction || activeAction.ticketId !== ticket.id) return;
    setBusyId(ticket.id);
    setError(null);

    try {
      if (activeAction.kind === 'clarify') {
        await api.clarifyEscalation(ticket.id, clarifyPrompt.trim());
        setNotice('Clarification request sent to the employee.');
      } else if (activeAction.kind === 'reject') {
        await api.rejectEscalation(ticket.id, rejectReason.trim());
        setNotice('Escalation rejected with explanation.');
      } else {
        const res = await api.resolveEscalation(ticket.id, {
          resolutionAnswer: resolutionAnswer.trim(),
          publishAsApprovedQa: publishAsQa,
          qaTitle: qaTitle.trim() || undefined,
          qaAudience,
        });
        setNotice(
          res.publishedDocument
            ? `Escalation resolved and published as "${res.publishedDocument.title}" in the Knowledge Hub.`
            : 'Escalation resolved and delivered to the requester.'
        );
      }
      setActiveAction(null);
      setClarifyPrompt('');
      setRejectReason('');
      setResolutionAnswer('');
      await loadTickets();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to update escalation.');
    } finally {
      setBusyId(null);
    }
  }

  const filteredTickets = tickets.filter((t) => {
    if (statusFilter === 'ALL') return true;
    if (statusFilter === 'ACTIVE') {
      return t.status === 'OPEN' || t.status === 'IN_REVIEW' || t.status === 'NEEDS_CLARIFICATION';
    }
    return t.status === statusFilter;
  });

  const heading =
    mode === 'routing_queue'
      ? 'Escalation Routing Queue'
      : mode === 'owner_review'
        ? 'Escalated Questions'
        : 'My Escalated Requests';

  const subtitle =
    mode === 'routing_queue'
      ? 'Route unassigned or misdirected escalations to active department Knowledge Owners.'
      : mode === 'owner_review'
        ? 'Review questions escalated to your departments, request clarification, or resolve and publish Approved Q&As.'
        : 'Track questions you escalated to Knowledge Owners, reply to clarification requests, and read verified answers.';

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <section className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8">
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900">{heading}</h1>
            <p className="mt-1.5 text-sm text-slate-600 max-w-2xl">{subtitle}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void loadTickets()}
              className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Refresh</span>
            </button>

            {mode === 'my_requests' && (
              <button
                type="button"
                onClick={() => setShowNewForm((prev) => !prev)}
                className="inline-flex items-center gap-1.5 min-h-[40px] px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg whitespace-nowrap"
              >
                <MessageSquarePlus className="w-3.5 h-3.5" />
                <span>{showNewForm ? 'Close Form' : 'New Escalation'}</span>
              </button>
            )}
          </div>
        </div>

        {/* Status Filter Bar */}
        <div className="mt-5 flex flex-wrap items-center gap-1.5 p-1 bg-slate-100 rounded-lg w-fit">
          {(
            [
              { id: 'ALL', label: 'All' },
              { id: 'ACTIVE', label: 'Active' },
              { id: 'NEEDS_CLARIFICATION', label: 'Needs Clarification' },
              { id: 'RESOLVED', label: 'Resolved' },
              { id: 'REJECTED', label: 'Rejected' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setStatusFilter(tab.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                statusFilter === tab.id
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {showNewForm && mode === 'my_requests' && (
          <form
            onSubmit={handleCreateManual}
            className="mt-5 pt-5 border-t border-slate-200 space-y-4"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="new-esc-dept"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Target Department
                </label>
                <select
                  id="new-esc-dept"
                  value={newDeptId}
                  onChange={(e) => setNewDeptId(e.target.value)}
                  className="w-full h-10 px-3 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600"
                >
                  {activeDepts.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label
                  htmlFor="new-esc-ctx"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Additional Context (optional)
                </label>
                <input
                  id="new-esc-ctx"
                  type="text"
                  maxLength={1000}
                  value={newContext}
                  onChange={(e) => setNewContext(e.target.value)}
                  placeholder="Share scenario or reference details..."
                  className="w-full h-10 px-3 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600"
                />
              </div>
            </div>
            <div>
              <label
                htmlFor="new-esc-q"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Question for Knowledge Owner
              </label>
              <textarea
                id="new-esc-q"
                rows={3}
                required
                minLength={3}
                maxLength={1000}
                value={newQuestion}
                onChange={(e) => setNewQuestion(e.target.value)}
                placeholder="Describe what policy clarification or operational detail you need..."
                className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowNewForm(false)}
                className="min-h-[40px] px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creating || newQuestion.trim().length < 3}
                className="min-h-[40px] px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg disabled:opacity-50"
              >
                {creating ? 'Submitting...' : 'Submit Escalation'}
              </button>
            </div>
          </form>
        )}
      </section>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 px-5 py-4 text-sm text-rose-900 flex items-start gap-3"
        >
          <AlertCircle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
          <p>{error}</p>
        </div>
      )}

      {notice && (
        <div className="rounded-xl border border-teal-200 bg-teal-50 px-5 py-4 text-sm text-teal-950 flex items-center gap-2.5">
          <CheckCircle2 className="w-5 h-5 text-teal-700 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {loading ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 flex items-center justify-center gap-3 text-sm text-slate-500">
          <Loader2 className="w-5 h-5 animate-spin text-teal-700" />
          <span>Loading escalations...</span>
        </div>
      ) : filteredTickets.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-500">
          No escalation requests match the selected filter.
        </div>
      ) : (
        <div className="space-y-4">
          {filteredTickets.map((ticket) => {
            const deptName = deptNameMap.get(ticket.targetDepartmentId) || ticket.targetDepartmentId;
            const isBusy = busyId === ticket.id;
            const isActive =
              ticket.status === 'OPEN' ||
              ticket.status === 'IN_REVIEW' ||
              ticket.status === 'NEEDS_CLARIFICATION';

            const routingDeptId = routeDeptDrafts[ticket.id] || ticket.targetDepartmentId;
            const matchingOwners = ownerCandidates.filter((o) =>
              o.ownerDepartmentIds.includes(routingDeptId)
            );

            return (
              <article
                key={ticket.id}
                className="bg-white border border-slate-200 rounded-xl p-6 space-y-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span
                        className={`font-medium ${
                          ticket.status === 'RESOLVED'
                            ? 'text-teal-700'
                            : ticket.status === 'REJECTED'
                              ? 'text-rose-700'
                              : ticket.status === 'NEEDS_CLARIFICATION'
                                ? 'text-amber-700'
                                : 'text-slate-800'
                        }`}
                      >
                        {STATUS_LABEL[ticket.status]}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{deptName}</span>
                      <span aria-hidden="true">·</span>
                      <span>Requested by {ticket.requesterName}</span>
                      {ticket.createdAt && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            {ticket.createdAt.slice(0, 10)}
                          </span>
                        </>
                      )}
                    </div>
                    <h2 className="text-base font-semibold text-slate-900 break-words">
                      {ticket.question}
                    </h2>
                  </div>

                  {ticket.publishedDocId && (
                    <button
                      type="button"
                      onClick={() => setViewerDocId(ticket.publishedDocId)}
                      className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 hover:bg-teal-100 rounded-lg whitespace-nowrap shrink-0"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>View Approved Q&amp;A</span>
                    </button>
                  )}
                </div>

                {ticket.contextNotes && (
                  <p className="text-xs text-slate-600">
                    Context: {ticket.contextNotes}
                  </p>
                )}

                {ticket.clarificationPrompt && (
                  <div className="pt-3 border-t border-slate-100 text-sm">
                    <p className="text-xs font-medium text-amber-800">
                      Knowledge Owner Clarification Request
                    </p>
                    <p className="mt-1 text-slate-800">{ticket.clarificationPrompt}</p>
                  </div>
                )}

                {ticket.clarificationReply && (
                  <div className="pt-3 border-t border-slate-100 text-sm">
                    <p className="text-xs font-medium text-slate-600">Requester Clarification</p>
                    <p className="mt-1 text-slate-800">{ticket.clarificationReply}</p>
                  </div>
                )}

                {ticket.resolutionAnswer && (
                  <div className="pt-3 border-t border-slate-100 text-sm">
                    <p className="text-xs font-medium text-teal-800">Verified Resolution</p>
                    <p className="mt-1 text-slate-800 whitespace-pre-wrap leading-relaxed">
                      {ticket.resolutionAnswer}
                    </p>
                  </div>
                )}

                {ticket.rejectionReason && (
                  <div className="pt-3 border-t border-slate-100 text-sm">
                    <p className="text-xs font-medium text-rose-700">Rejection Reason</p>
                    <p className="mt-1 text-slate-800">{ticket.rejectionReason}</p>
                  </div>
                )}

                {/* Employee Reply Action */}
                {mode === 'my_requests' &&
                  ticket.status === 'NEEDS_CLARIFICATION' &&
                  ticket.requesterUid === currentMember.uid && (
                    <div className="pt-3 border-t border-slate-100 space-y-2.5">
                      <label
                        htmlFor={`reply-${ticket.id}`}
                        className="block text-xs font-medium text-slate-700"
                      >
                        Provide Clarification
                      </label>
                      <div className="flex flex-col sm:flex-row gap-2">
                        <input
                          id={`reply-${ticket.id}`}
                          type="text"
                          value={replyDrafts[ticket.id] || ''}
                          onChange={(e) =>
                            setReplyDrafts((prev) => ({ ...prev, [ticket.id]: e.target.value }))
                          }
                          placeholder="Enter clarification for the Knowledge Owner..."
                          className="flex-1 h-10 px-3 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600"
                        />
                        <button
                          type="button"
                          disabled={isBusy || (replyDrafts[ticket.id] || '').trim().length < 2}
                          onClick={() => void handleReplyClarification(ticket.id)}
                          className="min-h-[40px] px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg disabled:opacity-50 whitespace-nowrap"
                        >
                          {isBusy ? 'Sending...' : 'Send Reply'}
                        </button>
                      </div>
                    </div>
                  )}

                {/* Admin Routing Controls */}
                {mode === 'routing_queue' && isActive && (
                  <div className="pt-3 border-t border-slate-100 flex flex-col lg:flex-row lg:items-end gap-3">
                    <div className="flex-1">
                      <label className="block text-xs font-medium text-slate-600 mb-1">
                        Route Department
                      </label>
                      <select
                        value={routingDeptId}
                        onChange={(e) => {
                          const nextDept = e.target.value;
                          setRouteDeptDrafts((prev) => ({ ...prev, [ticket.id]: nextDept }));
                          setRouteOwnerDrafts((prev) => ({ ...prev, [ticket.id]: '' }));
                        }}
                        className="w-full h-10 px-3 text-sm bg-white border border-slate-200 rounded-lg text-slate-900"
                      >
                        {activeDepts.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="flex-1">
                      <label className="block text-xs font-medium text-slate-600 mb-1">
                        Assign Knowledge Owner
                      </label>
                      <select
                        value={routeOwnerDrafts[ticket.id] || ''}
                        onChange={(e) =>
                          setRouteOwnerDrafts((prev) => ({
                            ...prev,
                            [ticket.id]: e.target.value,
                          }))
                        }
                        className="w-full h-10 px-3 text-sm bg-white border border-slate-200 rounded-lg text-slate-900"
                      >
                        <option value="">Unassigned (any department owner)</option>
                        {matchingOwners.map((o) => (
                          <option key={o.uid} value={o.uid}>
                            {o.displayName}
                          </option>
                        ))}
                      </select>
                    </div>

                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleAdminRoute(ticket.id)}
                      className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg disabled:opacity-50 whitespace-nowrap"
                    >
                      <GitBranch className="w-3.5 h-3.5" />
                      <span>{isBusy ? 'Saving...' : 'Apply Routing'}</span>
                    </button>
                  </div>
                )}

                {/* Knowledge Owner Review Actions */}
                {mode === 'owner_review' && isActive && (
                  <div className="pt-3 border-t border-slate-100 space-y-4">
                    <div className="flex flex-wrap gap-2">
                      {ticket.status === 'OPEN' && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleOwnerClaim(ticket.id)}
                          className="min-h-[40px] px-4 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap"
                        >
                          Claim for Review
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setActiveAction({ ticketId: ticket.id, kind: 'resolve' });
                          setQaTitle(`Approved Q&A: ${ticket.question.slice(0, 95)}`);
                          setQaAudience('ORG');
                          setPublishAsQa(true);
                        }}
                        className="min-h-[40px] px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg whitespace-nowrap"
                      >
                        Resolve &amp; Answer
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setActiveAction({ ticketId: ticket.id, kind: 'clarify' })
                        }
                        className="min-h-[40px] px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap"
                      >
                        Request Clarification
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setActiveAction({ ticketId: ticket.id, kind: 'reject' })
                        }
                        className="min-h-[40px] px-4 py-2 text-xs font-medium text-rose-700 bg-white border border-rose-200 hover:bg-rose-50 rounded-lg whitespace-nowrap"
                      >
                        Reject
                      </button>
                    </div>

                    {activeAction?.ticketId === ticket.id && (
                      <form
                        onSubmit={(e) => void handleOwnerSubmitAction(e, ticket)}
                        className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-3"
                      >
                        {activeAction.kind === 'clarify' && (
                          <div>
                            <label className="block text-xs font-medium text-slate-700 mb-1.5">
                              Clarification Question for Requester
                            </label>
                            <textarea
                              rows={2}
                              required
                              minLength={3}
                              maxLength={800}
                              value={clarifyPrompt}
                              onChange={(e) => setClarifyPrompt(e.target.value)}
                              placeholder="Ask what extra context or policy scope you need..."
                              className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg"
                            />
                          </div>
                        )}

                        {activeAction.kind === 'reject' && (
                          <div>
                            <label className="block text-xs font-medium text-slate-700 mb-1.5">
                              Rejection Reason
                            </label>
                            <textarea
                              rows={2}
                              required
                              minLength={3}
                              maxLength={400}
                              value={rejectReason}
                              onChange={(e) => setRejectReason(e.target.value)}
                              placeholder="Explain why this request cannot be fulfilled..."
                              className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg"
                            />
                          </div>
                        )}

                        {activeAction.kind === 'resolve' && (
                          <div className="space-y-3">
                            <div>
                              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                                Authoritative Answer
                              </label>
                              <textarea
                                rows={3}
                                required
                                minLength={3}
                                maxLength={4000}
                                value={resolutionAnswer}
                                onChange={(e) => setResolutionAnswer(e.target.value)}
                                placeholder="Write the verified policy or operational answer..."
                                className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg"
                              />
                            </div>

                            <label className="flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={publishAsQa}
                                onChange={(e) => setPublishAsQa(e.target.checked)}
                                className="rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                              />
                              <span>
                                Also publish as Approved Q&amp;A in Knowledge Hub (searchable in
                                Ask Z-Brain)
                              </span>
                            </label>

                            {publishAsQa && (
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                <div>
                                  <label className="block text-xs font-medium text-slate-600 mb-1">
                                    Approved Q&amp;A Title
                                  </label>
                                  <input
                                    type="text"
                                    maxLength={160}
                                    value={qaTitle}
                                    onChange={(e) => setQaTitle(e.target.value)}
                                    className="w-full h-10 px-3 text-sm bg-white border border-slate-200 rounded-lg"
                                  />
                                </div>
                                <div>
                                  <label className="block text-xs font-medium text-slate-600 mb-1">
                                    Approved Q&amp;A Audience
                                  </label>
                                    <select
                                      value={qaAudience}
                                      onChange={(e) =>
                                        setQaAudience(e.target.value as 'ORG' | 'DEPARTMENT' | 'RESTRICTED')
                                      }
                                      className="w-full h-10 px-3 text-sm bg-white border border-slate-200 rounded-lg"
                                    >
                                      <option value="ORG">Organisation-wide</option>
                                      <option value="DEPARTMENT">Department-only ({deptName})</option>
                                      <option value="RESTRICTED">Restricted (Requester &amp; Owner only)</option>
                                    </select>
                                </div>
                              </div>
                            )}
                          </div>
                        )}

                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setActiveAction(null)}
                            className="min-h-[38px] px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg"
                          >
                            Cancel
                          </button>
                          <button
                            type="submit"
                            disabled={isBusy}
                            className="min-h-[38px] px-4 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg disabled:opacity-50"
                          >
                            {isBusy
                              ? 'Saving...'
                              : activeAction.kind === 'resolve'
                                ? publishAsQa
                                  ? 'Resolve & Publish Q&A'
                                  : 'Save Resolution'
                                : activeAction.kind === 'clarify'
                                  ? 'Send Clarification'
                                  : 'Confirm Rejection'}
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      <SourceViewerDrawer documentId={viewerDocId} onClose={() => setViewerDocId(null)} />
    </div>
  );
}
