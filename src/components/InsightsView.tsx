import React, { useEffect, useState } from 'react';
import { AlertCircle, Loader2, RefreshCw } from 'lucide-react';
import type { InsightsPayload, Member, NavSectionId } from '../../shared/types';
import { api, ApiClientError } from '../lib/apiClient';

interface InsightsViewProps {
  currentMember: Member;
  onNavigateToSection?: (section: NavSectionId) => void;
}

export function InsightsView({ currentMember, onNavigateToSection }: InsightsViewProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [insights, setInsights] = useState<InsightsPayload | null>(null);

  async function loadInsights() {
    setLoading(true);
    setError(null);
    try {
      const data = await api.getInsights();
      setInsights(data);
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : 'Unable to load knowledge insights. Please try again.'
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadInsights();
  }, []);

  const title =
    currentMember.role === 'ADMIN' ? 'Organisation Knowledge Insights' : 'Department Knowledge Insights';
  const description =
    currentMember.role === 'ADMIN'
      ? 'Live operational metrics across departments using aggregate status and escalation counts without exposing restricted documents.'
      : 'Live operational metrics scoped strictly to your assigned departments, highlighting unanswered questions and pending escalations.';

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <section className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">{title}</h1>
          <p className="mt-1.5 text-sm text-slate-600 max-w-2xl">{description}</p>
        </div>
        <button
          type="button"
          onClick={() => void loadInsights()}
          className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap shrink-0"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Refresh Metrics</span>
        </button>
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

      {loading ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 flex items-center justify-center gap-3 text-sm text-slate-500">
          <Loader2 className="w-5 h-5 animate-spin text-teal-700" />
          <span>Aggregating live workspace insights...</span>
        </div>
      ) : insights ? (
        <>
          {/* Summary Metric Grid */}
          <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <p className="text-xs text-slate-500">Published Sources</p>
              <p className="mt-2 text-2xl font-semibold font-mono tabular-nums text-slate-900">
                {insights.summary.publishedDocs}
              </p>
              <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
                {insights.summary.totalActiveChunks} active chunks
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <p className="text-xs text-slate-500">Pending Approvals</p>
              <p className="mt-2 text-2xl font-semibold font-mono tabular-nums text-slate-900">
                {insights.summary.pendingApprovals}
              </p>
              <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
                {insights.summary.failedOrIncompleteDocs} incomplete or failed
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <p className="text-xs text-slate-500">Open Escalations</p>
              <p className="mt-2 text-2xl font-semibold font-mono tabular-nums text-slate-900">
                {insights.summary.openEscalations}
              </p>
              <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
                {insights.summary.resolvedEscalations} resolved ·{' '}
                {insights.summary.publishedApprovedQaDocs} Approved Q&amp;As
                {typeof insights.summary.resolvedAvgHours === 'number'
                  ? ` · ${insights.summary.resolvedAvgHours}h avg resolution`
                  : ''}
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <p className="text-xs text-slate-500">Questions Asked</p>
              <p className="mt-2 text-2xl font-semibold font-mono tabular-nums text-slate-900">
                {insights.summary.totalQuestionsAsked}
              </p>
              <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
                {insights.summary.answeredQuestions} answered ·{' '}
                {insights.summary.insufficientEvidenceQuestions} gaps
              </p>
            </div>
          </section>

          {/* Department Breakdown Table */}
          <section className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8">
            <h2 className="text-base font-semibold text-slate-900 mb-4">
              Department Breakdown
            </h2>

            {insights.departmentBreakdown.length === 0 ? (
              <p className="text-sm text-slate-500">No active departments in scope.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-slate-200 text-sm">
                  <thead>
                    <tr className="text-left text-xs font-medium text-slate-500">
                      <th className="py-2.5 pr-4">Department</th>
                      <th className="py-2.5 px-3 text-right">Published</th>
                      <th className="py-2.5 px-3 text-right">Pending</th>
                      <th className="py-2.5 px-3 text-right">Failed</th>
                      <th className="py-2.5 px-3 text-right">Open Tickets</th>
                      <th className="py-2.5 px-3 text-right">Resolved</th>
                      <th className="py-2.5 pl-3 text-right">Knowledge Gaps</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {insights.departmentBreakdown.map((row) => (
                      <tr key={row.departmentId} className="hover:bg-slate-50/70">
                        <td className="py-3 pr-4 font-medium text-slate-900">
                          {row.departmentName}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-800">
                          {row.publishedDocs}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-800">
                          {row.pendingApprovals}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-800">
                          {row.failedDocs}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-800">
                          {row.openEscalations}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-800">
                          {row.resolvedEscalations}
                        </td>
                        <td className="py-3 pl-3 text-right font-mono tabular-nums text-slate-800">
                          {row.questionGaps}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Recent Unanswered / Gap Questions */}
          <section className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Recent Knowledge Gaps &amp; Unanswered Questions
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Questions where employees did not find sufficient verified evidence in published
                  sources.
                </p>
              </div>
              {onNavigateToSection && (
                <button
                  type="button"
                  onClick={() =>
                    onNavigateToSection(
                      currentMember.role === 'OWNER' ? 'review_queue' : 'routing_queue'
                    )
                  }
                  className="text-xs font-medium text-teal-700 hover:underline whitespace-nowrap"
                >
                  {currentMember.role === 'OWNER' ? 'Open Review Queue' : 'Open Routing Queue'}
                </button>
              )}
            </div>

            {insights.repeatedGaps && insights.repeatedGaps.length > 0 && (
              <div className="mb-6 rounded-lg border border-slate-200 bg-slate-50/70 p-4 space-y-2.5">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Most Frequent Unanswered Topics
                </h3>
                <ul className="divide-y divide-slate-200/70">
                  {insights.repeatedGaps.slice(0, 5).map((item) => (
                    <li
                      key={`${item.departmentId}:${item.questionSummary}`}
                      className="py-2 flex items-center justify-between gap-4 text-xs"
                    >
                      <span className="text-slate-800 truncate">{item.questionSummary}</span>
                      <span className="font-mono tabular-nums text-slate-500 whitespace-nowrap shrink-0">
                        {item.departmentName} · {item.count}x
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {insights.recentGaps.length === 0 ? (
              <p className="text-sm text-slate-500">
                No recent knowledge gaps recorded in your scope.
              </p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {insights.recentGaps.map((gap) => (
                  <li key={gap.id} className="py-3 flex items-start justify-between gap-4">
                    <div className="min-w-0">
                      <p className="text-sm text-slate-900 break-words">{gap.questionSummary}</p>
                      <p className="mt-0.5 text-xs text-slate-500 font-mono tabular-nums">
                        {gap.departmentName}
                        {gap.createdAt ? ` · ${gap.createdAt.slice(0, 10)}` : ''}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      ) : null}
    </div>
  );
}
