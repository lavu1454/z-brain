import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  BookmarkCheck,
  CheckCircle2,
  ExternalLink,
  History,
  Loader2,
  Send,
  ShieldCheck,
} from 'lucide-react';
import type {
  AskResponse,
  Department,
  Member,
  QaCitation,
  QaInteractionLog,
  SavedCitationSnapshot,
} from '../../shared/types';
import { api, ApiClientError } from '../lib/apiClient';
import { SourceViewerDrawer } from './SourceViewerDrawer';

interface AskZBrainViewProps {
  currentMember: Member;
  departments: Department[];
  initialQuestion?: string | null;
  onConsumeInitialQuestion?: () => void;
  onNavigateToSection?: (section: 'my_requests' | 'saved_answers') => void;
}

const STARTER_QUESTIONS = [
  'How many paid annual leave days do full-time employees receive and how many days carry over?',
  'What are the VPN, SSO, and MFA security requirements for accessing company systems?',
  'What is the daily meal and hotel reimbursement limit for business travel?',
  'Which server racks or hardware inventory items are assigned to Engineering?',
];

function CitationStructuredTable({ citation }: { citation: QaCitation }) {
  if (!citation.structuredRows || citation.structuredRows.length === 0) return null;
  const cols = Array.from(
    new Set(
      citation.structuredRows.flatMap((row) =>
        Object.keys(row).filter((k) => k !== '_rowNumber')
      )
    )
  );
  if (cols.length === 0) return null;

  return (
    <div className="mt-3 overflow-x-auto border border-slate-200 rounded-lg">
      <table className="min-w-full divide-y divide-slate-200 text-xs">
        <thead className="bg-slate-50">
          <tr>
            {cols.map((col) => (
              <th
                key={col}
                className="px-3 py-2 text-left font-medium text-slate-600 whitespace-nowrap"
              >
                {col}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 bg-white">
          {citation.structuredRows.slice(0, 6).map((row, idx) => (
            <tr key={idx}>
              {cols.map((col) => {
                const val = row[col];
                const isNum = typeof val === 'number';
                return (
                  <td
                    key={col}
                    className={`px-3 py-1.5 text-slate-800 whitespace-nowrap ${
                      isNum ? 'font-mono tabular-nums text-right' : 'text-left'
                    }`}
                  >
                    {val === null || val === undefined ? '—' : String(val)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function AskZBrainView({
  currentMember,
  departments,
  initialQuestion,
  onConsumeInitialQuestion,
  onNavigateToSection,
}: AskZBrainViewProps) {
  const activeDepts = departments.filter((d) => d.active);

  const [question, setQuestion] = useState('');
  const [departmentFilter, setDepartmentFilter] = useState('');
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorRetryable, setErrorRetryable] = useState(false);
  const [result, setResult] = useState<AskResponse | null>(null);

  const [history, setHistory] = useState<QaInteractionLog[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);

  const [savingAnswer, setSavingAnswer] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const [escalateOpen, setEscalateOpen] = useState(false);
  const [escalateDeptId, setEscalateDeptId] = useState(currentMember.departmentId);
  const [escalateNotes, setEscalateNotes] = useState('');
  const [escalating, setEscalating] = useState(false);
  const [escalateSuccessId, setEscalateSuccessId] = useState<string | null>(null);

  const [viewerDocId, setViewerDocId] = useState<string | null>(null);
  const [viewerChunkId, setViewerChunkId] = useState<string | undefined>(undefined);

  async function refreshHistory() {
    try {
      const res = await api.getQaHistory();
      setHistory(res.history);
    } catch {
      // Non-fatal history failure
    } finally {
      setLoadingHistory(false);
    }
  }

  useEffect(() => {
    void refreshHistory();
  }, []);

  async function submitQuestion(textToAsk: string) {
    const clean = textToAsk.trim();
    if (clean.length < 3) {
      setError('Please enter a full question (at least 3 characters).');
      return;
    }

    setAsking(true);
    setError(null);
    setErrorRetryable(false);
    setSavedNotice(null);
    setEscalateSuccessId(null);

    try {
      const res = await api.askQuestion({
        question: clean,
        ...(departmentFilter ? { departmentId: departmentFilter } : {}),
      });
      setResult(res);
      setEscalateDeptId(res.suggestedDepartmentId || currentMember.departmentId);
      setEscalateOpen(res.status === 'INSUFFICIENT_EVIDENCE');
      setEscalateNotes('');
      void refreshHistory();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
        setErrorRetryable(Boolean(err.retryable));
      } else {
        setError('Unable to reach Z-Brain Q&A right now. Please try again.');
        setErrorRetryable(true);
      }
    } finally {
      setAsking(false);
    }
  }

  useEffect(() => {
    if (initialQuestion && initialQuestion.trim().length >= 3) {
      setQuestion(initialQuestion);
      onConsumeInitialQuestion?.();
      void submitQuestion(initialQuestion);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialQuestion]);

  async function handleSaveAnswer() {
    if (!result || result.status !== 'ANSWERED') return;
    setSavingAnswer(true);
    setError(null);
    try {
      const citations: SavedCitationSnapshot[] = result.citations.map((c) => ({
        documentId: c.documentId,
        documentTitle: c.documentTitle,
        documentVersion: c.documentVersion,
        departmentId: c.departmentId,
        departmentName: c.departmentName,
        sourceType: c.sourceType,
        chunkId: c.chunkId,
        locatorLabel: c.locator?.label || `Section ${c.chunkIndex + 1}`,
        excerpt: c.excerpt,
        contentHash: c.contentHash || '',
      }));

      await api.saveAnswer({
        title: result.question.slice(0, 120),
        question: result.question,
        answerText: result.answer,
        citations,
        qaLogId: result.qaLogId,
      });
      setSavedNotice('Answer saved to your Saved Answers with automatic source freshness monitoring.');
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : 'Unable to save this answer right now.'
      );
    } finally {
      setSavingAnswer(false);
    }
  }

  async function handleCreateEscalation(e: React.FormEvent) {
    e.preventDefault();
    if (!result) return;
    setEscalating(true);
    setError(null);
    try {
      const res = await api.createEscalation({
        targetDepartmentId: escalateDeptId || currentMember.departmentId,
        question: result.question,
        contextNotes: escalateNotes.trim(),
        qaLogId: result.qaLogId,
      });
      setEscalateSuccessId(res.escalation.id);
      setEscalateOpen(false);
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : 'Unable to submit escalation request. Please try again.'
      );
    } finally {
      setEscalating(false);
    }
  }

  const deptNameMap = new Map(departments.map((d) => [d.id, d.name]));

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      {/* Header & Question Input */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8">
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
              Ask Z-Brain
            </h1>
            <p className="mt-1.5 text-sm text-slate-600 max-w-2xl">
              Ask questions across your permitted published policies, spreadsheets, guides, and
              approved Q&amp;As. Every answer is grounded strictly in retrieved evidence with exact
              citations.
            </p>
          </div>
          <div className="shrink-0">
            <label htmlFor="ask-dept-scope" className="sr-only">
              Filter search by department
            </label>
            <select
              id="ask-dept-scope"
              value={departmentFilter}
              onChange={(e) => setDepartmentFilter(e.target.value)}
              className="h-10 px-3 text-sm bg-white border border-slate-200 rounded-lg text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-600"
            >
              <option value="">All permitted departments</option>
              {activeDepts.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submitQuestion(question);
          }}
          className="mt-5 space-y-3"
        >
          <label htmlFor="ask-question-input" className="sr-only">
            Your question
          </label>
          <textarea
            id="ask-question-input"
            rows={3}
            maxLength={1000}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Ask a question about company policies, travel budgets, IT onboarding, or internal records..."
            className="w-full px-4 py-3 text-sm text-slate-900 bg-slate-50/70 border border-slate-200 rounded-lg focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-600 resize-y"
          />

          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-slate-500">
              Only active published sources matching your access permissions are searched.
            </span>
            <button
              type="submit"
              disabled={asking || question.trim().length < 3}
              className="inline-flex items-center justify-center gap-2 min-h-[40px] px-5 py-2 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              {asking ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Searching evidence...</span>
                </>
              ) : (
                <>
                  <Send className="w-4 h-4" />
                  <span>Ask Question</span>
                </>
              )}
            </button>
          </div>
        </form>

        {/* Suggested starter prompts */}
        <div className="mt-5 pt-4 border-t border-slate-100">
          <p className="text-xs font-medium text-slate-500 mb-2.5">Example questions</p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {STARTER_QUESTIONS.map((sample) => (
              <button
                key={sample}
                type="button"
                disabled={asking}
                onClick={() => {
                  setQuestion(sample);
                  void submitQuestion(sample);
                }}
                className="text-left px-3 py-2 text-xs text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200/80 rounded-lg transition-colors truncate"
                title={sample}
              >
                {sample}
              </button>
            ))}
          </div>
        </div>
      </section>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 px-5 py-4 text-sm text-rose-900 flex items-center justify-between gap-4"
        >
          <div className="flex items-start gap-3">
            <AlertCircle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
            <p>{error}</p>
          </div>
          {errorRetryable && question.trim().length >= 3 && (
            <button
              type="button"
              disabled={asking}
              onClick={() => void submitQuestion(question)}
              className="px-3 py-1.5 text-xs font-medium bg-rose-900 text-white rounded-lg hover:bg-rose-800 whitespace-nowrap shrink-0"
            >
              Retry
            </button>
          )}
        </div>
      )}

      {savedNotice && (
        <div className="rounded-xl border border-teal-200 bg-teal-50 px-5 py-4 text-sm text-teal-950 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <CheckCircle2 className="w-5 h-5 text-teal-700 shrink-0" />
            <span>{savedNotice}</span>
          </div>
          {onNavigateToSection && (
            <button
              type="button"
              onClick={() => onNavigateToSection('saved_answers')}
              className="text-xs font-medium text-teal-800 hover:underline whitespace-nowrap"
            >
              Open Saved Answers
            </button>
          )}
        </div>
      )}

      {escalateSuccessId && (
        <div className="rounded-xl border border-teal-200 bg-teal-50 px-5 py-4 text-sm text-teal-950 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <CheckCircle2 className="w-5 h-5 text-teal-700 shrink-0" />
            <span>
              Question escalated to{' '}
              <span className="font-medium">
                {deptNameMap.get(escalateDeptId) || escalateDeptId}
              </span>{' '}
              Knowledge Owner for verification.
            </span>
          </div>
          {onNavigateToSection && (
            <button
              type="button"
              onClick={() => onNavigateToSection('my_requests')}
              className="text-xs font-medium text-teal-800 hover:underline whitespace-nowrap"
            >
              Track in My Requests
            </button>
          )}
        </div>
      )}

      {/* Result Area */}
      {result && (
        <section className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8 space-y-6">
          <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-100">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-xs text-slate-500">
                <ShieldCheck
                  className={`w-4 h-4 ${
                    result.status === 'ANSWERED' ? 'text-teal-700' : 'text-amber-600'
                  }`}
                />
                <span className="font-medium text-slate-800">
                  {result.status === 'ANSWERED'
                    ? 'Evidence-Backed Answer'
                    : 'Insufficient Published Evidence'}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">
                  {result.searchedDocumentCount} sources · {result.searchedChunkCount} sections
                  searched
                </span>
              </div>
              <h2 className="text-base font-semibold text-slate-900">{result.question}</h2>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              {result.status === 'ANSWERED' && (
                <button
                  type="button"
                  onClick={() => void handleSaveAnswer()}
                  disabled={savingAnswer}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-4 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
                >
                  <BookmarkCheck className="w-4 h-4 text-teal-700" />
                  <span>{savingAnswer ? 'Saving...' : 'Save Answer'}</span>
                </button>
              )}

              {result.canEscalate && !escalateSuccessId && (
                <button
                  type="button"
                  onClick={() => setEscalateOpen((prev) => !prev)}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap"
                >
                  <span>
                    {escalateOpen ? 'Hide Escalation Form' : 'Escalate to Knowledge Owner'}
                  </span>
                </button>
              )}
            </div>
          </div>

          {(result.reliabilityStatus === 'CONFLICTING' || result.reliabilityStatus === 'PARTIAL') && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <span>
                  {result.reliabilityStatus === 'CONFLICTING'
                    ? 'Active published sources contain conflicting details on this topic. Review each citation below or escalate to the Knowledge Owner to reconcile.'
                    : 'Retrieved sources cover part of this question; some details may require verification from a Knowledge Owner.'}
                </span>
              </div>
              {result.canEscalate && !escalateSuccessId && (
                <button
                  type="button"
                  onClick={() => setEscalateOpen(true)}
                  className="font-medium text-amber-900 underline whitespace-nowrap"
                >
                  Request clarification
                </button>
              )}
            </div>
          )}

          {/* Grounded Answer Prose */}
          <div className="text-sm text-slate-800 leading-relaxed whitespace-pre-wrap max-w-3xl">
            {result.answer}
          </div>

          {/* Escalation form when triggered or insufficient evidence */}
          {escalateOpen && !escalateSuccessId && (
            <form
              onSubmit={handleCreateEscalation}
              className="rounded-xl border border-slate-200 bg-slate-50/70 p-5 space-y-4"
            >
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Escalate to Department Knowledge Owner
                </h3>
                <p className="mt-1 text-xs text-slate-600">
                  Send this question to the responsible Knowledge Owner so they can verify, reply,
                  and optionally publish an Approved Q&amp;A for future searches.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label
                    htmlFor="esc-dept-select"
                    className="block text-xs font-medium text-slate-700 mb-1.5"
                  >
                    Target Department
                  </label>
                  <select
                    id="esc-dept-select"
                    value={escalateDeptId}
                    onChange={(e) => setEscalateDeptId(e.target.value)}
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
                    htmlFor="esc-notes-input"
                    className="block text-xs font-medium text-slate-700 mb-1.5"
                  >
                    Additional Context (optional)
                  </label>
                  <input
                    id="esc-notes-input"
                    type="text"
                    maxLength={1000}
                    value={escalateNotes}
                    onChange={(e) => setEscalateNotes(e.target.value)}
                    placeholder="Project, employee type, or specific deadline..."
                    className="w-full h-10 px-3 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEscalateOpen(false)}
                  className="min-h-[40px] px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={escalating}
                  className="min-h-[40px] px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg disabled:opacity-50"
                >
                  {escalating ? 'Submitting...' : 'Submit Escalation'}
                </button>
              </div>
            </form>
          )}

          {/* Citations */}
          {result.citations.length > 0 && (
            <div className="pt-4 border-t border-slate-100 space-y-3">
              <h3 className="text-sm font-semibold text-slate-900">
                Verified Citations ({result.citations.length})
              </h3>
              <div className="divide-y divide-slate-200 border border-slate-200 rounded-xl overflow-hidden">
                {result.citations.map((cit) => (
                  <div key={`${cit.documentId}:${cit.chunkId}`} className="p-4 bg-white">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                          <span className="font-mono font-semibold text-teal-800">
                            [{cit.refId}]
                          </span>
                          <span>{cit.departmentName}</span>
                          <span aria-hidden="true">·</span>
                          <span>v{cit.documentVersion}</span>
                          <span aria-hidden="true">·</span>
                          <span>{cit.locator?.label || `Section ${cit.chunkIndex + 1}`}</span>
                        </div>
                        <p className="mt-1 text-sm font-medium text-slate-900 break-words">
                          {cit.documentTitle}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setViewerDocId(cit.documentId);
                          setViewerChunkId(cit.chunkId);
                        }}
                        className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 hover:bg-teal-100 rounded-lg transition-colors whitespace-nowrap shrink-0"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>View Source</span>
                      </button>
                    </div>

                    <p className="mt-2.5 text-xs text-slate-600 leading-relaxed whitespace-pre-wrap">
                      {cit.excerpt}
                    </p>
                    <CitationStructuredTable citation={cit} />
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Recent Question History */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8">
        <div className="flex items-center gap-2 mb-4">
          <History className="w-4 h-4 text-slate-500" />
          <h2 className="text-base font-semibold text-slate-900">Your Recent Questions</h2>
        </div>

        {loadingHistory ? (
          <p className="text-sm text-slate-500">Loading your recent question history...</p>
        ) : history.length === 0 ? (
          <p className="text-sm text-slate-500">
            Questions you ask will appear here so you can re-run or revisit verified answers.
          </p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {history.slice(0, 8).map((item) => (
              <li
                key={item.id}
                className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium text-slate-900 truncate">
                    {item.questionSummary}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500 font-mono tabular-nums">
                    {item.answerStatus === 'ANSWERED' ? 'Answered' : 'Insufficient evidence'}
                    {' · '}
                    {deptNameMap.get(item.departmentId) || item.departmentId}
                    {item.createdAt ? ` · ${item.createdAt.slice(0, 10)}` : ''}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={asking}
                  onClick={() => {
                    setQuestion(item.questionSummary);
                    void submitQuestion(item.questionSummary);
                  }}
                  className="text-xs font-medium text-teal-700 hover:text-teal-900 whitespace-nowrap self-start sm:self-center"
                >
                  Ask again
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <SourceViewerDrawer
        documentId={viewerDocId}
        highlightChunkId={viewerChunkId}
        onClose={() => {
          setViewerDocId(null);
          setViewerChunkId(undefined);
        }}
      />
    </div>
  );
}
