import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  BookmarkCheck,
  BookOpen,
  ClipboardList,
  ExternalLink,
  MessageSquare,
} from 'lucide-react';
import type { Department, KnowledgeDocument, Member, NavSectionId } from '../../shared/types';
import { api } from '../lib/apiClient';
import { KnowledgeHubView } from './KnowledgeHubView';
import { SourceViewerDrawer } from './SourceViewerDrawer';

interface OnboardingLibraryViewProps {
  currentMember: Member;
  departments: Department[];
  onAskQuestion: (question: string) => void;
  onNavigateToSection?: (section: NavSectionId) => void;
}

export function OnboardingLibraryView({
  currentMember,
  departments,
  onAskQuestion,
  onNavigateToSection,
}: OnboardingLibraryViewProps) {
  const [docs, setDocs] = useState<KnowledgeDocument[]>([]);
  const [savedCount, setSavedCount] = useState<number>(0);
  const [openRequestsCount, setOpenRequestsCount] = useState<number>(0);
  const [loadedStats, setLoadedStats] = useState(false);
  const [viewingDocId, setViewingDocId] = useState<string | null>(null);

  const deptNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const d of departments) map.set(d.id, d.name);
    return map;
  }, [departments]);

  useEffect(() => {
    let cancelled = false;
    async function loadOverview() {
      try {
        const [docsRes, savedRes, myEscRes] = await Promise.all([
          api.getDocuments({ status: 'PUBLISHED' }),
          api.getSavedAnswers(),
          api.getMyEscalations(),
        ]);
        if (cancelled) return;
        const todayIso = new Date().toISOString().slice(0, 10);
        const applicable = docsRes.documents.filter(
          (d) =>
            d.status === 'PUBLISHED' &&
            (!d.effectiveFrom || d.effectiveFrom <= todayIso) &&
            (!d.effectiveTo || d.effectiveTo >= todayIso)
        );
        setDocs(applicable);
        setSavedCount(savedRes.savedAnswers.length);
        setOpenRequestsCount(
          myEscRes.escalations.filter((e) =>
            ['OPEN', 'IN_REVIEW', 'NEEDS_CLARIFICATION'].includes(e.status)
          ).length
        );
      } catch {
        // Non-fatal: embedded KnowledgeHubView handles full error/retry UI
      } finally {
        if (!cancelled) setLoadedStats(true);
      }
    }
    void loadOverview();
    return () => {
      cancelled = true;
    };
  }, []);

  const orgHandbooks = useMemo(
    () => docs.filter((d) => d.audience === 'ORG').slice(0, 4),
    [docs]
  );

  const deptStartingGuides = useMemo(
    () =>
      docs
        .filter((d) => d.ownerDepartmentId === currentMember.departmentId)
        .slice(0, 4),
    [docs, currentMember.departmentId]
  );

  const dynamicPrompts = useMemo(() => {
    const prompts: Array<{ label: string; question: string }> = [];
    for (const doc of [...deptStartingGuides, ...orgHandbooks]) {
      if (prompts.length >= 4) break;
      const q = `What are the key rules and requirements in "${doc.title}"?`;
      if (!prompts.some((p) => p.question === q)) {
        prompts.push({
          label: `${deptNameMap.get(doc.ownerDepartmentId) || doc.ownerDepartmentId} · v${doc.version}`,
          question: q,
        });
      }
    }
    return prompts;
  }, [deptStartingGuides, orgHandbooks, deptNameMap]);

  const myDeptName = deptNameMap.get(currentMember.departmentId) || 'Your Department';

  return (
    <div className="space-y-8">
      {/* Onboarding Orientation & Starting Guides */}
      <div className="max-w-6xl mx-auto space-y-6">
        <section className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div>
              <div className="inline-flex items-center gap-2 text-xs font-medium text-teal-700 mb-1">
                <BookOpen className="w-4 h-4" />
                <span>Onboarding &amp; Permitted Starting Resources</span>
              </div>
              <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
                Welcome to {myDeptName}
              </h1>
              <p className="mt-1 text-sm text-slate-600 max-w-2xl">
                Start with active company-wide handbooks, department guides for {myDeptName}, and
                approved Q&amp;As published for your role.
              </p>
            </div>

            {loadedStats && (
              <div className="flex flex-wrap items-center gap-3 shrink-0">
                {onNavigateToSection && (
                  <>
                    <button
                      type="button"
                      onClick={() => onNavigateToSection('saved_answers')}
                      className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg"
                    >
                      <BookmarkCheck className="w-3.5 h-3.5 text-teal-700" />
                      <span>{savedCount} Saved Answers</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onNavigateToSection('my_requests')}
                      className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg"
                    >
                      <ClipboardList className="w-3.5 h-3.5 text-slate-600" />
                      <span>{openRequestsCount} Active Requests</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          {loadedStats && (orgHandbooks.length > 0 || deptStartingGuides.length > 0) && (
            <div className="mt-6 grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 space-y-2.5">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Organisation-Wide Foundations
                </h2>
                {orgHandbooks.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    No organisation-wide resources are currently published.
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {orgHandbooks.map((doc) => (
                      <li key={doc.id}>
                        <button
                          type="button"
                          onClick={() => setViewingDocId(doc.id)}
                          className="w-full flex items-center justify-between gap-2 text-xs text-left hover:text-teal-700 transition-colors"
                        >
                          <span className="font-medium text-slate-800 hover:text-teal-700 truncate inline-flex items-center gap-1.5">
                            <ExternalLink className="w-3 h-3 text-teal-700 shrink-0" />
                            <span className="truncate">{doc.title}</span>
                          </span>
                          <span className="font-mono text-slate-400 shrink-0">v{doc.version}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 space-y-2.5">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  {myDeptName} Starting Guides
                </h2>
                {deptStartingGuides.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    No department-specific documents are published for {myDeptName} yet.
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {deptStartingGuides.map((doc) => (
                      <li key={doc.id}>
                        <button
                          type="button"
                          onClick={() => setViewingDocId(doc.id)}
                          className="w-full flex items-center justify-between gap-2 text-xs text-left hover:text-teal-700 transition-colors"
                        >
                          <span className="font-medium text-slate-800 hover:text-teal-700 truncate inline-flex items-center gap-1.5">
                            <ExternalLink className="w-3 h-3 text-teal-700 shrink-0" />
                            <span className="truncate">{doc.title}</span>
                          </span>
                          <span className="font-mono text-slate-400 shrink-0">v{doc.version}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}

          {dynamicPrompts.length > 0 && (
            <div className="mt-5 pt-5 border-t border-slate-100">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-600 mb-2.5">
                <MessageSquare className="w-3.5 h-3.5 text-teal-700" />
                <span>Quick Onboarding Questions from Your Permitted Sources</span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {dynamicPrompts.map((item) => (
                  <button
                    key={item.question}
                    type="button"
                    onClick={() => onAskQuestion(item.question)}
                    className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-left text-xs bg-white hover:bg-teal-50/60 border border-slate-200 hover:border-teal-300 rounded-lg transition-colors"
                  >
                    <div className="min-w-0">
                      <div className="text-[11px] text-slate-400">{item.label}</div>
                      <div className="text-slate-800 font-medium truncate">{item.question}</div>
                    </div>
                    <ArrowRight className="w-3.5 h-3.5 text-teal-700 shrink-0" />
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Full Searchable Permitted Library & Source Viewer */}
      <KnowledgeHubView
        mode="employee_library"
        currentMember={currentMember}
        departments={departments}
      />

      <SourceViewerDrawer
        documentId={viewingDocId}
        onClose={() => setViewingDocId(null)}
      />
    </div>
  );
}
