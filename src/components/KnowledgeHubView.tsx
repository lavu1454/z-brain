import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  Edit3,
  Eye,
  FilePlus2,
  FileSpreadsheet,
  FileText,
  History,
  Loader2,
  Mail,
  Play,
  Plug,
  RefreshCw,
  Search,
  Server,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import {
  BLUEPRINT_LIMITS,
  type ConnectorSourceKind,
  type Department,
  type DocumentAudience,
  type DocumentCategory,
  type DocumentRecoveryStatus,
  type DocumentSourceType,
  type DocumentStatus,
  type KnowledgeDocument,
  type Member,
  type SampleResourceInfo,
} from '../../shared/types';
import {
  canManageDepartmentDocument,
  canMemberReadChunks,
  canRunDocumentPipeline,
} from '../../shared/authorization';
import { api, ApiClientError, type ConnectorCatalogItem } from '../lib/apiClient';
import { SourceViewerDrawer } from './SourceViewerDrawer';

type ViewMode = 'owner' | 'owner_review' | 'admin_connectors' | 'employee_library';

type StatusTab = 'ALL' | 'PENDING_APPROVAL' | 'PUBLISHED' | 'FAILED' | 'HISTORY';

const PROCESSING_STAGES = [
  { key: 'received', label: 'File received' },
  { key: 'reading', label: 'Reading & chunking' },
  { key: 'indexing', label: 'Embedding & saving' },
  { key: 'ready', label: 'Ready for approval' },
] as const;

const CATEGORY_OPTIONS: Array<{ value: DocumentCategory; label: string }> = [
  { value: 'POLICY', label: 'Policy' },
  { value: 'GUIDE', label: 'Guide' },
  { value: 'TRAINING', label: 'Training' },
  { value: 'ANNOUNCEMENT', label: 'Announcement' },
  { value: 'FINANCIAL', label: 'Financial' },
  { value: 'SYSTEM_RECORD', label: 'System Record' },
];

const AUDIENCE_OPTIONS: Array<{ value: DocumentAudience; label: string; hint: string }> = [
  { value: 'ORG', label: 'Organisation-wide', hint: 'All active members in the organisation' },
  { value: 'DEPARTMENT', label: 'Department-only', hint: 'Members belonging to the target department' },
  { value: 'RESTRICTED', label: 'Restricted', hint: 'Only explicitly listed user IDs and uploader' },
];

const STATUS_STYLE: Record<DocumentStatus, { label: string; tone: string }> = {
  UPLOADED: { label: 'Uploaded (Incomplete)', tone: 'text-amber-700 font-medium' },
  PROCESSING: { label: 'Processing', tone: 'text-sky-700 font-medium' },
  PENDING_APPROVAL: { label: 'Pending Approval', tone: 'text-amber-700 font-medium' },
  PUBLISHED: { label: 'Published', tone: 'text-teal-700 font-medium' },
  FAILED: { label: 'Failed', tone: 'text-rose-700 font-medium' },
  REJECTED: { label: 'Rejected', tone: 'text-slate-500' },
  SUPERSEDED: { label: 'Superseded', tone: 'text-slate-500' },
  ARCHIVED: { label: 'Archived', tone: 'text-slate-400' },
};

function isStaleProcessingDoc(doc: KnowledgeDocument): boolean {
  if (doc.status !== 'PROCESSING') return false;
  const updatedMs = Date.parse(doc.updatedAt || doc.createdAt || '');
  if (!Number.isFinite(updatedMs)) return true;
  return Date.now() - updatedMs >= BLUEPRINT_LIMITS.PROCESSING_STALE_MS;
}

function getPlainLanguageStage(doc: KnowledgeDocument): string {
  if (doc.status === 'UPLOADED') return 'File received — processing interrupted';
  if (doc.status === 'PROCESSING') {
    return isStaleProcessingDoc(doc)
      ? 'Processing stalled — recovery available'
      : 'Preparing searchable knowledge...';
  }
  if (doc.status === 'PENDING_APPROVAL') return 'Ready for approval';
  if (doc.status === 'ARCHIVED' && doc.errorCode === 'UPLOAD_CANCELLED') {
    return 'Cancelled before processing completed';
  }
  return '';
}

function getFriendlyErrorExplanation(errorCode?: string, errorMessage?: string): string {
  switch (errorCode) {
    case 'OCR_REQUIRED':
      return 'This PDF appears to be a scanned image without selectable text. Upload a text-searchable PDF, DOCX, or TXT file instead.';
    case 'PASSWORD_PROTECTED':
      return 'This file is password-protected or encrypted. Remove encryption and upload an unlocked copy.';
    case 'CORRUPT_PDF':
    case 'CORRUPT_DOCX':
    case 'CORRUPT_XLSX':
    case 'CORRUPT_EML':
    case 'PARSE_FAILED':
      return 'Z-Brain could not read the file structure. Check that the file opens normally and reselect a clean copy.';
    case 'EMPTY_DOCUMENT':
    case 'EMPTY_TXT':
    case 'EMPTY_EML':
    case 'EMPTY_XLSX':
      return 'This file contained no extractable text or spreadsheet rows. Check the file contents and upload a populated copy.';
    case 'PARSE_TIMEOUT':
      return 'Reading this document took too long. Check the file size or format and try again.';
    case 'GEMINI_QUOTA_EXCEEDED':
      return 'The embedding service reached its temporary rate limit. Wait a moment and click Retry—your extracted text is already saved.';
    case 'EMBEDDING_TIMEOUT':
    case 'EMBEDDING_UNAVAILABLE':
      return 'Preparing searchable knowledge timed out temporarily. Click Retry to resume without re-uploading.';
    case 'CONFLICTING_REPLACEMENT':
      return 'Another pending or scheduled replacement already targets that published policy.';
    case 'ACTIVE_CHUNK_LIMIT_EXCEEDED':
      return 'Publishing this file would exceed the 500 active knowledge sections quota. Archive unused documents first.';
    case 'ORG_ACCESS_DENIED':
    case 'PROCESSING_START_FAILED':
      return 'Processing was blocked by a permissions check during an earlier upload. You can now safely resume processing on this record.';
    case 'UPLOAD_CANCELLED':
      return 'This incomplete upload was cancelled by the Knowledge Owner before processing finished.';
    default:
      return errorMessage || 'Document processing did not complete. Use Resume Processing or Retry to recover.';
  }
}

function ProcessingStagesStrip({
  activeStep,
  stalled = false,
}: {
  activeStep: number;
  stalled?: boolean;
}) {
  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-3">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        {PROCESSING_STAGES.map((stage, idx) => {
          const completed = idx < activeStep;
          const current = idx === activeStep;
          return (
            <div key={stage.key} className="flex items-center gap-2 text-xs">
              {completed ? (
                <CheckCircle2 className="w-4 h-4 text-teal-700 shrink-0" />
              ) : current ? (
                stalled ? (
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                ) : (
                  <Loader2 className="w-4 h-4 text-teal-700 animate-spin shrink-0" />
                )
              ) : (
                <Clock className="w-4 h-4 text-slate-300 shrink-0" />
              )}
              <span
                className={
                  completed
                    ? 'text-teal-900 font-medium'
                    : current
                      ? stalled
                        ? 'text-amber-800 font-medium'
                        : 'text-slate-900 font-medium'
                      : 'text-slate-400'
                }
              >
                {stage.label}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function inferDefaultsFromFileName(fileName: string): {
  title: string;
  category: DocumentCategory;
  version: string;
  policyKey: string;
} {
  const withoutExt = fileName.replace(/\.[^.]+$/, '');
  const lower = withoutExt.toLowerCase();
  const title = withoutExt.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim() || fileName;

  let category: DocumentCategory = 'POLICY';
  if (lower.includes('budget') || lower.includes('expense') || lower.includes('finance')) {
    category = fileName.toLowerCase().endsWith('.xlsx') ? 'FINANCIAL' : 'POLICY';
  } else if (lower.includes('announcement') || fileName.toLowerCase().endsWith('.eml')) {
    category = 'ANNOUNCEMENT';
  } else if (lower.includes('handbook') || lower.includes('guide') || lower.includes('access')) {
    category = 'GUIDE';
  } else if (lower.includes('training') || lower.includes('onboarding')) {
    category = 'TRAINING';
  }

  const verMatch = withoutExt.match(/v(\d+(?:\.\d+)?)/i);
  const version = verMatch ? (verMatch[1].includes('.') ? verMatch[1] : `${verMatch[1]}.0`) : '1.0';

  let policyKey = '';
  if (lower.includes('leave') && lower.includes('policy')) {
    policyKey = 'hr-leave-policy';
  } else if (lower.includes('expense') && lower.includes('policy')) {
    policyKey = 'finance-expense-policy';
  } else if (lower.includes('handbook')) {
    policyKey = 'employee-handbook';
  }

  return { title, category, version, policyKey };
}

function suggestNextVersion(currentVersion: string): string {
  const clean = currentVersion.trim().replace(/^v/i, '');
  const majorMinor = clean.match(/^(\d+)\.(\d+)$/);
  if (majorMinor) {
    const major = Number(majorMinor[1]);
    const minor = Number(majorMinor[2]);
    return minor === 0 ? `${major + 1}.0` : `${major}.${minor + 1}`;
  }
  const majorOnly = clean.match(/^(\d+)$/);
  if (majorOnly) {
    return `${Number(majorOnly[1]) + 1}.0`;
  }
  return '2.0';
}

function FormatIcon({ type }: { type: DocumentSourceType }) {
  if (type === 'XLSX') return <FileSpreadsheet className="w-4 h-4 text-slate-500 shrink-0" />;
  if (type === 'EML') return <Mail className="w-4 h-4 text-slate-500 shrink-0" />;
  if (type === 'JSON_CONNECTOR') return <Server className="w-4 h-4 text-slate-500 shrink-0" />;
  return <FileText className="w-4 h-4 text-slate-500 shrink-0" />;
}

interface KnowledgeHubViewProps {
  mode: ViewMode;
  currentMember: Member;
  departments: Department[];
}

export function KnowledgeHubView({ mode, currentMember, departments }: KnowledgeHubViewProps) {
  const isOwner = currentMember.role === 'OWNER';
  const isAdmin = currentMember.role === 'ADMIN';
  const isEmployeeView = mode === 'employee_library';

  const ownedDepartments = useMemo(() => {
    const active = departments.filter((d) => d.active);
    if (!isOwner) return active;
    const set = new Set(currentMember.ownerDepartmentIds);
    return active.filter((d) => set.has(d.id));
  }, [departments, isOwner, currentMember.ownerDepartmentIds]);

  const departmentNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const d of departments) map.set(d.id, d.name);
    return map;
  }, [departments]);

  const [documents, setDocuments] = useState<KnowledgeDocument[]>([]);
  const [connectors, setConnectors] = useState<ConnectorCatalogItem[]>([]);
  const [samples, setSamples] = useState<SampleResourceInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  const [statusTab, setStatusTab] = useState<StatusTab>(
    mode === 'owner_review' ? 'PENDING_APPROVAL' : 'ALL'
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [departmentFilter, setDepartmentFilter] = useState('');

  // Source viewer state
  const [viewingSourceId, setViewingSourceId] = useState<string | null>(null);

  // Upload modal state (Owner only)
  const [uploadOpen, setUploadOpen] = useState(false);
  const [replacingDoc, setReplacingDoc] = useState<KnowledgeDocument | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const defaultOwnedDeptId = useMemo(
    () =>
      ownedDepartments.find((d) => d.id === currentMember.departmentId)?.id ||
      ownedDepartments[0]?.id ||
      currentMember.departmentId,
    [ownedDepartments, currentMember.departmentId]
  );

  const [uploadTitle, setUploadTitle] = useState('');
  const [uploadCategory, setUploadCategory] = useState<DocumentCategory>('POLICY');
  const [uploadDepartmentId, setUploadDepartmentId] = useState(defaultOwnedDeptId);
  const [uploadAudience, setUploadAudience] = useState<DocumentAudience>('ORG');
  const [uploadAllowedUserIds, setUploadAllowedUserIds] = useState('');
  const [uploadVersion, setUploadVersion] = useState('1.0');
  const [uploadEffectiveFrom, setUploadEffectiveFrom] = useState(
    new Date().toISOString().slice(0, 10)
  );
  const [uploadEffectiveTo, setUploadEffectiveTo] = useState('');
  const [uploadPolicyKey, setUploadPolicyKey] = useState('');
  const [uploadSupersedesId, setUploadSupersedesId] = useState('');
  const [showAdvancedUpload, setShowAdvancedUpload] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadStageStep, setUploadStageStep] = useState(0);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Row action & dialog states
  const [busyDocId, setBusyDocId] = useState<string | null>(null);
  const [rejectingDoc, setRejectingDoc] = useState<KnowledgeDocument | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [archivingDoc, setArchivingDoc] = useState<KnowledgeDocument | null>(null);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [errorDetailDoc, setErrorDetailDoc] = useState<KnowledgeDocument | null>(null);
  const [historyDoc, setHistoryDoc] = useState<KnowledgeDocument | null>(null);
  const [historyVersions, setHistoryVersions] = useState<KnowledgeDocument[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [editingDoc, setEditingDoc] = useState<KnowledgeDocument | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editCategory, setEditCategory] = useState<DocumentCategory>('POLICY');
  const [editAudience, setEditAudience] = useState<DocumentAudience>('ORG');
  const [editAllowedUserIds, setEditAllowedUserIds] = useState('');
  const [editVersion, setEditVersion] = useState('');
  const [editPolicyKey, setEditPolicyKey] = useState('');
  const [editEffectiveFrom, setEditEffectiveFrom] = useState('');
  const [editEffectiveTo, setEditEffectiveTo] = useState('');
  const [editSupersedesId, setEditSupersedesId] = useState('');

  // Incomplete upload & stale processing recovery states
  const [resumingDoc, setResumingDoc] = useState<KnowledgeDocument | null>(null);
  const [recoveryInfo, setRecoveryInfo] = useState<DocumentRecoveryStatus | null>(null);
  const [recoveryLoading, setRecoveryLoading] = useState(false);
  const [recoveryFile, setRecoveryFile] = useState<File | null>(null);
  const [resumingInFlight, setResumingInFlight] = useState(false);
  const [resumeStageStep, setResumeStageStep] = useState(0);
  const [resumeError, setResumeError] = useState<string | null>(null);
  const recoveryFileInputRef = useRef<HTMLInputElement | null>(null);

  const [cancellingDoc, setCancellingDoc] = useState<KnowledgeDocument | null>(null);
  const [cancelError, setCancelError] = useState<string | null>(null);

  const [progressDoc, setProgressDoc] = useState<KnowledgeDocument | null>(null);
  const [progressRecovery, setProgressRecovery] = useState<DocumentRecoveryStatus | null>(null);
  const [progressLoading, setProgressLoading] = useState(false);

  // Admin connector state
  const [connectorDeptId, setConnectorDeptId] = useState(
    departments.find((d) => d.active)?.id || currentMember.departmentId
  );
  const [connectorAudience, setConnectorAudience] = useState<'ORG' | 'DEPARTMENT'>('ORG');
  const [connectorVersion, setConnectorVersion] = useState(new Date().toISOString().slice(0, 10));
  const [runningConnectorKind, setRunningConnectorKind] = useState<ConnectorSourceKind | null>(
    null
  );

  // Demo sample files drawer/modal
  const [samplesOpen, setSamplesOpen] = useState(false);
  const [downloadingSampleId, setDownloadingSampleId] = useState<string | null>(null);

  useEffect(() => {
    setStatusTab(mode === 'owner_review' ? 'PENDING_APPROVAL' : 'ALL');
  }, [mode]);

  useEffect(() => {
    if (!isOwner) return;
    if (ownedDepartments.length === 0) return;
    if (!ownedDepartments.some((d) => d.id === uploadDepartmentId)) {
      setUploadDepartmentId(defaultOwnedDeptId);
    }
  }, [isOwner, ownedDepartments, uploadDepartmentId, defaultOwnedDeptId]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const promises: [
        Promise<{ documents: KnowledgeDocument[] }>,
        Promise<{ connectors: ConnectorCatalogItem[] }> | null,
        Promise<{ samples: SampleResourceInfo[] }>,
      ] = [
        api.getDocuments(),
        isAdmin && mode === 'admin_connectors' ? api.getConnectors() : null,
        api.getSamples(),
      ];

      const [docsRes, connRes, samplesRes] = await Promise.all([
        promises[0],
        promises[1] ?? Promise.resolve(null),
        promises[2],
      ]);

      setDocuments(docsRes.documents);
      if (connRes) setConnectors(connRes.connectors);
      setSamples(samplesRes.samples);
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : 'Unable to load knowledge hub resources. Please try again.'
      );
    } finally {
      setLoading(false);
    }
  }, [isAdmin, mode]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (viewingSourceId) {
        setViewingSourceId(null);
      } else if (samplesOpen) {
        setSamplesOpen(false);
      } else if (progressDoc) {
        setProgressDoc(null);
      } else if (errorDetailDoc) {
        setErrorDetailDoc(null);
      } else if (historyDoc) {
        setHistoryDoc(null);
      } else if (resumingDoc && !resumingInFlight) {
        setResumingDoc(null);
        setRecoveryInfo(null);
        setRecoveryFile(null);
        setResumeError(null);
      } else if (cancellingDoc && busyDocId !== cancellingDoc.id) {
        setCancellingDoc(null);
        setCancelError(null);
      } else if (archivingDoc && busyDocId !== archivingDoc.id) {
        setArchivingDoc(null);
        setArchiveError(null);
      } else if (rejectingDoc && busyDocId !== rejectingDoc.id) {
        setRejectingDoc(null);
        setRejectReason('');
      } else if (editingDoc && busyDocId !== editingDoc.id) {
        setEditingDoc(null);
        setEditError(null);
      } else if (uploadOpen && !uploading) {
        setUploadOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    viewingSourceId,
    samplesOpen,
    progressDoc,
    errorDetailDoc,
    historyDoc,
    resumingDoc,
    resumingInFlight,
    cancellingDoc,
    archivingDoc,
    rejectingDoc,
    editingDoc,
    uploadOpen,
    uploading,
    busyDocId,
  ]);

  const pendingCount = useMemo(
    () => documents.filter((d) => d.status === 'PENDING_APPROVAL').length,
    [documents]
  );

  const incompleteManagedDocs = useMemo(
    () =>
      documents.filter(
        (d) =>
          canManageDepartmentDocument(currentMember, d) &&
          (d.status === 'UPLOADED' || isStaleProcessingDoc(d))
      ),
    [documents, currentMember]
  );

  const publishedInSelectedUploadDept = useMemo(
    () =>
      documents.filter(
        (d) =>
          d.status === 'PUBLISHED' &&
          d.ownerDepartmentId === uploadDepartmentId
      ),
    [documents, uploadDepartmentId]
  );

  const filteredDocuments = useMemo(() => {
    return documents.filter((doc) => {
      if (isEmployeeView && doc.status !== 'PUBLISHED') return false;

      if (!isEmployeeView) {
        if (statusTab === 'PENDING_APPROVAL' && doc.status !== 'PENDING_APPROVAL') return false;
        if (statusTab === 'PUBLISHED' && doc.status !== 'PUBLISHED') return false;
        if (statusTab === 'FAILED' && doc.status !== 'FAILED') return false;
        if (
          statusTab === 'HISTORY' &&
          !['SUPERSEDED', 'ARCHIVED', 'REJECTED'].includes(doc.status)
        ) {
          return false;
        }
      }

      if (departmentFilter && doc.ownerDepartmentId !== departmentFilter) return false;

      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const deptName = (departmentNameMap.get(doc.ownerDepartmentId) || '').toLowerCase();
        const matches =
          doc.title.toLowerCase().includes(q) ||
          doc.fileName.toLowerCase().includes(q) ||
          doc.policyKey.toLowerCase().includes(q) ||
          doc.category.toLowerCase().includes(q) ||
          deptName.includes(q);
        if (!matches) return false;
      }

      return true;
    });
  }, [documents, isEmployeeView, statusTab, departmentFilter, searchQuery, departmentNameMap]);

  const handleFilePicked = (file: File | null) => {
    setSelectedFile(file);
    setUploadError(null);
    if (!file) return;
    // In Upload New Version mode, keep the pre-populated replacement metadata intact
    if (replacingDoc) return;
    const defaults = inferDefaultsFromFileName(file.name);
    setUploadTitle(defaults.title);
    setUploadCategory(defaults.category);
    setUploadVersion(defaults.version);
    if (defaults.policyKey) {
      setUploadPolicyKey(defaults.policyKey);
    }
  };

  const resetUploadForm = () => {
    setReplacingDoc(null);
    setSelectedFile(null);
    setUploadTitle('');
    setUploadCategory('POLICY');
    setUploadDepartmentId(defaultOwnedDeptId);
    setUploadAudience('ORG');
    setUploadAllowedUserIds('');
    setUploadVersion('1.0');
    setUploadEffectiveFrom(new Date().toISOString().slice(0, 10));
    setUploadEffectiveTo('');
    setUploadPolicyKey('');
    setUploadSupersedesId('');
    setShowAdvancedUpload(false);
    setUploadError(null);
  };

  const openUploadNewVersion = (doc: KnowledgeDocument) => {
    setReplacingDoc(doc);
    setSelectedFile(null);
    setUploadTitle(doc.title);
    setUploadCategory(doc.category);
    setUploadDepartmentId(doc.ownerDepartmentId);
    setUploadAudience(doc.audience);
    setUploadAllowedUserIds(doc.allowedUserIds.join(', '));
    setUploadVersion(suggestNextVersion(doc.version));
    setUploadEffectiveFrom(new Date().toISOString().slice(0, 10));
    setUploadEffectiveTo('');
    setUploadPolicyKey(doc.policyKey);
    setUploadSupersedesId(doc.id);
    setShowAdvancedUpload(true);
    setUploadError(null);
    setUploadOpen(true);
  };

  const openHistoryModal = async (doc: KnowledgeDocument) => {
    setHistoryDoc(doc);
    setHistoryVersions([]);
    setHistoryError(null);
    setHistoryLoading(true);
    try {
      const res = await api.getDocumentHistory(doc.id);
      setHistoryVersions(res.versions);
    } catch (err) {
      setHistoryError(
        err instanceof ApiClientError ? err.message : 'Unable to load version history.'
      );
    } finally {
      setHistoryLoading(false);
    }
  };

  const openResumeModal = async (doc: KnowledgeDocument) => {
    setResumingDoc(doc);
    setRecoveryInfo(null);
    setRecoveryFile(null);
    setResumeError(null);
    setResumeStageStep(0);
    setRecoveryLoading(true);
    try {
      const { recovery } = await api.getDocumentRecovery(doc.id);
      setRecoveryInfo(recovery);
    } catch (err) {
      setResumeError(
        err instanceof ApiClientError
          ? err.message
          : 'Unable to check recovery status for this document.'
      );
    } finally {
      setRecoveryLoading(false);
    }
  };

  const openProgressModal = async (doc: KnowledgeDocument) => {
    setProgressDoc(doc);
    setProgressRecovery(null);
    setProgressLoading(true);
    try {
      const { recovery } = await api.getDocumentRecovery(doc.id);
      setProgressRecovery(recovery);
    } catch {
      // Keep fallback local stale check if recovery lookup fails
    } finally {
      setProgressLoading(false);
    }
  };

  const handleResumeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resumingDoc) return;
    const needsFile = recoveryInfo?.recoveryMode === 'RESELECT_FILE';
    if (needsFile && !recoveryFile) {
      setResumeError(`Select "${resumingDoc.fileName}" (or a replacement file) to resume processing.`);
      return;
    }

    setResumingInFlight(true);
    setResumeError(null);
    setBanner(null);
    setResumeStageStep(1);

    try {
      const { document } = await api.resumeDocument(resumingDoc.id, recoveryFile ?? undefined);
      setResumeStageStep(3);
      setResumingDoc(null);
      setRecoveryInfo(null);
      setRecoveryFile(null);
      await loadData();

      if (document.status === 'PENDING_APPROVAL') {
        setStatusTab('PENDING_APPROVAL');
        setBanner({
          tone: 'success',
          text: `"${document.title}" finished extraction (${document.chunkCount} sections) and 768-dim embedding. It is now ready for approval.`,
        });
      } else if (document.status === 'FAILED') {
        setStatusTab('FAILED');
        setBanner({
          tone: 'error',
          text: `"${document.title}" could not complete processing: ${getFriendlyErrorExplanation(document.errorCode, document.errorMessage)}`,
        });
      }
    } catch (err) {
      const msg =
        err instanceof ApiClientError ? err.message : 'Unable to resume processing right now.';
      setResumeError(msg);
      if (err instanceof ApiClientError && err.code === 'REUPLOAD_FILE_REQUIRED') {
        setRecoveryInfo((prev) =>
          prev
            ? { ...prev, hasRecoverableContent: false, recoveryMode: 'RESELECT_FILE', message: msg }
            : prev
        );
      }
      await loadData();
    } finally {
      setResumingInFlight(false);
    }
  };

  const handleConfirmCancelUpload = async () => {
    if (!cancellingDoc) return;
    setBusyDocId(cancellingDoc.id);
    setCancelError(null);
    setBanner(null);
    try {
      const targetTitle = cancellingDoc.title;
      await api.cancelUpload(cancellingDoc.id);
      setCancellingDoc(null);
      setProgressDoc(null);
      await loadData();
      setBanner({
        tone: 'success',
        text: `Incomplete upload "${targetTitle}" has been cancelled and moved to history.`,
      });
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'Unable to cancel incomplete upload.';
      setCancelError(msg);
      setBanner({ tone: 'error', text: msg });
    } finally {
      setBusyDocId(null);
    }
  };

  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile) {
      setUploadError('Select a PDF, DOCX, XLSX, EML, or TXT file first.');
      return;
    }
    if (selectedFile.size > BLUEPRINT_LIMITS.MAX_FILE_BYTES) {
      setUploadError('File exceeds the 5 MB demo upload limit. Please select a smaller file.');
      return;
    }
    if (!uploadDepartmentId || !ownedDepartments.some((d) => d.id === uploadDepartmentId)) {
      setUploadError('Select one of your assigned owner departments before uploading.');
      return;
    }

    setUploading(true);
    setUploadStageStep(1);
    setUploadError(null);
    setBanner(null);

    try {
      const formData = new FormData();
      formData.append('file', selectedFile);
      formData.append('title', uploadTitle.trim());
      formData.append('category', uploadCategory);
      formData.append('ownerDepartmentId', uploadDepartmentId);
      formData.append('audience', uploadAudience);
      if (uploadAudience === 'RESTRICTED' && uploadAllowedUserIds.trim()) {
        formData.append('allowedUserIds', uploadAllowedUserIds.trim());
      }
      formData.append('version', uploadVersion.trim() || '1.0');
      formData.append('effectiveFrom', uploadEffectiveFrom);
      if (uploadEffectiveTo.trim()) formData.append('effectiveTo', uploadEffectiveTo.trim());
      if (uploadPolicyKey.trim()) formData.append('policyKey', uploadPolicyKey.trim());
      if (uploadSupersedesId.trim()) formData.append('supersedesId', uploadSupersedesId.trim());

      const wasReplacement = Boolean(replacingDoc || uploadSupersedesId.trim());
      const { document } = await api.uploadDocument(formData);
      setUploadStageStep(3);
      setUploadOpen(false);
      resetUploadForm();
      await loadData();

      if (document.status === 'PENDING_APPROVAL') {
        setStatusTab('PENDING_APPROVAL');
        setBanner({
          tone: 'success',
          text: wasReplacement
            ? `"${document.title}" v${document.version} is ready for approval. The existing published version remains active until this replacement is approved and reaches its effective date.`
            : `"${document.title}" extracted (${document.chunkCount} sections) and indexed with 768-dim Gemini embeddings. Review and approve it to publish.`,
        });
      } else if (document.status === 'FAILED') {
        setStatusTab('FAILED');
        setBanner({
          tone: 'error',
          text: wasReplacement
            ? `"${document.title}" v${document.version} could not finish processing: ${getFriendlyErrorExplanation(document.errorCode, document.errorMessage)} The currently published version remains active.`
            : `"${document.title}" could not finish processing: ${getFriendlyErrorExplanation(document.errorCode, document.errorMessage)}`,
        });
      }
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'Upload failed. Please try again.';
      setUploadError(msg);
      setBanner({
        tone: 'error',
        text: msg,
      });
      await loadData();
    } finally {
      setUploading(false);
    }
  };

  const handleApprove = async (doc: KnowledgeDocument) => {
    setBusyDocId(doc.id);
    setBanner(null);
    const todayIso = new Date().toISOString().slice(0, 10);
    try {
      const { document } = await api.approveDocument(doc.id);
      await loadData();
      setBanner({
        tone: 'success',
        text: document.supersedesId
          ? document.effectiveFrom > todayIso
            ? `"${document.title}" v${document.version} is approved and scheduled for ${document.effectiveFrom}. The existing published version remains active until then.`
            : `"${document.title}" v${document.version} is now published and its previous version has been marked Superseded.`
          : `"${document.title}" v${document.version} is now approved and published to permitted members.`,
      });
    } catch (err) {
      setBanner({
        tone: 'error',
        text: err instanceof ApiClientError ? err.message : 'Approval failed.',
      });
    } finally {
      setBusyDocId(null);
    }
  };

  const handleRejectSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectingDoc) return;
    setBusyDocId(rejectingDoc.id);
    setBanner(null);
    try {
      await api.rejectDocument(rejectingDoc.id, rejectReason.trim());
      setRejectingDoc(null);
      setRejectReason('');
      await loadData();
      setBanner({ tone: 'success', text: 'Pending document rejected and kept out of active search.' });
    } catch (err) {
      setBanner({
        tone: 'error',
        text: err instanceof ApiClientError ? err.message : 'Unable to reject document.',
      });
    } finally {
      setBusyDocId(null);
    }
  };

  const handleRetry = async (doc: KnowledgeDocument) => {
    setBusyDocId(doc.id);
    setBanner(null);
    try {
      const { document } = await api.retryDocument(doc.id);
      await loadData();
      setBanner({
        tone: document.status === 'PENDING_APPROVAL' ? 'success' : 'error',
        text:
          document.status === 'PENDING_APPROVAL'
            ? `"${document.title}" finished embedding cleanly and is now Pending Approval.`
            : `Retry failed (${document.errorCode}): ${document.errorMessage}`,
      });
    } catch (err) {
      setBanner({
        tone: 'error',
        text: err instanceof ApiClientError ? err.message : 'Unable to retry processing.',
      });
    } finally {
      setBusyDocId(null);
    }
  };

  const handleConfirmArchive = async () => {
    if (!archivingDoc) return;
    setBusyDocId(archivingDoc.id);
    setArchiveError(null);
    setBanner(null);
    try {
      const targetTitle = archivingDoc.title;
      await api.archiveDocument(archivingDoc.id);
      setArchivingDoc(null);
      await loadData();
      setBanner({
        tone: 'success',
        text: `"${targetTitle}" has been archived and immediately removed from current AI answers. Version history is preserved.`,
      });
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'Unable to archive document.';
      setArchiveError(msg);
      setBanner({ tone: 'error', text: msg });
    } finally {
      setBusyDocId(null);
    }
  };

  const openEditModal = (doc: KnowledgeDocument) => {
    setEditingDoc(doc);
    setEditError(null);
    setEditTitle(doc.title);
    setEditCategory(doc.category);
    setEditAudience(doc.audience);
    setEditAllowedUserIds(doc.allowedUserIds.join(', '));
    setEditVersion(doc.version);
    setEditPolicyKey(doc.policyKey);
    setEditEffectiveFrom(doc.effectiveFrom);
    setEditEffectiveTo(doc.effectiveTo);
    setEditSupersedesId(doc.supersedesId);
  };

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingDoc) return;
    setBusyDocId(editingDoc.id);
    setEditError(null);
    setBanner(null);
    try {
      const payload: Parameters<typeof api.updateDocument>[1] = {
        title: editTitle.trim(),
        category: editCategory,
        audience: editAudience,
        policyKey: editPolicyKey.trim(),
        effectiveTo: editEffectiveTo.trim(),
      };
      if (editAudience === 'RESTRICTED') {
        payload.allowedUserIds = editAllowedUserIds
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
      }
      if (editingDoc.status !== 'PUBLISHED') {
        payload.version = editVersion.trim();
        payload.effectiveFrom = editEffectiveFrom;
        payload.supersedesId = editSupersedesId.trim();
      }
      await api.updateDocument(editingDoc.id, payload);
      setEditingDoc(null);
      await loadData();
      setBanner({ tone: 'success', text: 'Document details updated.' });
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'Unable to save metadata changes.';
      setEditError(msg);
      setBanner({ tone: 'error', text: msg });
    } finally {
      setBusyDocId(null);
    }
  };

  const handleRunConnector = async (connector: ConnectorCatalogItem) => {
    setRunningConnectorKind(connector.sourceKind);
    setBanner(null);
    try {
      const { document } = await api.runConnectorImport({
        sourceKind: connector.sourceKind,
        departmentId: connectorDeptId,
        audience: connectorAudience,
        version: connectorVersion.trim() || new Date().toISOString().slice(0, 10),
      });
      await loadData();
      setBanner({
        tone: document.status === 'PENDING_APPROVAL' ? 'success' : 'error',
        text:
          document.status === 'PENDING_APPROVAL'
            ? `Imported ${document.sourceMetadata.recordCount ?? 0} structured records into "${document.title}". Status is Pending Approval for the target department Knowledge Owner.`
            : `Connector import saved with status ${document.status}: ${document.errorMessage}`,
      });
    } catch (err) {
      setBanner({
        tone: 'error',
        text: err instanceof ApiClientError ? err.message : 'Connector import failed.',
      });
    } finally {
      setRunningConnectorKind(null);
    }
  };

  const handleDownloadSample = async (sample: SampleResourceInfo) => {
    setDownloadingSampleId(sample.id);
    try {
      await api.downloadSample(sample.id, sample.fileName);
    } catch (err) {
      setBanner({
        tone: 'error',
        text: err instanceof ApiClientError ? err.message : 'Unable to download sample file.',
      });
    } finally {
      setDownloadingSampleId(null);
    }
  };

  const headingTitle =
    mode === 'employee_library'
      ? 'Knowledge Library'
      : mode === 'owner_review'
        ? 'Review Queue'
        : mode === 'admin_connectors'
          ? 'Connectors & Knowledge'
          : 'Knowledge Hub';

  const headingSubtitle =
    mode === 'employee_library'
      ? 'Browse verified company policies, guides, and resources permitted for your role.'
      : mode === 'owner_review'
        ? 'Review extracted uploads and connector imports before publishing them to employees.'
        : mode === 'admin_connectors'
          ? 'Run read-only internal record imports and inspect permitted organisation resources.'
          : 'Upload, review, approve, version, and maintain authoritative department knowledge sources.';

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">{headingTitle}</h1>
          <p className="mt-1 text-sm text-slate-600">{headingSubtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {!isEmployeeView && (
            <button
              type="button"
              onClick={() => setSamplesOpen(true)}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors"
            >
              <Download className="w-4 h-4 text-slate-500" />
              <span>Demo Sample Files</span>
            </button>
          )}

          {isOwner && (
            <button
              type="button"
              onClick={() => {
                resetUploadForm();
                setUploadOpen(true);
              }}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors"
            >
              <Upload className="w-4 h-4" />
              <span>Upload Document</span>
            </button>
          )}
        </div>
      </div>

      {/* Feedback Banner */}
      {banner && (
        <div
          className={`rounded-xl border px-4 py-3.5 text-sm flex items-start justify-between gap-3 ${
            banner.tone === 'success'
              ? 'border-teal-200 bg-teal-50 text-teal-950'
              : 'border-rose-200 bg-rose-50 text-rose-900'
          }`}
        >
          <div className="flex items-start gap-2.5">
            {banner.tone === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
            )}
            <span>{banner.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="text-slate-400 hover:text-slate-700"
            aria-label="Dismiss notification"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Actionable Recovery Notice for Incomplete or Stalled Uploads */}
      {!isEmployeeView && incompleteManagedDocs.length > 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3.5 text-sm text-amber-950 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <div>
              <p className="font-medium">
                {incompleteManagedDocs.length === 1
                  ? '1 incomplete upload requires recovery'
                  : `${incompleteManagedDocs.length} incomplete uploads require recovery`}
              </p>
              <p className="text-xs text-amber-900/80 mt-0.5">
                Use <span className="font-medium">Resume Processing</span> on each row to extract
                and index the existing document record without creating duplicates, or choose{' '}
                <span className="font-medium">Cancel Upload</span> to retire it.
              </p>
            </div>
          </div>
          {statusTab !== 'ALL' && (
            <button
              type="button"
              onClick={() => setStatusTab('ALL')}
              className="shrink-0 px-3 py-1.5 text-xs font-medium text-amber-950 bg-white border border-amber-300 rounded-lg hover:bg-amber-100/60"
            >
              Show Incomplete Uploads
            </button>
          )}
        </div>
      )}

      {/* Admin Internal System Connectors Panel */}
      {isAdmin && mode === 'admin_connectors' && (
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200">
            <div>
              <div className="flex items-center gap-2">
                <Plug className="w-4 h-4 text-teal-700" />
                <h2 className="text-base font-semibold text-slate-900">
                  Internal System Connectors (Read-Only JSON)
                </h2>
              </div>
              <p className="mt-1 text-xs text-slate-500">
                Imported records run through the standard chunking, 768-dim Gemini embedding, and
                Knowledge Owner approval pipeline. Administrators cannot directly publish policies.
              </p>
            </div>
          </div>

          {/* Import Target Settings */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-sm">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Target department (approving owner)
              </label>
              <select
                value={connectorDeptId}
                onChange={(e) => setConnectorDeptId(e.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600"
              >
                {departments
                  .filter((d) => d.active)
                  .map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Access audience
              </label>
              <select
                value={connectorAudience}
                onChange={(e) => setConnectorAudience(e.target.value as 'ORG' | 'DEPARTMENT')}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600"
              >
                <option value="ORG">Organisation-wide</option>
                <option value="DEPARTMENT">Department-only</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Snapshot version label
              </label>
              <input
                type="text"
                value={connectorVersion}
                onChange={(e) => setConnectorVersion(e.target.value)}
                placeholder="2026-01-15"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600"
              />
            </div>
          </div>

          <div className="divide-y divide-slate-200 border border-slate-200 rounded-xl">
            {connectors.map((conn) => {
              const isRunning = runningConnectorKind === conn.sourceKind;
              return (
                <div
                  key={conn.id}
                  className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <Server className="w-4 h-4 text-teal-700 shrink-0" />
                      <h3 className="text-sm font-medium text-slate-900">{conn.name}</h3>
                    </div>
                    <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                      {conn.description}
                    </p>
                    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500 font-mono tabular-nums">
                      <span>
                        Last sync:{' '}
                        {conn.record?.lastSyncAt
                          ? new Date(conn.record.lastSyncAt).toLocaleString()
                          : 'Never'}
                      </span>
                      {conn.record && (
                        <span>
                          Records: {conn.record.lastSyncRecordCount} ({conn.record.lastSyncStatus})
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="shrink-0">
                    <button
                      type="button"
                      disabled={!conn.configured || runningConnectorKind !== null}
                      onClick={() => void handleRunConnector(conn)}
                      className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 disabled:cursor-not-allowed rounded-lg transition-colors"
                    >
                      {isRunning ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="w-3.5 h-3.5" />
                      )}
                      <span>{isRunning ? 'Importing...' : 'Run Import'}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Search, Status Tabs & Document Table */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-4 sm:p-5 border-b border-slate-200 space-y-4">
          {!isEmployeeView && (
            <div className="flex flex-wrap items-center gap-1 border-b border-slate-100 pb-3">
              {(
                [
                  { id: 'ALL', label: 'All Sources' },
                  {
                    id: 'PENDING_APPROVAL',
                    label: `Pending Approval (${pendingCount})`,
                  },
                  { id: 'PUBLISHED', label: 'Published' },
                  { id: 'FAILED', label: 'Failed' },
                  { id: 'HISTORY', label: 'Superseded & Archived' },
                ] as Array<{ id: StatusTab; label: string }>
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setStatusTab(tab.id)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors ${
                    statusTab === tab.id
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          )}

          <div className="flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={
                  isEmployeeView
                    ? 'Search policies, guides, and handbooks...'
                    : 'Search by title, file name, policy ID, or department...'
                }
                className="w-full pl-9 pr-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600"
              />
            </div>

            <select
              value={departmentFilter}
              onChange={(e) => setDepartmentFilter(e.target.value)}
              aria-label="Filter by department"
              className="sm:w-52 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-teal-600"
            >
              <option value="">All Departments</option>
              {departments
                .filter((d) => d.active)
                .map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
            </select>

            <button
              type="button"
              onClick={() => void loadData()}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-sm text-slate-600 border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* Document List Body */}
        {loading ? (
          <div className="py-16 flex flex-col items-center justify-center gap-3 text-sm text-slate-500">
            <Loader2 className="w-5 h-5 animate-spin text-teal-700" />
            <span>Loading permitted knowledge sources...</span>
          </div>
        ) : error ? (
          <div className="p-6 text-sm text-rose-800 flex items-center justify-between gap-4">
            <span>{error}</span>
            <button
              type="button"
              onClick={() => void loadData()}
              className="px-3 py-1.5 text-xs font-medium bg-slate-900 text-white rounded-lg"
            >
              Retry
            </button>
          </div>
        ) : filteredDocuments.length === 0 ? (
          <div className="py-16 px-6 text-center">
            <p className="text-sm font-medium text-slate-900">
              {isEmployeeView
                ? 'No published knowledge resources are available yet.'
                : 'No documents match the current filter.'}
            </p>
            <p className="mt-1 text-xs text-slate-500 max-w-md mx-auto">
              {isEmployeeView
                ? 'Published company policies and department guides approved by your Knowledge Owners will appear here.'
                : isOwner
                  ? 'Upload a PDF, DOCX, XLSX, EML, or TXT document—or download the synthetic Nova Technologies demo files to test the workflow.'
                  : 'Run the read-only JSON connector above or wait for department Knowledge Owners to upload and publish sources.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500">
                <tr>
                  <th className="px-5 py-3 text-left font-medium">Resource</th>
                  <th className="px-4 py-3 text-left font-medium">Department</th>
                  <th className="px-4 py-3 text-left font-medium">Access</th>
                  <th className="px-4 py-3 text-left font-medium">Version & Effective</th>
                  {!isEmployeeView && <th className="px-4 py-3 text-left font-medium">Status</th>}
                  <th className="px-5 py-3 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {filteredDocuments.map((doc) => {
                  const canManageThisDoc = canManageDepartmentDocument(currentMember, doc);
                  const canViewSource = canMemberReadChunks(currentMember, doc);
                  const canRetryThisDoc =
                    doc.status === 'FAILED' &&
                    doc.chunkCount > 0 &&
                    canRunDocumentPipeline(currentMember, doc);
                  const isBusy = busyDocId === doc.id;
                  const statusMeta = STATUS_STYLE[doc.status];

                  return (
                    <tr key={doc.id} className="hover:bg-slate-50/60 transition-colors">
                      <td className="px-5 py-3.5 max-w-sm">
                        <div className="flex items-start gap-2.5">
                          <div className="mt-0.5">
                            <FormatIcon type={doc.sourceType} />
                          </div>
                          <div className="min-w-0">
                            {canViewSource ? (
                              <button
                                type="button"
                                onClick={() => setViewingSourceId(doc.id)}
                                className="font-medium text-slate-900 hover:text-teal-700 text-left break-words"
                              >
                                {doc.title}
                              </button>
                            ) : (
                              <span className="font-medium text-slate-900 text-left break-words">
                                {doc.title}
                              </span>
                            )}
                            <div className="mt-0.5 text-xs text-slate-500 truncate">
                              {doc.category.replace('_', ' ')} · {doc.sourceType.replace('_', ' ')}
                              {doc.policyKey ? ` · ${doc.policyKey}` : ''}
                            </div>
                            {doc.status === 'FAILED' && (
                              <div className="mt-1 text-xs text-rose-700">
                                {getFriendlyErrorExplanation(doc.errorCode, doc.errorMessage)}
                              </div>
                            )}
                            {doc.status === 'REJECTED' && doc.rejectionReason && (
                              <div className="mt-1 text-xs text-amber-800">
                                Rejected: {doc.rejectionReason}
                              </div>
                            )}
                            {(doc.status === 'UPLOADED' ||
                              doc.status === 'PROCESSING' ||
                              (doc.status === 'ARCHIVED' &&
                                doc.errorCode === 'UPLOAD_CANCELLED')) && (
                              <div className="mt-1 text-xs text-slate-500">
                                {getPlainLanguageStage(doc)}
                              </div>
                            )}
                          </div>
                        </div>
                      </td>

                      <td className="px-4 py-3.5 text-xs text-slate-700 whitespace-nowrap">
                        {departmentNameMap.get(doc.ownerDepartmentId) || doc.ownerDepartmentId}
                      </td>

                      <td className="px-4 py-3.5 text-xs text-slate-700 whitespace-nowrap">
                        {doc.audience === 'ORG'
                          ? 'Organisation'
                          : doc.audience === 'DEPARTMENT'
                            ? 'Department'
                            : 'Restricted'}
                      </td>

                      <td className="px-4 py-3.5 text-xs text-slate-600 font-mono tabular-nums whitespace-nowrap">
                        <div>v{doc.version}</div>
                        <div className="text-slate-400">{doc.effectiveFrom}</div>
                      </td>

                      {!isEmployeeView && (
                        <td className="px-4 py-3.5 text-xs whitespace-nowrap">
                          <div className={statusMeta.tone}>
                            {doc.status === 'PROCESSING' && isStaleProcessingDoc(doc)
                              ? 'Processing (Stalled)'
                              : doc.status === 'PUBLISHED' &&
                                  doc.effectiveFrom > new Date().toISOString().slice(0, 10)
                                ? `Scheduled (${doc.effectiveFrom})`
                                : statusMeta.label}
                          </div>
                          {doc.chunkCount > 0 && (
                            <div className="text-slate-400 font-mono tabular-nums">
                              {doc.chunkCount} sections
                            </div>
                          )}
                        </td>
                      )}

                      <td className="px-5 py-3.5 text-right whitespace-nowrap">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                          {/* PUBLISHED: View, Upload New Version, Edit Details, Version History, Archive */}
                          {doc.status === 'PUBLISHED' && (
                            <>
                              <button
                                type="button"
                                onClick={() => setViewingSourceId(doc.id)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50"
                              >
                                <Eye className="w-3.5 h-3.5" />
                                <span>View</span>
                              </button>

                              {canManageThisDoc && (
                                <>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => openUploadNewVersion(doc)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 rounded-lg hover:bg-teal-100"
                                  >
                                    <FilePlus2 className="w-3.5 h-3.5" />
                                    <span>Upload New Version</span>
                                  </button>

                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => openEditModal(doc)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50"
                                  >
                                    <Edit3 className="w-3.5 h-3.5" />
                                    <span>Edit Details</span>
                                  </button>
                                </>
                              )}

                              {!isEmployeeView && (
                                <button
                                  type="button"
                                  onClick={() => void openHistoryModal(doc)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-600 border border-slate-200 rounded-lg hover:bg-slate-50"
                                >
                                  <History className="w-3.5 h-3.5" />
                                  <span>History</span>
                                </button>
                              )}

                              {canManageThisDoc && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => {
                                    setArchiveError(null);
                                    setArchivingDoc(doc);
                                  }}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-rose-700 border border-rose-200 rounded-lg hover:bg-rose-50"
                                >
                                  <Archive className="w-3.5 h-3.5" />
                                  <span>Archive</span>
                                </button>
                              )}
                            </>
                          )}

                          {/* PENDING APPROVAL: View, Approve & Publish, Reject (plus Edit Details before approval) */}
                          {doc.status === 'PENDING_APPROVAL' && (
                            <>
                              {canViewSource && (
                                <button
                                  type="button"
                                  onClick={() => setViewingSourceId(doc.id)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50"
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                  <span>View</span>
                                </button>
                              )}

                              {canManageThisDoc && (
                                <>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleApprove(doc)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-lg"
                                  >
                                    {isBusy ? (
                                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                    ) : (
                                      <CheckCircle2 className="w-3.5 h-3.5" />
                                    )}
                                    <span>Approve & Publish</span>
                                  </button>

                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => {
                                      setRejectingDoc(doc);
                                      setRejectReason('');
                                    }}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-rose-700 border border-rose-200 rounded-lg hover:bg-rose-50"
                                  >
                                    <XCircle className="w-3.5 h-3.5" />
                                    <span>Reject</span>
                                  </button>

                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => openEditModal(doc)}
                                    className="p-1.5 text-slate-500 hover:text-slate-900 rounded-lg hover:bg-slate-100"
                                    title="Edit details before approval"
                                    aria-label="Edit details before approval"
                                  >
                                    <Edit3 className="w-3.5 h-3.5" />
                                  </button>
                                </>
                              )}
                            </>
                          )}

                          {/* UPLOADED (Incomplete): View, Resume Processing, Cancel Upload */}
                          {doc.status === 'UPLOADED' && (
                            <>
                              {canViewSource && (
                                <button
                                  type="button"
                                  onClick={() => setViewingSourceId(doc.id)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50"
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                  <span>View</span>
                                </button>
                              )}

                              {canManageThisDoc && (
                                <>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void openResumeModal(doc)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-lg"
                                  >
                                    <Play className="w-3.5 h-3.5" />
                                    <span>Resume Processing</span>
                                  </button>

                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => {
                                      setCancelError(null);
                                      setCancellingDoc(doc);
                                    }}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-rose-700 border border-rose-200 rounded-lg hover:bg-rose-50"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                    <span>Cancel Upload</span>
                                  </button>
                                </>
                              )}
                            </>
                          )}

                          {/* PROCESSING: View Progress (with stale-processing recovery) */}
                          {doc.status === 'PROCESSING' && (
                            <>
                              <button
                                type="button"
                                onClick={() => void openProgressModal(doc)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-sky-800 bg-sky-50 border border-sky-200 rounded-lg hover:bg-sky-100"
                              >
                                {isStaleProcessingDoc(doc) ? (
                                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                                ) : (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                )}
                                <span>View Progress</span>
                              </button>

                              {canManageThisDoc && isStaleProcessingDoc(doc) && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void openResumeModal(doc)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-lg"
                                >
                                  <Play className="w-3.5 h-3.5" />
                                  <span>Resume Processing</span>
                                </button>
                              )}
                            </>
                          )}

                          {/* FAILED: View Error, Retry (or Recover with File when 0 chunks staged) */}
                          {doc.status === 'FAILED' && (
                            <>
                              <button
                                type="button"
                                onClick={() => setErrorDetailDoc(doc)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-rose-800 border border-rose-200 bg-rose-50 rounded-lg hover:bg-rose-100"
                              >
                                <AlertTriangle className="w-3.5 h-3.5" />
                                <span>View Error</span>
                              </button>

                              {canRetryThisDoc ? (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleRetry(doc)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-800 border border-slate-200 rounded-lg hover:bg-slate-50"
                                >
                                  <RefreshCw className={`w-3.5 h-3.5 ${isBusy ? 'animate-spin' : ''}`} />
                                  <span>Retry</span>
                                </button>
                              ) : (
                                canManageThisDoc && (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void openResumeModal(doc)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-800 border border-slate-200 rounded-lg hover:bg-slate-50"
                                  >
                                    <RefreshCw className="w-3.5 h-3.5" />
                                    <span>Retry</span>
                                  </button>
                                )
                              )}

                              {canManageThisDoc && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => {
                                    setArchiveError(null);
                                    setArchivingDoc(doc);
                                  }}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-rose-700 border border-rose-200 rounded-lg hover:bg-rose-50"
                                >
                                  <Archive className="w-3.5 h-3.5" />
                                  <span>Archive</span>
                                </button>
                              )}
                            </>
                          )}

                          {/* SUPERSEDED or ARCHIVED: View & History */}
                          {(doc.status === 'SUPERSEDED' || doc.status === 'ARCHIVED') && (
                            <>
                              {canViewSource && (
                                <button
                                  type="button"
                                  onClick={() => setViewingSourceId(doc.id)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50"
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                  <span>View</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => void openHistoryModal(doc)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-600 border border-slate-200 rounded-lg hover:bg-slate-50"
                              >
                                <History className="w-3.5 h-3.5" />
                                <span>History</span>
                              </button>
                            </>
                          )}

                          {/* REJECTED: View & History */}
                          {doc.status === 'REJECTED' && (
                            <>
                              {canViewSource && (
                                <button
                                  type="button"
                                  onClick={() => setViewingSourceId(doc.id)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50"
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                  <span>View</span>
                                </button>
                              )}
                              {!isEmployeeView && (
                                <button
                                  type="button"
                                  onClick={() => void openHistoryModal(doc)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-600 border border-slate-200 rounded-lg hover:bg-slate-50"
                                >
                                  <History className="w-3.5 h-3.5" />
                                  <span>History</span>
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Upload Document Modal (Owner Only) */}
      {uploadOpen && isOwner && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Upload knowledge document"
        >
          <div className="w-full max-w-2xl bg-white rounded-xl border border-slate-200 shadow-xl max-h-[92vh] flex flex-col">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  {replacingDoc ? 'Upload New Version' : 'Upload Knowledge Source'}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {replacingDoc
                    ? `Replacing "${replacingDoc.title}" (v${replacingDoc.version}). No need to archive the current version—it stays active until this replacement is approved and effective.`
                    : 'PDF, DOCX, XLSX, EML, or TXT up to 5 MB. Files enter Pending Approval after extraction and 768-dim embedding.'}
                </p>
              </div>
              <button
                type="button"
                disabled={uploading}
                onClick={() => {
                  setUploadOpen(false);
                  setReplacingDoc(null);
                }}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
                aria-label="Close upload dialog"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleUploadSubmit} className="overflow-y-auto px-6 py-5 space-y-5">
              {replacingDoc && (
                <div className="rounded-lg border border-teal-200 bg-teal-50/70 px-3.5 py-2.5 text-xs text-teal-950 flex items-start gap-2">
                  <FilePlus2 className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
                  <div>
                    <span className="font-medium">
                      Replacing published version v{replacingDoc.version}
                    </span>{' '}
                    ({replacingDoc.fileName}). Once this new file is processed and approved, v
                    {replacingDoc.version} will automatically move to Superseded in version history.
                  </div>
                </div>
              )}
              {uploadError && (
                <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span>{uploadError}</span>
                </div>
              )}
              {/* Drag and Drop Zone */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragActive(false);
                  const dropped = e.dataTransfer.files?.[0] ?? null;
                  handleFilePicked(dropped);
                }}
                className={`rounded-xl border-2 border-dashed p-5 text-center transition-colors ${
                  dragActive
                    ? 'border-teal-600 bg-teal-50/50'
                    : 'border-slate-200 bg-slate-50/60 hover:border-slate-300'
                }`}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".pdf,.docx,.xlsx,.eml,.txt"
                  className="hidden"
                  onChange={(e) => handleFilePicked(e.target.files?.[0] ?? null)}
                />
                {selectedFile ? (
                  <div className="flex items-center justify-between gap-3 text-left">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-900 truncate">
                        {selectedFile.name}
                      </p>
                      <p className="text-xs text-slate-500 font-mono tabular-nums mt-0.5">
                        {(selectedFile.size / 1024).toFixed(1)} KB
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
                    >
                      Change file
                    </button>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <Upload className="w-6 h-6 text-slate-400 mx-auto" />
                    <p className="text-sm text-slate-700">
                      Drag and drop a file here, or{' '}
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="font-medium text-teal-700 hover:underline"
                      >
                        browse from your device
                      </button>
                    </p>
                    <p className="text-xs text-slate-500">
                      Supported: PDF (text-searchable), DOCX, XLSX, EML, TXT · Max 5 MB
                    </p>
                  </div>
                )}
              </div>

              {/* Core Metadata */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Document title
                  </label>
                  <input
                    type="text"
                    required
                    minLength={2}
                    maxLength={160}
                    value={uploadTitle}
                    onChange={(e) => setUploadTitle(e.target.value)}
                    placeholder="e.g. Annual Leave Policy"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-600"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Department
                  </label>
                  <select
                    value={uploadDepartmentId}
                    disabled={Boolean(replacingDoc)}
                    onChange={(e) => setUploadDepartmentId(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white disabled:bg-slate-50 disabled:text-slate-600 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-600"
                  >
                    {ownedDepartments.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Category</label>
                  <select
                    value={uploadCategory}
                    onChange={(e) => setUploadCategory(e.target.value as DocumentCategory)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-600"
                  >
                    {CATEGORY_OPTIONS.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Access audience
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {AUDIENCE_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setUploadAudience(opt.value)}
                        className={`p-3 rounded-lg border text-left transition-colors ${
                          uploadAudience === opt.value
                            ? 'border-teal-600 bg-teal-50/50 text-slate-900'
                            : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <div className="text-xs font-medium">{opt.label}</div>
                        <div className="text-[11px] text-slate-500 mt-0.5">{opt.hint}</div>
                      </button>
                    ))}
                  </div>
                </div>

                {uploadAudience === 'RESTRICTED' && (
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Permitted user IDs (comma-separated, you are included automatically)
                    </label>
                    <input
                      type="text"
                      value={uploadAllowedUserIds}
                      onChange={(e) => setUploadAllowedUserIds(e.target.value)}
                      placeholder="uid_1, uid_2"
                      className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-teal-600"
                    />
                  </div>
                )}
              </div>

              {/* Progressive Disclosure: Version, Effective Date & Replacement Metadata */}
              <div className="border-t border-slate-200 pt-4">
                {!replacingDoc && (
                  <button
                    type="button"
                    onClick={() => setShowAdvancedUpload((v) => !v)}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 hover:text-slate-900"
                  >
                    {showAdvancedUpload ? (
                      <ChevronUp className="w-4 h-4" />
                    ) : (
                      <ChevronDown className="w-4 h-4" />
                    )}
                    <span>Version, policy ID, effective dates & replacement settings</span>
                  </button>
                )}

                {(showAdvancedUpload || Boolean(replacingDoc)) && (
                  <div className={`${replacingDoc ? '' : 'mt-4'} grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm`}>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Version
                      </label>
                      <input
                        type="text"
                        required
                        value={uploadVersion}
                        onChange={(e) => setUploadVersion(e.target.value)}
                        placeholder="1.0"
                        className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-teal-600"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Policy identifier {replacingDoc?.policyKey ? '(inherited)' : '(optional)'}
                      </label>
                      <input
                        type="text"
                        value={uploadPolicyKey}
                        readOnly={Boolean(replacingDoc?.policyKey)}
                        onChange={(e) => setUploadPolicyKey(e.target.value)}
                        placeholder="e.g. hr-leave-policy"
                        className="w-full rounded-lg border border-slate-200 read-only:bg-slate-50 read-only:text-slate-600 px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-teal-600"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Effective date
                      </label>
                      <input
                        type="date"
                        required
                        value={uploadEffectiveFrom}
                        onChange={(e) => setUploadEffectiveFrom(e.target.value)}
                        className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-teal-600"
                      />
                      {uploadSupersedesId &&
                        uploadEffectiveFrom > new Date().toISOString().slice(0, 10) && (
                          <p className="mt-1 text-[11px] text-amber-700">
                            Future effective date: the current published version will remain active
                            and cannot be superseded until {uploadEffectiveFrom}.
                          </p>
                        )}
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Expiry date (optional)
                      </label>
                      <input
                        type="date"
                        value={uploadEffectiveTo}
                        onChange={(e) => setUploadEffectiveTo(e.target.value)}
                        className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-teal-600"
                      />
                    </div>

                    <div className="sm:col-span-2">
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Replaces previous published version
                      </label>
                      <select
                        value={uploadSupersedesId}
                        disabled={Boolean(replacingDoc)}
                        onChange={(e) => {
                          const nextId = e.target.value;
                          setUploadSupersedesId(nextId);
                          const match = publishedInSelectedUploadDept.find((d) => d.id === nextId);
                          if (match) {
                            if (match.policyKey) setUploadPolicyKey(match.policyKey);
                            setUploadVersion(suggestNextVersion(match.version));
                          }
                        }}
                        className="w-full rounded-lg border border-slate-200 bg-white disabled:bg-slate-50 disabled:text-slate-600 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-600"
                      >
                        <option value="">None (new standalone document)</option>
                        {publishedInSelectedUploadDept.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.title} (v{d.version}
                            {d.policyKey ? ` · ${d.policyKey}` : ''})
                          </option>
                        ))}
                      </select>
                      <p className="mt-1 text-[11px] text-slate-500">
                        The existing published document stays active while this replacement is
                        processing or pending approval, and moves to Superseded only when approved.
                      </p>
                    </div>
                  </div>
                )}
              </div>

              {uploading && <ProcessingStagesStrip activeStep={uploadStageStep} />}

              <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-3">
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => {
                    setUploadOpen(false);
                    setReplacingDoc(null);
                  }}
                  className="px-4 py-2 text-sm font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={uploading || !selectedFile}
                  className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 rounded-lg transition-colors"
                >
                  {uploading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>{PROCESSING_STAGES[uploadStageStep]?.label || 'Processing'}...</span>
                    </>
                  ) : (
                    <>
                      <Upload className="w-4 h-4" />
                      <span>{replacingDoc ? 'Upload New Version' : 'Upload & Process'}</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reject Reason Modal */}
      {rejectingDoc && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Reject pending document"
        >
          <form
            onSubmit={handleRejectSubmit}
            className="w-full max-w-md bg-white rounded-xl border border-slate-200 shadow-xl p-6 space-y-4"
          >
            <h2 className="text-base font-semibold text-slate-900">Reject Pending Document</h2>
            <p className="text-xs text-slate-600">
              Provide a brief reason for rejecting{' '}
              <span className="font-medium text-slate-900">{rejectingDoc.title}</span>. Rejected
              documents are never exposed to employees.
            </p>
            <textarea
              required
              minLength={3}
              maxLength={400}
              rows={3}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="e.g. Outdated figures; please upload the revised Q1 edition."
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-600"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRejectingDoc(null)}
                className="px-3.5 py-2 text-sm text-slate-700 border border-slate-200 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyDocId === rejectingDoc.id}
                className="px-3.5 py-2 text-sm font-medium text-white bg-rose-700 hover:bg-rose-800 rounded-lg"
              >
                Confirm Rejection
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Edit Details Modal */}
      {editingDoc && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Edit document details"
        >
          <form
            onSubmit={handleEditSubmit}
            className="w-full max-w-lg bg-white rounded-xl border border-slate-200 shadow-xl p-6 space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900">Edit Document Details</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {editingDoc.status === 'PUBLISHED'
                    ? 'Published file content, version, and effective start date cannot be overwritten here. Use Upload New Version to publish a revised edition.'
                    : 'Update metadata before approving this document for publication.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingDoc(null)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {editError && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <span>{editError}</span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">Title</label>
                <input
                  type="text"
                  required
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Category</label>
                <select
                  value={editCategory}
                  onChange={(e) => setEditCategory(e.target.value as DocumentCategory)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"
                >
                  {CATEGORY_OPTIONS.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Access audience
                </label>
                <select
                  value={editAudience}
                  onChange={(e) => setEditAudience(e.target.value as DocumentAudience)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"
                >
                  {AUDIENCE_OPTIONS.map((a) => (
                    <option key={a.value} value={a.value}>
                      {a.label}
                    </option>
                  ))}
                </select>
              </div>
              {editAudience === 'RESTRICTED' && (
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Permitted user IDs (comma-separated)
                  </label>
                  <input
                    type="text"
                    value={editAllowedUserIds}
                    onChange={(e) => setEditAllowedUserIds(e.target.value)}
                    placeholder="uid_1, uid_2"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono"
                  />
                </div>
              )}
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Version</label>
                <input
                  type="text"
                  required
                  disabled={editingDoc.status === 'PUBLISHED'}
                  value={editVersion}
                  onChange={(e) => setEditVersion(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 disabled:bg-slate-50 disabled:text-slate-500 px-3 py-2 text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Policy ID</label>
                <input
                  type="text"
                  value={editPolicyKey}
                  onChange={(e) => setEditPolicyKey(e.target.value)}
                  placeholder="e.g. hr-leave-policy"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Effective date
                </label>
                <input
                  type="date"
                  required
                  disabled={editingDoc.status === 'PUBLISHED'}
                  value={editEffectiveFrom}
                  onChange={(e) => setEditEffectiveFrom(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 disabled:bg-slate-50 disabled:text-slate-500 px-3 py-2 text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Expiry date</label>
                <input
                  type="date"
                  value={editEffectiveTo}
                  onChange={(e) => setEditEffectiveTo(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono"
                />
              </div>
              {editingDoc.status !== 'PUBLISHED' && (
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Replaces published document (optional)
                  </label>
                  <select
                    value={editSupersedesId}
                    onChange={(e) => setEditSupersedesId(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"
                  >
                    <option value="">None</option>
                    {documents
                      .filter(
                        (d) =>
                          d.id !== editingDoc.id &&
                          d.status === 'PUBLISHED' &&
                          d.ownerDepartmentId === editingDoc.ownerDepartmentId
                      )
                      .map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.title} (v{d.version}
                          {d.policyKey ? ` · ${d.policyKey}` : ''})
                        </option>
                      ))}
                  </select>
                </div>
              )}
            </div>

            {editingDoc.status === 'PUBLISHED' && editAudience !== editingDoc.audience && (
              <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                Changing audience immediately updates which users can view this published document
                and is recorded in the organisation audit log.
              </p>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingDoc(null)}
                className="px-3.5 py-2 text-sm text-slate-700 border border-slate-200 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyDocId === editingDoc.id}
                className="px-4 py-2 text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-lg"
              >
                {busyDocId === editingDoc.id ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Archive Confirmation Modal */}
      {archivingDoc && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Confirm archive document"
        >
          <div className="w-full max-w-md bg-white rounded-xl border border-slate-200 shadow-xl p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-lg bg-rose-50 text-rose-700 shrink-0">
                <Archive className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-slate-900">Archive Document?</h2>
                <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                  Archiving <span className="font-medium text-slate-900">{archivingDoc.title}</span>{' '}
                  (v{archivingDoc.version}) manually retires it so it will no longer be available
                  for current AI answers or employee search. Historical records and version history
                  are preserved.
                </p>
                <p className="mt-2 text-xs text-slate-500">
                  If you are publishing an updated edition, cancel and use{' '}
                  <span className="font-medium text-teal-800">Upload New Version</span> instead.
                </p>
              </div>
            </div>

            {archiveError && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900">
                {archiveError}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={busyDocId === archivingDoc.id}
                onClick={() => {
                  setArchivingDoc(null);
                  setArchiveError(null);
                }}
                className="px-3.5 py-2 text-sm text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyDocId === archivingDoc.id}
                onClick={() => void handleConfirmArchive()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-rose-700 hover:bg-rose-800 disabled:opacity-50 rounded-lg"
              >
                {busyDocId === archivingDoc.id && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Confirm Archive</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Version History Modal */}
      {historyDoc && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Document version history"
          onClick={() => setHistoryDoc(null)}
        >
          <div
            className="w-full max-w-xl bg-white rounded-xl border border-slate-200 shadow-xl max-h-[85vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-4 border-b border-slate-200 flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <History className="w-4 h-4 text-teal-700" />
                  <h2 className="text-base font-semibold text-slate-900">Version History</h2>
                </div>
                <p className="text-xs text-slate-500 mt-0.5">
                  {historyDoc.title}
                  {historyDoc.policyKey ? ` · ${historyDoc.policyKey}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setHistoryDoc(null)}
                className="p-1 text-slate-400 hover:text-slate-700"
                aria-label="Close version history"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="overflow-y-auto px-6 py-4 space-y-3">
              {historyLoading ? (
                <div className="py-10 flex items-center justify-center gap-2 text-sm text-slate-500">
                  <Loader2 className="w-4 h-4 animate-spin text-teal-700" />
                  <span>Loading version timeline...</span>
                </div>
              ) : historyError ? (
                <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-900">
                  {historyError}
                </div>
              ) : historyVersions.length === 0 ? (
                <p className="text-xs text-slate-500 py-6 text-center">
                  No related versions found.
                </p>
              ) : (
                historyVersions.map((ver) => {
                  const meta = STATUS_STYLE[ver.status];
                  const isCurrentSelected = ver.id === historyDoc.id;
                  const replacedDoc = historyVersions.find((v) => v.id === ver.supersedesId);
                  const replacedByDoc = historyVersions.find((v) => v.id === ver.supersededById);
                  return (
                    <div
                      key={ver.id}
                      className={`rounded-lg border p-3.5 flex items-start justify-between gap-4 ${
                        ver.status === 'PUBLISHED'
                          ? 'border-teal-200 bg-teal-50/40'
                          : isCurrentSelected
                            ? 'border-slate-300 bg-slate-50/70'
                            : 'border-slate-200 bg-white'
                      }`}
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-slate-900 font-mono">
                            v{ver.version}
                          </span>
                          <span className={`text-xs ${meta.tone}`}>{meta.label}</span>
                          {ver.status === 'PUBLISHED' && (
                            <span className="text-[11px] text-teal-800">· Active in AI search</span>
                          )}
                          {(ver.status === 'SUPERSEDED' || ver.status === 'ARCHIVED') && (
                            <span className="text-[11px] text-slate-400">
                              · Excluded from current answers
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-700 truncate">
                          {ver.title} ({ver.fileName})
                        </p>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500 font-mono tabular-nums">
                          <span className="inline-flex items-center gap-1">
                            <Clock className="w-3 h-3" />
                            Effective {ver.effectiveFrom}
                            {ver.effectiveTo ? ` to ${ver.effectiveTo}` : ''}
                          </span>
                          {replacedDoc && <span>Replaces v{replacedDoc.version}</span>}
                          {replacedByDoc && <span>Replaced by v{replacedByDoc.version}</span>}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setHistoryDoc(null);
                          setViewingSourceId(ver.id);
                        }}
                        className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>View</span>
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Failed Processing Error Detail Modal */}
      {errorDetailDoc && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Document processing error details"
          onClick={() => setErrorDetailDoc(null)}
        >
          <div
            className="w-full max-w-md bg-white rounded-xl border border-slate-200 shadow-xl p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
                <div>
                  <h2 className="text-base font-semibold text-slate-900">Processing Error</h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {errorDetailDoc.title} (v{errorDetailDoc.version})
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setErrorDetailDoc(null)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-lg border border-rose-200 bg-rose-50 p-3.5 space-y-1.5 text-xs">
              <p className="text-rose-900 font-medium leading-relaxed">
                {getFriendlyErrorExplanation(errorDetailDoc.errorCode, errorDetailDoc.errorMessage)}
              </p>
              {errorDetailDoc.errorCode && (
                <div className="font-mono text-[11px] text-rose-700/80">
                  Reference code: {errorDetailDoc.errorCode}
                </div>
              )}
            </div>

            {errorDetailDoc.supersedesId && (
              <p className="text-xs text-slate-600">
                Because this replacement failed processing, the previously published version remains
                active and unaffected.
              </p>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setErrorDetailDoc(null)}
                className="px-3.5 py-2 text-sm text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50"
              >
                Close
              </button>
              {errorDetailDoc.chunkCount > 0 ? (
                <button
                  type="button"
                  disabled={busyDocId === errorDetailDoc.id}
                  onClick={() => {
                    const target = errorDetailDoc;
                    setErrorDetailDoc(null);
                    void handleRetry(target);
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Retry Processing</span>
                </button>
              ) : (
                canManageDepartmentDocument(currentMember, errorDetailDoc) && (
                  <button
                    type="button"
                    disabled={busyDocId === errorDetailDoc.id}
                    onClick={() => {
                      const target = errorDetailDoc;
                      setErrorDetailDoc(null);
                      void openResumeModal(target);
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>Reselect File & Recover</span>
                  </button>
                )
              )}
            </div>
          </div>
        </div>
      )}

      {/* Resume Processing / Recover Incomplete Upload Modal */}
      {resumingDoc && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Resume document processing"
        >
          <form
            onSubmit={handleResumeSubmit}
            className="w-full max-w-lg bg-white rounded-xl border border-slate-200 shadow-xl p-6 space-y-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900">Resume Processing</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {resumingDoc.title} (v{resumingDoc.version}) · {resumingDoc.fileName}
                </p>
              </div>
              <button
                type="button"
                disabled={resumingInFlight}
                onClick={() => {
                  setResumingDoc(null);
                  setRecoveryInfo(null);
                  setRecoveryFile(null);
                  setResumeError(null);
                }}
                className="p-1 text-slate-400 hover:text-slate-700"
                aria-label="Close resume modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {recoveryLoading ? (
              <div className="py-8 flex items-center justify-center gap-2 text-sm text-slate-500">
                <Loader2 className="w-4 h-4 animate-spin text-teal-700" />
                <span>Checking server recovery status...</span>
              </div>
            ) : (
              <>
                {recoveryInfo && (
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs text-slate-700 space-y-1">
                    <div className="font-medium text-slate-900">{recoveryInfo.stageLabel}</div>
                    <p className="leading-relaxed">{recoveryInfo.message}</p>
                  </div>
                )}

                {(!recoveryInfo || recoveryInfo.recoveryMode === 'RESELECT_FILE') && (
                  <div className="space-y-2">
                    <label className="block text-xs font-medium text-slate-700">
                      Reselect file to recover this document record (no duplicate will be created)
                    </label>
                    <input
                      ref={recoveryFileInputRef}
                      type="file"
                      accept=".pdf,.docx,.xlsx,.eml,.txt"
                      onChange={(e) => {
                        setRecoveryFile(e.target.files?.[0] ?? null);
                        setResumeError(null);
                      }}
                      className="hidden"
                    />
                    <div
                      onClick={() => recoveryFileInputRef.current?.click()}
                      className="cursor-pointer rounded-xl border-2 border-dashed border-slate-300 hover:border-teal-600 p-5 text-center transition-colors"
                    >
                      {recoveryFile ? (
                        <div className="space-y-1">
                          <p className="text-sm font-medium text-slate-900">{recoveryFile.name}</p>
                          <p className="text-xs text-slate-500">
                            {(recoveryFile.size / 1024).toFixed(1)} KB · Click to choose another
                            file
                          </p>
                        </div>
                      ) : (
                        <div className="space-y-1">
                          <Upload className="w-5 h-5 text-slate-400 mx-auto" />
                          <p className="text-sm font-medium text-slate-800">
                            Select {resumingDoc.fileName}
                          </p>
                          <p className="text-xs text-slate-500">
                            PDF, DOCX, XLSX, EML, or TXT up to 5 MB
                          </p>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {resumingInFlight && <ProcessingStagesStrip activeStep={resumeStageStep} />}

                {resumeError && (
                  <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900">
                    {resumeError}
                  </div>
                )}

                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    disabled={resumingInFlight}
                    onClick={() => {
                      setResumingDoc(null);
                      setRecoveryInfo(null);
                      setRecoveryFile(null);
                      setResumeError(null);
                    }}
                    className="px-3.5 py-2 text-sm text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={
                      resumingInFlight ||
                      ((!recoveryInfo || recoveryInfo.recoveryMode === 'RESELECT_FILE') &&
                        !recoveryFile)
                    }
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 rounded-lg"
                  >
                    {resumingInFlight ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>{PROCESSING_STAGES[resumeStageStep]?.label || 'Processing'}...</span>
                      </>
                    ) : (
                      <>
                        <Play className="w-3.5 h-3.5" />
                        <span>Resume Processing</span>
                      </>
                    )}
                  </button>
                </div>
              </>
            )}
          </form>
        </div>
      )}

      {/* Cancel Incomplete Upload Confirmation Modal */}
      {cancellingDoc && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Confirm cancel incomplete upload"
        >
          <div className="w-full max-w-md bg-white rounded-xl border border-slate-200 shadow-xl p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-lg bg-rose-50 text-rose-700 shrink-0">
                <Trash2 className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-slate-900">Cancel Incomplete Upload?</h2>
                <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                  This retires the incomplete upload record for{' '}
                  <span className="font-medium text-slate-900">{cancellingDoc.title}</span> (v
                  {cancellingDoc.version}) into archived history so it no longer blocks fresh
                  uploads. Published policies are unaffected.
                </p>
              </div>
            </div>

            {cancelError && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900">
                {cancelError}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={busyDocId === cancellingDoc.id}
                onClick={() => {
                  setCancellingDoc(null);
                  setCancelError(null);
                }}
                className="px-3.5 py-2 text-sm text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50"
              >
                Keep Record
              </button>
              <button
                type="button"
                disabled={busyDocId === cancellingDoc.id}
                onClick={() => void handleConfirmCancelUpload()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-rose-700 hover:bg-rose-800 disabled:opacity-50 rounded-lg"
              >
                {busyDocId === cancellingDoc.id && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Cancel Upload</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Processing Progress & Stale-Recovery Modal */}
      {progressDoc && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Document processing progress"
          onClick={() => setProgressDoc(null)}
        >
          <div
            className="w-full max-w-lg bg-white rounded-xl border border-slate-200 shadow-xl p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900">Processing Progress</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {progressDoc.title} (v{progressDoc.version}) · {progressDoc.fileName}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setProgressDoc(null)}
                className="p-1 text-slate-400 hover:text-slate-700"
                aria-label="Close progress modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <ProcessingStagesStrip
              activeStep={2}
              stalled={Boolean(progressRecovery?.isStaleProcessing || isStaleProcessingDoc(progressDoc))}
            />

            {progressLoading ? (
              <div className="text-xs text-slate-500 flex items-center gap-2">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-teal-700" />
                <span>Checking current status...</span>
              </div>
            ) : (
              <p className="text-xs text-slate-600 leading-relaxed">
                {progressRecovery?.message || getPlainLanguageStage(progressDoc)}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={async () => {
                  const targetId = progressDoc.id;
                  await loadData();
                  const latestRes = await api.getDocuments().catch(() => null);
                  const refreshed = latestRes?.documents.find((d) => d.id === targetId);
                  await openProgressModal(refreshed ?? progressDoc);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Refresh Status</span>
              </button>

              {canManageDepartmentDocument(currentMember, progressDoc) &&
                (progressRecovery?.isStaleProcessing || isStaleProcessingDoc(progressDoc)) && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        const target = progressDoc;
                        setProgressDoc(null);
                        setCancelError(null);
                        setCancellingDoc(target);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-rose-700 border border-rose-200 rounded-lg hover:bg-rose-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Cancel Upload</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const target = progressDoc;
                        setProgressDoc(null);
                        void openResumeModal(target);
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
                    >
                      <Play className="w-3.5 h-3.5" />
                      <span>Resume Processing</span>
                    </button>
                  </>
                )}
            </div>
          </div>
        </div>
      )}

      {/* Synthetic Nova Technologies Downloadable Sample Files Modal */}
      {samplesOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Download synthetic demonstration files"
          onClick={() => setSamplesOpen(false)}
        >
          <div
            className="w-full max-w-2xl bg-white rounded-xl border border-slate-200 shadow-xl max-h-[88vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-4 border-b border-slate-200 flex items-start justify-between gap-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Synthetic Nova Technologies Demo Files
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Fictional demonstration files generated on demand for testing upload, chunking,
                  version supersession, and spreadsheet extraction. None are auto-published.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSamplesOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="overflow-y-auto divide-y divide-slate-100 px-6 py-2">
              {samples.map((sample) => (
                <div key={sample.id} className="py-3.5 flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-900">{sample.fileName}</p>
                    <p className="text-xs text-slate-600 mt-0.5">{sample.description}</p>
                    <p className="text-[11px] text-slate-400 mt-1">
                      Suggested: {sample.recommendedDepartment} · {sample.recommendedAudience} ·{' '}
                      v{sample.recommendedVersion}
                      {sample.recommendedPolicyKey ? ` · ${sample.recommendedPolicyKey}` : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={downloadingSampleId === sample.id}
                    onClick={() => void handleDownloadSample(sample)}
                    className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
                  >
                    {downloadingSampleId === sample.id ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Download className="w-3.5 h-3.5" />
                    )}
                    <span>Download</span>
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Permission-Protected Source Viewer Drawer */}
      <SourceViewerDrawer
        documentId={viewingSourceId}
        onClose={() => setViewingSourceId(null)}
      />
    </div>
  );
}
