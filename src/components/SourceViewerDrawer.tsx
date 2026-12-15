import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  FileSpreadsheet,
  FileText,
  Loader2,
  Mail,
  Server,
  ShieldCheck,
  X,
} from 'lucide-react';
import type {
  DocumentAudience,
  DocumentSourceType,
  DocumentStatus,
  SourceChunkView,
  SourceViewerPayload,
} from '../../shared/types';
import { api, ApiClientError } from '../lib/apiClient';

const AUDIENCE_LABEL: Record<DocumentAudience, string> = {
  ORG: 'Organisation-wide',
  DEPARTMENT: 'Department-only',
  RESTRICTED: 'Restricted access',
};

const STATUS_LABEL: Record<DocumentStatus, string> = {
  UPLOADED: 'Uploaded',
  PROCESSING: 'Processing',
  PENDING_APPROVAL: 'Pending Approval',
  PUBLISHED: 'Published',
  FAILED: 'Failed',
  REJECTED: 'Rejected',
  SUPERSEDED: 'Superseded',
  ARCHIVED: 'Archived',
};

function SourceTypeIcon({ type }: { type: DocumentSourceType }) {
  if (type === 'XLSX') return <FileSpreadsheet className="w-4 h-4 text-teal-700" />;
  if (type === 'EML') return <Mail className="w-4 h-4 text-teal-700" />;
  if (type === 'JSON_CONNECTOR') return <Server className="w-4 h-4 text-teal-700" />;
  return <FileText className="w-4 h-4 text-teal-700" />;
}

function StructuredRowsTable({ chunk }: { chunk: SourceChunkView }) {
  if (!chunk.structuredRows || chunk.structuredRows.length === 0) return null;

  const columns = Array.from(
    new Set(
      chunk.structuredRows.flatMap((row) =>
        Object.keys(row).filter((k) => k !== '_rowNumber')
      )
    )
  );
  if (columns.length === 0) return null;

  return (
    <div className="mt-3 overflow-x-auto border border-slate-200 rounded-lg">
      <table className="min-w-full divide-y divide-slate-200 text-xs">
        <thead className="bg-slate-50">
          <tr>
            {columns.map((col) => (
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
          {chunk.structuredRows.map((row, rIdx) => (
            <tr key={rIdx} className="hover:bg-slate-50/70">
              {columns.map((col) => {
                const val = row[col];
                const isNum = typeof val === 'number';
                return (
                  <td
                    key={col}
                    className={`px-3 py-2 text-slate-800 whitespace-nowrap ${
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

interface SourceViewerDrawerProps {
  documentId: string | null;
  highlightChunkId?: string;
  onClose: () => void;
}

export function SourceViewerDrawer({
  documentId,
  highlightChunkId,
  onClose,
}: SourceViewerDrawerProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [payload, setPayload] = useState<SourceViewerPayload | null>(null);

  useEffect(() => {
    if (!documentId) {
      setPayload(null);
      setError(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    api
      .getSourceView(documentId)
      .then((res) => {
        if (!cancelled) setPayload(res);
      })
      .catch((err) => {
        if (cancelled) return;
        setPayload(null);
        setError(
          err instanceof ApiClientError
            ? err.message
            : 'Unable to load source content. Please try again.'
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [documentId]);

  useEffect(() => {
    if (!documentId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [documentId, onClose]);

  useEffect(() => {
    if (!payload || !highlightChunkId) return;
    const el = document.getElementById(`source-chunk-${highlightChunkId}`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [payload, highlightChunkId]);

  if (!documentId) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-900/40"
      role="dialog"
      aria-modal="true"
      aria-label="Knowledge source viewer"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl bg-white h-full flex flex-col border-l border-slate-200 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-start justify-between gap-4 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs text-slate-500">
              {payload ? <SourceTypeIcon type={payload.document.sourceType} /> : null}
              <span>Source Viewer</span>
              {payload ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{payload.document.sourceType.replace('_', ' ')}</span>
                </>
              ) : null}
            </div>
            <h2 className="mt-1 text-lg font-semibold text-slate-900 leading-snug break-words">
              {payload?.document.title || 'Loading source...'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 -mr-2 text-slate-500 hover:text-slate-900 rounded-lg transition-colors"
            aria-label="Close source viewer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
          {loading ? (
            <div className="py-16 flex flex-col items-center justify-center gap-3 text-sm text-slate-500">
              <Loader2 className="w-5 h-5 animate-spin text-teal-700" />
              <span>Verifying access and loading extracted source passages...</span>
            </div>
          ) : error ? (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-5 py-4 text-sm text-rose-900 flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-medium">Unable to open source</p>
                <p className="mt-1 text-rose-800">{error}</p>
              </div>
            </div>
          ) : payload ? (
            <>
              {/* Metadata summary */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
                <div className="flex items-center justify-between gap-3 pb-3 mb-3 border-b border-slate-200 text-xs">
                  <span className="inline-flex items-center gap-1.5 font-medium text-slate-800">
                    <ShieldCheck className="w-4 h-4 text-teal-700" />
                    {STATUS_LABEL[payload.document.status]}
                    {payload.isCurrentlyApplicable
                      ? ' — Active in knowledge base'
                      : payload.document.status === 'PUBLISHED'
                        ? ' — Outside effective date range'
                        : ' — Not active for employee answers'}
                  </span>
                  <span className="font-mono text-slate-500 tabular-nums">
                    v{payload.document.version}
                  </span>
                </div>

                <dl className="grid grid-cols-2 sm:grid-cols-3 gap-x-5 gap-y-3 text-xs">
                  <div>
                    <dt className="text-slate-500">Department</dt>
                    <dd className="mt-0.5 font-medium text-slate-900">{payload.departmentName}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Audience</dt>
                    <dd className="mt-0.5 font-medium text-slate-900">
                      {AUDIENCE_LABEL[payload.document.audience]}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Category</dt>
                    <dd className="mt-0.5 font-medium text-slate-900">
                      {payload.document.category.replace('_', ' ')}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Effective date</dt>
                    <dd className="mt-0.5 font-mono tabular-nums text-slate-900">
                      {payload.document.effectiveFrom}
                      {payload.document.effectiveTo ? ` to ${payload.document.effectiveTo}` : ''}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">File name</dt>
                    <dd className="mt-0.5 text-slate-900 truncate" title={payload.document.fileName}>
                      {payload.document.fileName}
                    </dd>
                  </div>
                  {payload.document.policyKey ? (
                    <div>
                      <dt className="text-slate-500">Policy identifier</dt>
                      <dd className="mt-0.5 font-mono text-slate-900">
                        {payload.document.policyKey}
                      </dd>
                    </div>
                  ) : null}
                </dl>

                {payload.document.sourceMetadata?.isSyntheticDemo && (
                  <p className="mt-3 pt-3 border-t border-slate-200 text-xs text-teal-800">
                    Synthetic demonstration data (Nova Technologies fictional fixture).
                  </p>
                )}
              </div>

              {/* Error or rejection banners if applicable */}
              {payload.document.status === 'FAILED' && payload.document.errorMessage && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3.5 text-sm text-rose-900">
                  <p className="font-medium">
                    Processing failed ({payload.document.errorCode || 'ERROR'})
                  </p>
                  <p className="mt-1 text-rose-800">{payload.document.errorMessage}</p>
                </div>
              )}

              {payload.document.status === 'REJECTED' && payload.document.rejectionReason && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3.5 text-sm text-amber-950">
                  <p className="font-medium">Rejected by Knowledge Owner</p>
                  <p className="mt-1">{payload.document.rejectionReason}</p>
                </div>
              )}

              {/* Extracted Passages & Exact Locators */}
              <div>
                <div className="flex items-baseline justify-between mb-3">
                  <h3 className="text-sm font-semibold text-slate-900">
                    Extracted Passages & Source Locations
                  </h3>
                  <span className="text-xs font-mono tabular-nums text-slate-500">
                    {payload.chunks.length} {payload.chunks.length === 1 ? 'section' : 'sections'}
                  </span>
                </div>

                {payload.chunks.length === 0 ? (
                  <div className="rounded-xl border border-slate-200 p-6 text-center text-sm text-slate-500">
                    No extracted passages are available for this document.
                  </div>
                ) : (
                  <div className="space-y-4">
                    {payload.chunks.map((chunk) => {
                      const isHighlighted = highlightChunkId === chunk.id;
                      return (
                        <article
                          key={chunk.id}
                          id={`source-chunk-${chunk.id}`}
                          className={`rounded-xl border p-4 transition-colors ${
                            isHighlighted
                              ? 'border-teal-500 bg-teal-50/40'
                              : 'border-slate-200 bg-white'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 mb-2.5 border-b border-slate-100 text-xs">
                            <span className="font-medium text-teal-800">
                              {chunk.locator.label}
                            </span>
                            <span className="font-mono tabular-nums text-slate-400">
                              Section {chunk.chunkIndex + 1}
                              {chunk.ready && chunk.embeddingDimensions === 768
                                ? ' · Indexed'
                                : ' · Pending index'}
                            </span>
                          </div>

                          {chunk.structuredRows.length > 0 ? (
                            <>
                              <p className="text-xs text-slate-600 whitespace-pre-wrap leading-relaxed">
                                {chunk.text.split('\n').slice(0, 2).join('\n')}
                              </p>
                              <StructuredRowsTable chunk={chunk} />
                            </>
                          ) : (
                            <p className="text-sm text-slate-800 whitespace-pre-wrap leading-relaxed">
                              {chunk.text}
                            </p>
                          )}
                        </article>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
