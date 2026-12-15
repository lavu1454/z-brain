import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ExternalLink,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import type { SavedAnswerFreshness, SavedAnswerView } from '../../shared/types';
import { api, ApiClientError } from '../lib/apiClient';
import { SourceViewerDrawer } from './SourceViewerDrawer';

interface SavedAnswersViewProps {
  onReaskQuestion?: (question: string) => void;
}

const FRESHNESS_META: Record<
  SavedAnswerFreshness,
  { label: string; toneClass: string }
> = {
  CURRENT: { label: 'Up to date', toneClass: 'text-teal-700' },
  SUPERSEDED: { label: 'Updated version available', toneClass: 'text-amber-700' },
  EXPIRED: { label: 'Source expired or archived', toneClass: 'text-amber-800' },
  ACCESS_REVOKED: { label: 'Source access changed', toneClass: 'text-rose-700' },
};

export function SavedAnswersView({ onReaskQuestion }: SavedAnswersViewProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<SavedAnswerView[]>([]);
  const [filter, setFilter] = useState<'ALL' | 'NEEDS_REVIEW' | 'CURRENT'>('ALL');
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const [viewerDocId, setViewerDocId] = useState<string | null>(null);
  const [viewerChunkId, setViewerChunkId] = useState<string | undefined>(undefined);

  async function loadSaved() {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getSavedAnswers();
      setItems(res.savedAnswers);
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : 'Unable to load your saved answers. Please try again.'
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadSaved();
  }, []);

  async function handleDelete(id: string) {
    setDeletingId(id);
    setError(null);
    try {
      await api.deleteSavedAnswer(id);
      setItems((prev) => prev.filter((item) => item.id !== id));
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : 'Unable to delete saved answer.'
      );
    } finally {
      setDeletingId(null);
    }
  }

  const visibleItems = items.filter((item) => {
    if (filter === 'ALL') return true;
    if (filter === 'CURRENT') return item.freshness === 'CURRENT';
    return item.freshness !== 'CURRENT';
  });

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <section className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8">
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Saved Answers</h1>
            <p className="mt-1.5 text-sm text-slate-600 max-w-2xl">
              Your private bookmarked answers. Z-Brain automatically checks underlying sources so
              you know immediately when a policy is updated, superseded, archived, or restricted.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadSaved()}
            className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Re-check Freshness</span>
          </button>
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-1.5 p-1 bg-slate-100 rounded-lg w-fit">
          {(
            [
              { id: 'ALL', label: `All (${items.length})` },
              {
                id: 'NEEDS_REVIEW',
                label: `Needs Review (${items.filter((i) => i.freshness !== 'CURRENT').length})`,
              },
              {
                id: 'CURRENT',
                label: `Up to Date (${items.filter((i) => i.freshness === 'CURRENT').length})`,
              },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                filter === tab.id
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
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
          <span>Checking live freshness against published sources...</span>
        </div>
      ) : visibleItems.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-500">
          {items.length === 0
            ? 'You have not bookmarked any answers yet. Ask a question in Ask Z-Brain and click Save Answer.'
            : 'No saved answers match this filter.'}
        </div>
      ) : (
        <div className="space-y-4">
          {visibleItems.map((item) => {
            const meta = FRESHNESS_META[item.freshness];
            return (
              <article
                key={item.id}
                className="bg-white border border-slate-200 rounded-xl p-6 space-y-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span className={`inline-flex items-center gap-1 font-medium ${meta.toneClass}`}>
                        {item.freshness === 'CURRENT' ? (
                          <ShieldCheck className="w-3.5 h-3.5" />
                        ) : (
                          <AlertTriangle className="w-3.5 h-3.5" />
                        )}
                        {meta.label}
                      </span>
                      {item.createdAt && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            Saved {item.createdAt.slice(0, 10)}
                          </span>
                        </>
                      )}
                    </div>
                    <h2 className="text-base font-semibold text-slate-900 break-words">
                      {item.question}
                    </h2>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {onReaskQuestion && (
                      <button
                        type="button"
                        onClick={() => onReaskQuestion(item.question)}
                        className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 hover:bg-teal-100 rounded-lg whitespace-nowrap"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Re-ask Live</span>
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={deletingId === item.id}
                      onClick={() => void handleDelete(item.id)}
                      className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-rose-700 bg-white border border-slate-200 rounded-lg whitespace-nowrap disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>{deletingId === item.id ? 'Removing...' : 'Remove'}</span>
                    </button>
                  </div>
                </div>

                {/* Freshness Notices */}
                {item.notices.length > 0 && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-4 py-3 space-y-2">
                    {item.notices.map((notice, idx) => (
                      <div
                        key={`${notice.documentId}:${idx}`}
                        className="flex flex-wrap items-center justify-between gap-2 text-xs text-amber-950"
                      >
                        <span>
                          <span className="font-medium">{notice.documentTitle}</span>:{' '}
                          {notice.detail}
                        </span>
                        {notice.replacementDocId && (
                          <button
                            type="button"
                            onClick={() => {
                              setViewerDocId(notice.replacementDocId!);
                              setViewerChunkId(undefined);
                            }}
                            className="inline-flex items-center gap-1 font-medium text-teal-800 hover:underline whitespace-nowrap"
                          >
                            <ExternalLink className="w-3 h-3" />
                            <span>View Replacement (v{notice.replacementVersion})</span>
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {item.freshness === 'ACCESS_REVOKED' ? (
                  <p className="text-sm text-rose-800 bg-rose-50/70 border border-rose-200 rounded-lg px-4 py-3 leading-relaxed">
                    Content hidden: your permission to view one or more underlying knowledge sources was revoked or withdrawn.
                  </p>
                ) : (
                  <>
                    <p className="text-sm text-slate-800 whitespace-pre-wrap leading-relaxed max-w-3xl">
                      {item.answerText}
                    </p>

                    {item.citations.length > 0 && (
                      <div className="pt-3 border-t border-slate-100 space-y-2">
                        <p className="text-xs font-medium text-slate-500">Cited Sources at Save Time</p>
                        <div className="flex flex-wrap gap-2">
                          {item.citations.map((cit, idx) => (
                            <button
                              key={`${cit.documentId}:${cit.chunkId}:${idx}`}
                              type="button"
                              onClick={() => {
                                setViewerDocId(cit.documentId);
                                setViewerChunkId(cit.chunkId || undefined);
                              }}
                              className="inline-flex items-center gap-1.5 min-h-[34px] px-3 py-1 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg whitespace-nowrap"
                            >
                              <ExternalLink className="w-3 h-3 text-teal-700" />
                              <span>
                                {cit.documentTitle} · v{cit.documentVersion}
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                )}
              </article>
            );
          })}
        </div>
      )}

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
