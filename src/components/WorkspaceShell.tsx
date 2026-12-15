import React, { useMemo, useState } from 'react';
import {
  BarChart3,
  BookmarkCheck,
  BookOpen,
  ClipboardList,
  FolderKanban,
  GitBranch,
  Inbox,
  LogOut,
  Menu,
  MessageSquare,
  Plug,
  Users,
  X,
} from 'lucide-react';
import type { MeResponse, NavSectionId, Role } from '../../shared/types';
import { signOutUser } from '../lib/firebase';
import { AskZBrainView } from './AskZBrainView';
import { EscalationsView } from './EscalationsView';
import { InsightsView } from './InsightsView';
import { KnowledgeHubView } from './KnowledgeHubView';
import { OnboardingLibraryView } from './OnboardingLibraryView';
import { PeopleDepartmentsView } from './PeopleDepartmentsView';
import { SavedAnswersView } from './SavedAnswersView';

const ROLE_TITLES: Record<Role, string> = {
  ADMIN: 'Administrator',
  OWNER: 'Knowledge Owner',
  EMPLOYEE: 'Employee',
};

const NAV_ICONS: Record<NavSectionId, React.ComponentType<{ className?: string }>> = {
  ask: MessageSquare,
  library_onboarding: BookOpen,
  my_requests: ClipboardList,
  saved_answers: BookmarkCheck,
  review_queue: Inbox,
  knowledge_hub: FolderKanban,
  insights: BarChart3,
  routing_queue: GitBranch,
  people_departments: Users,
  connectors_knowledge: Plug,
};

interface WorkspaceShellProps {
  session: MeResponse;
  onRefreshSession: () => Promise<void>;
}

export function WorkspaceShell({ session, onRefreshSession }: WorkspaceShellProps) {
  const defaultSection = session.navigation[0]?.id ?? 'ask';
  const [activeSection, setActiveSection] = useState<NavSectionId>(defaultSection);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Sub-tabs for Owner multi-purpose sections
  const [ownerReviewTab, setOwnerReviewTab] = useState<'documents' | 'escalations'>('documents');
  const [ownerActivityTab, setOwnerActivityTab] = useState<'requests' | 'saved'>('requests');
  const [queuedAskQuestion, setQueuedAskQuestion] = useState<string | null>(null);

  const currentNav = useMemo(
    () => session.navigation.find((n) => n.id === activeSection) ?? session.navigation[0],
    [session.navigation, activeSection]
  );

  const memberDepartment = useMemo(
    () => session.departments.find((d) => d.id === session.member.departmentId),
    [session.departments, session.member.departmentId]
  );

  function handleNavigate(section: NavSectionId) {
    if (section === 'saved_answers' && session.member.role === 'OWNER') {
      setOwnerActivityTab('saved');
      setActiveSection('my_requests');
      return;
    }
    setActiveSection(section);
  }

  function handleReaskFromSaved(question: string) {
    setQueuedAskQuestion(question);
    setActiveSection('ask');
  }

  return (
    <div className="min-h-screen bg-slate-50 flex">
      {/* Mobile drawer overlay */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-30 bg-slate-900/40 lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Role-derived Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 w-64 bg-slate-900 text-slate-100 flex flex-col transition-transform duration-200 lg:static lg:translate-x-0 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="h-16 px-5 flex items-center justify-between border-b border-slate-800">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="inline-flex items-center justify-center w-8 h-8 rounded-lg bg-teal-600 text-white font-semibold text-sm shrink-0">
              Z
            </span>
            <span className="font-semibold tracking-tight text-white truncate">Z-Brain</span>
          </div>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="lg:hidden text-slate-400 hover:text-white p-1"
            aria-label="Close navigation"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <nav className="flex-1 px-3 py-5 space-y-1 overflow-y-auto" aria-label="Workspace navigation">
          {session.navigation.map((item) => {
            const Icon = NAV_ICONS[item.id] ?? MessageSquare;
            const isActive = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveSection(item.id);
                  setMobileMenuOpen(false);
                }}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors text-left whitespace-nowrap ${
                  isActive
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-300 hover:bg-slate-800/60 hover:text-white'
                }`}
              >
                <Icon
                  className={`w-4 h-4 shrink-0 ${isActive ? 'text-teal-400' : 'text-slate-400'}`}
                />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-800 space-y-3">
          <div className="min-w-0">
            <div className="text-sm font-medium text-white truncate">
              {session.member.displayName}
            </div>
            <div className="mt-0.5 text-xs text-slate-400 truncate">
              {ROLE_TITLES[session.member.role]} · {memberDepartment?.name || 'Department'}
            </div>
          </div>
          <button
            type="button"
            onClick={() => void signOutUser()}
            className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-lg transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign out</span>
          </button>
        </div>
      </aside>

      {/* Main content area */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-8 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 -ml-2 text-slate-600 hover:text-slate-900 rounded-lg"
              aria-label="Open navigation"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="font-medium text-slate-900 truncate">
                {session.organization.name}
              </span>
              <span className="text-slate-300" aria-hidden="true">
                /
              </span>
              <span className="text-slate-600 truncate">{currentNav?.label}</span>
            </div>
          </div>

          <div className="text-xs text-slate-500 hidden sm:block whitespace-nowrap">
            {ROLE_TITLES[session.member.role]}
          </div>
        </header>

        <main className="flex-1 px-4 py-8 sm:px-8 overflow-y-auto">
          {session.bootstrappedNow && (
            <div className="max-w-5xl mx-auto mb-6 rounded-xl border border-teal-200 bg-teal-50 px-5 py-4 text-sm text-teal-950">
              Initial organisation <span className="font-semibold">{session.organization.name}</span>{' '}
              has been provisioned for your verified administrator account. You can now add
              departments and issue role-bound invitations.
            </div>
          )}

          {session.acceptedInvitationNow && (
            <div className="max-w-5xl mx-auto mb-6 rounded-xl border border-teal-200 bg-teal-50 px-5 py-4 text-sm text-teal-950">
              Welcome to <span className="font-semibold">{session.organization.name}</span>. Your
              invitation has been verified and activated with the{' '}
              <span className="font-semibold">{ROLE_TITLES[session.member.role]}</span> role.
            </div>
          )}

          {activeSection === 'people_departments' && session.member.role === 'ADMIN' ? (
            <PeopleDepartmentsView
              organization={session.organization}
              currentMember={session.member}
              departments={session.departments}
              onRefreshSession={onRefreshSession}
            />
          ) : activeSection === 'knowledge_hub' && session.member.role === 'OWNER' ? (
            <KnowledgeHubView
              mode="owner"
              currentMember={session.member}
              departments={session.departments}
            />
          ) : activeSection === 'review_queue' && session.member.role === 'OWNER' ? (
            <div className="space-y-6">
              <div className="max-w-5xl mx-auto flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg w-fit">
                <button
                  type="button"
                  onClick={() => setOwnerReviewTab('documents')}
                  className={`px-4 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    ownerReviewTab === 'documents'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Document Approvals
                </button>
                <button
                  type="button"
                  onClick={() => setOwnerReviewTab('escalations')}
                  className={`px-4 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    ownerReviewTab === 'escalations'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Escalated Questions
                </button>
              </div>
              {ownerReviewTab === 'documents' ? (
                <KnowledgeHubView
                  mode="owner_review"
                  currentMember={session.member}
                  departments={session.departments}
                />
              ) : (
                <EscalationsView
                  mode="owner_review"
                  currentMember={session.member}
                  departments={session.departments}
                />
              )}
            </div>
          ) : activeSection === 'connectors_knowledge' && session.member.role === 'ADMIN' ? (
            <KnowledgeHubView
              mode="admin_connectors"
              currentMember={session.member}
              departments={session.departments}
            />
          ) : activeSection === 'library_onboarding' ? (
            <OnboardingLibraryView
              currentMember={session.member}
              departments={session.departments}
              onAskQuestion={handleReaskFromSaved}
              onNavigateToSection={(sec) => handleNavigate(sec)}
            />
          ) : activeSection === 'ask' ? (
            <AskZBrainView
              currentMember={session.member}
              departments={session.departments}
              initialQuestion={queuedAskQuestion}
              onConsumeInitialQuestion={() => setQueuedAskQuestion(null)}
              onNavigateToSection={(sec) => handleNavigate(sec)}
            />
          ) : activeSection === 'routing_queue' && session.member.role === 'ADMIN' ? (
            <EscalationsView
              mode="routing_queue"
              currentMember={session.member}
              departments={session.departments}
            />
          ) : activeSection === 'my_requests' && session.member.role === 'OWNER' ? (
            <div className="space-y-6">
              <div className="max-w-5xl mx-auto flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg w-fit">
                <button
                  type="button"
                  onClick={() => setOwnerActivityTab('requests')}
                  className={`px-4 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    ownerActivityTab === 'requests'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  My Escalated Requests
                </button>
                <button
                  type="button"
                  onClick={() => setOwnerActivityTab('saved')}
                  className={`px-4 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    ownerActivityTab === 'saved'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  My Saved Answers
                </button>
              </div>
              {ownerActivityTab === 'requests' ? (
                <EscalationsView
                  mode="my_requests"
                  currentMember={session.member}
                  departments={session.departments}
                />
              ) : (
                <SavedAnswersView onReaskQuestion={handleReaskFromSaved} />
              )}
            </div>
          ) : activeSection === 'my_requests' ? (
            <EscalationsView
              mode="my_requests"
              currentMember={session.member}
              departments={session.departments}
            />
          ) : activeSection === 'saved_answers' ? (
            <SavedAnswersView onReaskQuestion={handleReaskFromSaved} />
          ) : activeSection === 'insights' &&
            (session.member.role === 'ADMIN' || session.member.role === 'OWNER') ? (
            <InsightsView
              currentMember={session.member}
              onNavigateToSection={(sec) => handleNavigate(sec)}
            />
          ) : (
            <AskZBrainView
              currentMember={session.member}
              departments={session.departments}
              initialQuestion={queuedAskQuestion}
              onConsumeInitialQuestion={() => setQueuedAskQuestion(null)}
              onNavigateToSection={(sec) => handleNavigate(sec)}
            />
          )}
        </main>
      </div>
    </div>
  );
}

