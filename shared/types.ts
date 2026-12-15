export type Role = 'ADMIN' | 'OWNER' | 'EMPLOYEE';

export type InvitationStatus = 'PENDING' | 'ACCEPTED' | 'REVOKED';

export type AuditOutcome = 'SUCCESS' | 'DENIED' | 'FAILURE';

export type NavSectionId =
  | 'ask'
  | 'library_onboarding'
  | 'my_requests'
  | 'saved_answers'
  | 'review_queue'
  | 'knowledge_hub'
  | 'insights'
  | 'routing_queue'
  | 'people_departments'
  | 'connectors_knowledge';

export interface NavItem {
  id: NavSectionId;
  label: string;
  description: string;
  phaseAvailable: boolean;
}

export interface Organization {
  id: string;
  name: string;
  active: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface Department {
  id: string;
  orgId: string;
  name: string;
  description: string;
  active: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface Member {
  uid: string;
  orgId: string;
  verifiedEmail: string;
  displayName: string;
  role: Role;
  departmentId: string;
  ownerDepartmentIds: string[];
  active: boolean;
  invitationId: string;
  createdAt: string;
  updatedAt: string;
}

export interface Invitation {
  id: string;
  orgId: string;
  orgName: string;
  emailLower: string;
  role: Role;
  departmentId: string;
  ownerDepartmentIds: string[];
  status: InvitationStatus;
  invitedBy: string;
  acceptedByUid: string;
  acceptedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AuditLog {
  id: string;
  orgId: string;
  actorId: string;
  action: string;
  targetId: string;
  outcome: AuditOutcome;
  summary: string;
  timestamp: string;
}

// ============================================================================
// Phase 2: Knowledge Hub, Documents, Chunks, Source Viewer & Connectors
// ============================================================================

export type DocumentCategory =
  | 'POLICY'
  | 'GUIDE'
  | 'TRAINING'
  | 'ANNOUNCEMENT'
  | 'FINANCIAL'
  | 'SYSTEM_RECORD'
  | 'APPROVED_QA';

export type DocumentSourceType =
  | 'PDF'
  | 'DOCX'
  | 'XLSX'
  | 'EML'
  | 'TXT'
  | 'JSON_CONNECTOR'
  | 'APPROVED_QA';

export type DocumentAudience = 'ORG' | 'DEPARTMENT' | 'RESTRICTED';

export type DocumentStatus =
  | 'UPLOADED'
  | 'PROCESSING'
  | 'PENDING_APPROVAL'
  | 'PUBLISHED'
  | 'FAILED'
  | 'REJECTED'
  | 'SUPERSEDED'
  | 'ARCHIVED';

export interface SourceMetadata {
  sizeBytes: number;
  mimeType: string;
  pageCount?: number;
  sheetNames?: string[];
  sender?: string;
  subject?: string;
  sentDate?: string;
  connectorId?: string;
  connectorName?: string;
  recordCount?: number;
  isSyntheticDemo?: boolean;
  lastSyncedAt?: string;
}

export interface KnowledgeDocument {
  id: string;
  orgId: string;
  title: string;
  category: DocumentCategory;
  sourceType: DocumentSourceType;
  fileName: string;
  ownerDepartmentId: string;
  responsibleOwnerId: string;
  audience: DocumentAudience;
  allowedUserIds: string[];
  publishedAllowedUserIds?: string[];
  policyKey: string;
  version: string;
  effectiveFrom: string;
  effectiveTo: string;
  supersedesId: string;
  supersededById: string;
  status: DocumentStatus;
  contentHash: string;
  operationId: string;
  activeIndexGeneration: number;
  stagingIndexGeneration: number;
  chunkCount: number;
  embeddingModel: string;
  embeddingDimensions: number;
  sourceMetadata: SourceMetadata;
  errorCode: string;
  errorMessage: string;
  rejectionReason: string;
  createdBy: string;
  approvedBy: string;
  approvedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChunkLocator {
  type: DocumentSourceType;
  label: string;
  page?: number;
  section?: string;
  paragraphStart?: number;
  paragraphEnd?: number;
  sheet?: string;
  rowStart?: number;
  rowEnd?: number;
  columns?: string[];
  sender?: string;
  subject?: string;
  sentDate?: string;
  lineStart?: number;
  lineEnd?: number;
  systemName?: string;
  recordId?: string;
}

export type StructuredRowValue = string | number | boolean | null;
export type StructuredRow = Record<string, StructuredRowValue>;

export interface DocumentChunk {
  id: string;
  orgId: string;
  documentId: string;
  indexGeneration: number;
  chunkIndex: number;
  text: string;
  locator: ChunkLocator;
  structuredRows: StructuredRow[];
  embedding: number[];
  embeddingModel: string;
  embeddingDimensions: number;
  ready: boolean;
  createdAt: string;
}

/** Public-safe chunk returned to the Source Viewer (omits heavy raw embedding vector). */
export interface SourceChunkView {
  id: string;
  chunkIndex: number;
  indexGeneration: number;
  text: string;
  locator: ChunkLocator;
  structuredRows: StructuredRow[];
  embeddingDimensions: number;
  ready: boolean;
}

export interface SourceViewerPayload {
  document: KnowledgeDocument;
  chunks: SourceChunkView[];
  departmentName: string;
  isCurrentlyApplicable: boolean;
}

export type DocumentRecoveryMode = 'DIRECT_RESUME' | 'RESELECT_FILE' | 'NOT_APPLICABLE';

export interface DocumentRecoveryStatus {
  documentId: string;
  status: DocumentStatus;
  fileName: string;
  isStaleProcessing: boolean;
  elapsedSinceUpdateMs: number;
  hasStagedChunks: boolean;
  hasCachedFile: boolean;
  hasRecoverableContent: boolean;
  recoveryMode: DocumentRecoveryMode;
  stageLabel: string;
  message: string;
}

export type ConnectorSourceKind = 'SYNTHETIC_FIXTURE' | 'ALLOWLISTED_HTTPS';

export interface SystemConnectorRecord {
  id: string;
  orgId: string;
  name: string;
  sourceKind: ConnectorSourceKind;
  departmentId: string;
  audience: 'ORG' | 'DEPARTMENT';
  active: boolean;
  lastSyncAt: string;
  lastSyncStatus: 'SUCCESS' | 'FAILED' | 'NEVER';
  lastSyncRecordCount: number;
  lastSyncDocumentId: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface SampleResourceInfo {
  id: string;
  fileName: string;
  title: string;
  format: 'PDF' | 'DOCX' | 'XLSX' | 'EML' | 'JSON';
  recommendedDepartment: string;
  recommendedAudience: DocumentAudience;
  recommendedCategory: DocumentCategory;
  recommendedVersion: string;
  recommendedPolicyKey: string;
  description: string;
  isSyntheticDemo: true;
}

// ============================================================================
// Phase 3: Ask Z-Brain (Grounded Retrieval, Citations & Q&A Audit Logs)
// ============================================================================

export type QaAnswerStatus = 'ANSWERED' | 'INSUFFICIENT_EVIDENCE' | 'ESCALATED';

export interface QaCitation {
  refId: string;
  documentId: string;
  documentTitle: string;
  documentVersion: string;
  departmentId: string;
  departmentName: string;
  sourceType: DocumentSourceType;
  chunkId: string;
  chunkIndex: number;
  locator: ChunkLocator;
  excerpt: string;
  structuredRows: StructuredRow[];
  contentHash?: string;
}

export interface AskRequest {
  question: string;
  departmentId?: string;
}

export type QaReliabilityStatus =
  | 'SUPPORTED'
  | 'PARTIAL'
  | 'CONFLICTING'
  | 'INSUFFICIENT_EVIDENCE';

export interface AskResponse {
  status: 'ANSWERED' | 'INSUFFICIENT_EVIDENCE';
  reliabilityStatus?: QaReliabilityStatus;
  question: string;
  answer: string;
  citations: QaCitation[];
  canEscalate: boolean;
  suggestedDepartmentId: string;
  qaLogId: string;
  model: string;
  searchedDocumentCount: number;
  searchedChunkCount: number;
  insufficientReason?: string;
}

export interface QaInteractionLog {
  id: string;
  orgId: string;
  uid: string;
  departmentId: string;
  questionSummary: string;
  answerStatus: QaAnswerStatus;
  citedDocumentIds: string[];
  citedDepartmentIds: string[];
  escalationId: string;
  createdAt: string;
}

// ============================================================================
// Phase 4: Escalations, Clarification Workflow & Approved Q&A Publishing
// ============================================================================

export type EscalationStatus =
  | 'OPEN'
  | 'IN_REVIEW'
  | 'NEEDS_CLARIFICATION'
  | 'RESOLVED'
  | 'REJECTED';

export interface EscalationTicket {
  id: string;
  orgId: string;
  requesterUid: string;
  requesterName: string;
  requesterDepartmentId: string;
  targetDepartmentId: string;
  assignedOwnerUid: string;
  status: EscalationStatus;
  question: string;
  contextNotes: string;
  clarificationPrompt: string;
  clarificationReply: string;
  resolutionAnswer: string;
  rejectionReason: string;
  citedDocumentIds: string[];
  publishedDocId: string;
  qaLogId: string;
  createdAt: string;
  updatedAt: string;
  resolvedAt?: string;
}

export interface EscalationQueuePayload {
  escalations: EscalationTicket[];
  ownerCandidates: Array<{
    uid: string;
    displayName: string;
    departmentId: string;
    ownerDepartmentIds: string[];
  }>;
}

// ============================================================================
// Phase 5: Saved Answers (Freshness Detection) & Scoped Insights
// ============================================================================

export type SavedAnswerFreshness = 'CURRENT' | 'SUPERSEDED' | 'EXPIRED' | 'ACCESS_REVOKED';

export interface SavedCitationSnapshot {
  documentId: string;
  documentTitle: string;
  documentVersion: string;
  departmentId: string;
  departmentName: string;
  sourceType: DocumentSourceType;
  chunkId: string;
  locatorLabel: string;
  excerpt: string;
  contentHash: string;
}

export interface SavedAnswerRecord {
  id: string;
  orgId: string;
  uid: string;
  title: string;
  question: string;
  answerText: string;
  citations: SavedCitationSnapshot[];
  citedDocumentIds: string[];
  qaLogId: string;
  createdAt: string;
  updatedAt: string;
}

export interface SavedAnswerFreshnessNotice {
  documentId: string;
  documentTitle: string;
  previousVersion: string;
  issue: SavedAnswerFreshness;
  replacementDocId?: string;
  replacementTitle?: string;
  replacementVersion?: string;
  detail: string;
}

export interface SavedAnswerView extends SavedAnswerRecord {
  freshness: SavedAnswerFreshness;
  notices: SavedAnswerFreshnessNotice[];
}

export interface DepartmentInsightsRow {
  departmentId: string;
  departmentName: string;
  publishedDocs: number;
  pendingApprovals: number;
  failedDocs: number;
  openEscalations: number;
  resolvedEscalations: number;
  questionGaps: number;
}

export interface InsightsGapItem {
  id: string;
  questionSummary: string;
  departmentId: string;
  departmentName: string;
  answerStatus: QaAnswerStatus;
  escalationId: string;
  createdAt: string;
}

export interface RepeatedGapItem {
  questionSummary: string;
  count: number;
  departmentId: string;
  departmentName: string;
  lastAskedAt: string;
}

export interface InsightsPayload {
  scope: 'ORG' | 'DEPARTMENT';
  scopedDepartmentIds: string[];
  summary: {
    publishedDocs: number;
    pendingApprovals: number;
    failedOrIncompleteDocs: number;
    totalActiveChunks: number;
    openEscalations: number;
    needsClarificationEscalations: number;
    unassignedEscalations: number;
    resolvedEscalations: number;
    resolvedAvgHours?: number | null;
    publishedApprovedQaDocs: number;
    totalQuestionsAsked: number;
    answeredQuestions: number;
    insufficientEvidenceQuestions: number;
  };
  departmentBreakdown: DepartmentInsightsRow[];
  recentGaps: InsightsGapItem[];
  repeatedGaps?: RepeatedGapItem[];
}

export interface ApiErrorBody {
  code: string;
  message: string;
  retryable: boolean;
  httpStatus?: number;
}

export interface ApiSuccessResponse<T> {
  data: T;
}

export interface ApiErrorResponse {
  error: ApiErrorBody;
}

export type ApiResponse<T> = ApiSuccessResponse<T> | ApiErrorResponse;

export interface MeResponse {
  organization: Organization;
  member: Member;
  departments: Department[];
  navigation: NavItem[];
  bootstrappedNow: boolean;
  acceptedInvitationNow: boolean;
}

export interface HealthResponse {
  status: 'ok' | 'degraded';
  service: string;
  phase: number;
  firebaseConfigured: boolean;
  geminiConfigured: boolean;
  timestamp: string;
}

// Validation boundaries synced with firebase-blueprint.json & master specification
export const BLUEPRINT_LIMITS = {
  ID_PATTERN: /^[a-zA-Z0-9_-]+$/,
  POLICY_KEY_PATTERN: /^[a-zA-Z0-9_-]*$/,
  DATE_PATTERN: /^\d{4}-\d{2}-\d{2}$/,
  ID_MAX_LENGTH: 128,
  ORG_NAME_MIN: 2,
  ORG_NAME_MAX: 120,
  DEPT_NAME_MIN: 2,
  DEPT_NAME_MAX: 100,
  DEPT_DESC_MAX: 300,
  DISPLAY_NAME_MIN: 1,
  DISPLAY_NAME_MAX: 120,
  EMAIL_MAX: 254,
  OWNER_DEPARTMENTS_MAX: 20,
  AUDIT_SUMMARY_MAX: 240,
  DOC_TITLE_MIN: 2,
  DOC_TITLE_MAX: 160,
  DOC_VERSION_MAX: 40,
  DOC_POLICY_KEY_MAX: 80,
  DOC_ALLOWED_USERS_MAX: 50,
  MAX_FILE_BYTES: 5 * 1024 * 1024, // 5 MB
  MAX_CHUNKS_PER_FILE: 100,
  MAX_ACTIVE_CHUNKS_PER_ORG: 500,
  MAX_CHUNK_TEXT_LENGTH: 8000,
  EMBEDDING_DIMENSIONS: 768,
  PROCESSING_STALE_MS: 90_000,
  PARSE_TIMEOUT_MS: 15_000,
  EMBEDDING_TIMEOUT_MS: 35_000,
  QA_TIMEOUT_MS: 25_000,
  QUESTION_MIN: 3,
  QUESTION_MAX: 1000,
  RESOLUTION_MAX: 4000,
  SAVED_ANSWER_MAX: 6000,
} as const;

