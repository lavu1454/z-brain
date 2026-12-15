import type {
  ApiErrorResponse,
  ApiSuccessResponse,
  AskResponse,
  AuditLog,
  ConnectorSourceKind,
  Department,
  DocumentAudience,
  DocumentCategory,
  DocumentRecoveryStatus,
  DocumentStatus,
  EscalationQueuePayload,
  EscalationTicket,
  HealthResponse,
  InsightsPayload,
  Invitation,
  KnowledgeDocument,
  Member,
  MeResponse,
  Organization,
  QaInteractionLog,
  Role,
  SampleResourceInfo,
  SavedAnswerRecord,
  SavedAnswerView,
  SavedCitationSnapshot,
  SourceViewerPayload,
  SystemConnectorRecord,
} from '../../shared/types';
import { auth } from './firebase';

export interface ConnectorCatalogItem {
  id: string;
  name: string;
  sourceKind: ConnectorSourceKind;
  description: string;
  isSyntheticDemo: boolean;
  configured: boolean;
  allowlistedOrigin?: string;
  record: SystemConnectorRecord | null;
}

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly retryable: boolean;

  constructor(status: number, code: string, message: string, retryable = false) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }
}

async function getAuthHeader(forceRefreshToken = false): Promise<string> {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new ApiClientError(401, 'UNAUTHENTICATED', 'Please sign in to continue.', false);
  }
  return currentUser.getIdToken(forceRefreshToken);
}

interface ExecuteFetchOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  formData?: FormData;
  requireAuth?: boolean;
  forceRefreshToken?: boolean;
  timeoutMs?: number;
  accept?: string;
}

async function parseErrorResponse(response: Response): Promise<ApiClientError> {
  let parsed: ApiErrorResponse | null = null;
  try {
    const candidate = (await response.json()) as Partial<ApiErrorResponse>;
    if (candidate && candidate.error && typeof candidate.error.code === 'string') {
      parsed = candidate as ApiErrorResponse;
    }
  } catch {
    // Non-JSON response (e.g., gateway/proxy rejection or unexpected HTML)
  }

  if (parsed?.error) {
    const logicalStatus =
      typeof parsed.error.httpStatus === 'number'
        ? parsed.error.httpStatus
        : Number(response.headers.get('X-ZBrain-Status')) || response.status;
    return new ApiClientError(
      logicalStatus,
      parsed.error.code,
      parsed.error.message,
      Boolean(parsed.error.retryable)
    );
  }

  const reachedExpress = response.headers.get('X-ZBrain-Server') === '1';

  if (response.status === 403 && !reachedExpress) {
    return new ApiClientError(
      403,
      'WORKSPACE_GATEWAY_BLOCKED',
      'The workspace preview gateway rejected the request before it reached Z-Brain. Refresh the browser page to renew the workspace session cookie, then sign in again.',
      true
    );
  }

  if (response.status === 502 || response.status === 503 || response.status === 504) {
    return new ApiClientError(
      response.status,
      'SERVICE_UNAVAILABLE',
      'The Z-Brain server is restarting or temporarily unavailable. Please wait a moment and try again.',
      true
    );
  }

  return new ApiClientError(
    response.status,
    'WORKSPACE_CONFIG_ERROR',
    'Z-Brain received an unexpected response from the server. Please try again shortly.',
    response.status >= 500
  );
}

/**
 * Single unified authenticated fetch helper used by ALL frontend JSON requests,
 * multipart file uploads, connector runs, and binary sample downloads.
 *
 * - Always sends `X-Firebase-Auth` (never `Authorization: Bearer`) to avoid Cloud Run/IAP collisions.
 * - Always sends `X-ZBrain-Client: web` so Express preserves structured 403/503 error payloads
 *   past AI Studio's nginx `error_page` interception.
 * - Automatically performs a single forced Firebase ID token refresh (`getIdToken(true)`)
 *   and retries once if the backend reports `401` (expired or rotated token).
 */
async function executeAuthenticatedFetch(
  path: string,
  options: ExecuteFetchOptions = {},
  hasRetriedAuth = false
): Promise<Response> {
  const {
    method = 'GET',
    body,
    formData,
    requireAuth = true,
    forceRefreshToken = false,
    timeoutMs = 20000,
    accept = 'application/json',
  } = options;

  const headers: Record<string, string> = {
    Accept: accept,
    'X-ZBrain-Client': 'web',
  };

  if (body !== undefined && !formData) {
    headers['Content-Type'] = 'application/json';
  }

  if (requireAuth) {
    const token = await getAuthHeader(forceRefreshToken);
    // Use X-Firebase-Auth instead of Authorization so the Cloud Run / AI Studio
    // preview proxy does not intercept Firebase ID tokens as Cloud IAM Bearer tokens.
    headers['X-Firebase-Auth'] = token;
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);

  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers,
      credentials: 'same-origin',
      body: formData ?? (body !== undefined ? JSON.stringify(body) : undefined),
      signal: controller.signal,
    });
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') {
      throw new ApiClientError(
        503,
        'REQUEST_TIMEOUT',
        'The request took too long to respond. Please try again.',
        true
      );
    }
    throw new ApiClientError(
      503,
      'NETWORK_ERROR',
      'Unable to reach the Z-Brain server. Check your connection and try again.',
      true
    );
  } finally {
    window.clearTimeout(timer);
  }

  // If the cached Firebase ID token was rejected with 401, force-refresh once and retry cleanly.
  if (response.status === 401 && requireAuth && !hasRetriedAuth && !forceRefreshToken && auth.currentUser) {
    return executeAuthenticatedFetch(
      path,
      { ...options, forceRefreshToken: true },
      true
    );
  }

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  return response;
}

async function apiRequest<T>(
  path: string,
  options: Omit<ExecuteFetchOptions, 'accept'> = {}
): Promise<T> {
  const response = await executeAuthenticatedFetch(path, {
    ...options,
    accept: 'application/json',
  });

  let parsed: ApiSuccessResponse<T> | null = null;
  try {
    parsed = (await response.json()) as ApiSuccessResponse<T>;
  } catch {
    throw new ApiClientError(
      500,
      'INVALID_RESPONSE',
      'Unexpected non-JSON response from Z-Brain server.',
      true
    );
  }

  if (!parsed || !('data' in parsed)) {
    throw new ApiClientError(500, 'INVALID_RESPONSE', 'Unexpected server response format.', false);
  }

  return parsed.data;
}

async function downloadAuthenticatedFile(path: string, fileName: string): Promise<void> {
  const response = await executeAuthenticatedFetch(path, {
    method: 'GET',
    requireAuth: true,
    timeoutMs: 30000,
    accept: '*/*',
  });

  const blob = await response.blob();
  const objectUrl = window.URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.URL.revokeObjectURL(objectUrl);
}

export const api = {
  getHealth: () => apiRequest<HealthResponse>('/api/health', { requireAuth: false }),

  getMe: (forceRefreshToken = false) =>
    apiRequest<MeResponse>('/api/me', { forceRefreshToken }),

  getDepartments: () => apiRequest<{ departments: Department[] }>('/api/departments'),

  createDepartment: (payload: { name: string; description: string }) =>
    apiRequest<{ department: Department }>('/api/departments', {
      method: 'POST',
      body: payload,
    }),

  updateDepartment: (
    id: string,
    payload: { name?: string; description?: string; active?: boolean }
  ) =>
    apiRequest<{ department: Department }>(`/api/departments/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: payload,
    }),

  updateOrganization: (name: string) =>
    apiRequest<{ organization: Organization }>('/api/admin/organization', {
      method: 'PATCH',
      body: { name },
    }),

  getUsers: () => apiRequest<{ members: Member[] }>('/api/admin/users'),

  updateUser: (
    uid: string,
    payload: {
      role?: Role;
      departmentId?: string;
      ownerDepartmentIds?: string[];
      active?: boolean;
      displayName?: string;
    }
  ) =>
    apiRequest<{ member: Member }>(`/api/admin/users/${encodeURIComponent(uid)}`, {
      method: 'PATCH',
      body: payload,
    }),

  getInvitations: () => apiRequest<{ invitations: Invitation[] }>('/api/admin/invitations'),

  inviteUser: (payload: {
    email: string;
    role: Role;
    departmentId: string;
    ownerDepartmentIds?: string[];
  }) =>
    apiRequest<{ invitation: Invitation }>('/api/admin/invite', {
      method: 'POST',
      body: payload,
    }),

  revokeInvitation: (id: string) =>
    apiRequest<{ invitation: Invitation }>(
      `/api/admin/invitations/${encodeURIComponent(id)}/revoke`,
      { method: 'POST' }
    ),

  getAuditLogs: () => apiRequest<{ auditLogs: AuditLog[] }>('/api/admin/audit-logs'),

  // Phase 2: Knowledge Hub, Documents, Source Viewer, Connectors & Demo Samples
  getDocuments: (params?: { status?: DocumentStatus; departmentId?: string; search?: string }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set('status', params.status);
    if (params?.departmentId) qs.set('departmentId', params.departmentId);
    if (params?.search) qs.set('search', params.search);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiRequest<{ documents: KnowledgeDocument[] }>(`/api/documents${suffix}`);
  },

  uploadDocument: (formData: FormData) =>
    apiRequest<{ document: KnowledgeDocument }>('/api/documents/upload', {
      method: 'POST',
      formData,
      timeoutMs: 90000,
    }),

  updateDocument: (
    id: string,
    payload: {
      title?: string;
      category?: DocumentCategory;
      responsibleOwnerId?: string;
      audience?: DocumentAudience;
      allowedUserIds?: string[];
      policyKey?: string;
      version?: string;
      effectiveFrom?: string;
      effectiveTo?: string;
      supersedesId?: string;
    }
  ) =>
    apiRequest<{ document: KnowledgeDocument }>(`/api/documents/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: payload,
    }),

  approveDocument: (id: string) =>
    apiRequest<{ document: KnowledgeDocument }>(
      `/api/documents/${encodeURIComponent(id)}/approve`,
      { method: 'POST' }
    ),

  rejectDocument: (id: string, reason: string) =>
    apiRequest<{ document: KnowledgeDocument }>(
      `/api/documents/${encodeURIComponent(id)}/reject`,
      { method: 'POST', body: { reason } }
    ),

  retryDocument: (id: string) =>
    apiRequest<{ document: KnowledgeDocument }>(
      `/api/documents/${encodeURIComponent(id)}/retry`,
      { method: 'POST', timeoutMs: 90000 }
    ),

  archiveDocument: (id: string) =>
    apiRequest<{ document: KnowledgeDocument }>(
      `/api/documents/${encodeURIComponent(id)}/archive`,
      { method: 'POST' }
    ),

  getDocumentRecovery: (id: string) =>
    apiRequest<{ recovery: DocumentRecoveryStatus }>(
      `/api/documents/${encodeURIComponent(id)}/recovery`
    ),

  resumeDocument: (id: string, file?: File) => {
    if (file) {
      const formData = new FormData();
      formData.append('file', file);
      return apiRequest<{ document: KnowledgeDocument }>(
        `/api/documents/${encodeURIComponent(id)}/resume`,
        { method: 'POST', formData, timeoutMs: 90000 }
      );
    }
    return apiRequest<{ document: KnowledgeDocument }>(
      `/api/documents/${encodeURIComponent(id)}/resume`,
      { method: 'POST', timeoutMs: 90000 }
    );
  },

  cancelUpload: (id: string) =>
    apiRequest<{ document: KnowledgeDocument }>(
      `/api/documents/${encodeURIComponent(id)}/cancel`,
      { method: 'POST' }
    ),

  getDocumentHistory: (id: string) =>
    apiRequest<{ currentDocumentId: string; versions: KnowledgeDocument[] }>(
      `/api/documents/${encodeURIComponent(id)}/history`
    ),

  getSourceView: (id: string) =>
    apiRequest<SourceViewerPayload>(`/api/sources/${encodeURIComponent(id)}`),

  getConnectors: () => apiRequest<{ connectors: ConnectorCatalogItem[] }>('/api/connectors'),

  runConnectorImport: (payload: {
    sourceKind: ConnectorSourceKind;
    departmentId: string;
    audience: 'ORG' | 'DEPARTMENT';
    title?: string;
    version?: string;
    policyKey?: string;
    endpointUrl?: string;
  }) =>
    apiRequest<{ connector: SystemConnectorRecord; document: KnowledgeDocument }>(
      '/api/connectors/import',
      { method: 'POST', body: payload, timeoutMs: 90000 }
    ),

  getSamples: () => apiRequest<{ samples: SampleResourceInfo[] }>('/api/samples'),

  downloadSample: (id: string, fileName: string) =>
    downloadAuthenticatedFile(`/api/samples/${encodeURIComponent(id)}/download`, fileName),

  // Phase 3: Ask Z-Brain (Grounded Q&A & History)
  askQuestion: (payload: { question: string; departmentId?: string }) =>
    apiRequest<AskResponse>('/api/ask', {
      method: 'POST',
      body: payload,
      timeoutMs: 45000,
    }),

  getQaHistory: () => apiRequest<{ history: QaInteractionLog[] }>('/api/qa/history'),

  // Phase 4: Escalations & Approved Q&A Publishing
  getMyEscalations: () => apiRequest<{ escalations: EscalationTicket[] }>('/api/escalations/mine'),

  getEscalationQueue: () => apiRequest<EscalationQueuePayload>('/api/escalations/queue'),

  createEscalation: (payload: {
    targetDepartmentId: string;
    question: string;
    contextNotes?: string;
    qaLogId?: string;
  }) =>
    apiRequest<{ escalation: EscalationTicket }>('/api/escalations', {
      method: 'POST',
      body: payload,
    }),

  routeEscalation: (
    id: string,
    payload: { targetDepartmentId: string; assignedOwnerUid?: string }
  ) =>
    apiRequest<{ escalation: EscalationTicket }>(
      `/api/escalations/${encodeURIComponent(id)}/route`,
      { method: 'POST', body: payload }
    ),

  claimEscalation: (id: string) =>
    apiRequest<{ escalation: EscalationTicket }>(
      `/api/escalations/${encodeURIComponent(id)}/claim`,
      { method: 'POST' }
    ),

  clarifyEscalation: (id: string, clarificationPrompt: string) =>
    apiRequest<{ escalation: EscalationTicket }>(
      `/api/escalations/${encodeURIComponent(id)}/clarify`,
      { method: 'POST', body: { clarificationPrompt } }
    ),

  replyEscalation: (id: string, reply: string) =>
    apiRequest<{ escalation: EscalationTicket }>(
      `/api/escalations/${encodeURIComponent(id)}/reply`,
      { method: 'POST', body: { reply } }
    ),

  resolveEscalation: (
    id: string,
    payload: {
      resolutionAnswer: string;
      publishAsApprovedQa?: boolean;
      qaTitle?: string;
      qaQuestion?: string;
      qaAudience?: 'ORG' | 'DEPARTMENT' | 'RESTRICTED';
      qaAllowedUserIds?: string[];
      policyKey?: string;
      citedDocumentIds?: string[];
    }
  ) =>
    apiRequest<{ escalation: EscalationTicket; publishedDocument: KnowledgeDocument | null }>(
      `/api/escalations/${encodeURIComponent(id)}/resolve`,
      { method: 'POST', body: payload, timeoutMs: 90000 }
    ),

  rejectEscalation: (id: string, rejectionReason: string) =>
    apiRequest<{ escalation: EscalationTicket }>(
      `/api/escalations/${encodeURIComponent(id)}/reject`,
      { method: 'POST', body: { rejectionReason } }
    ),

  // Phase 5: Saved Answers (Freshness Checks) & Scoped Insights
  getSavedAnswers: () => apiRequest<{ savedAnswers: SavedAnswerView[] }>('/api/saved-answers'),

  saveAnswer: (payload: {
    title?: string;
    question: string;
    answerText: string;
    citations: SavedCitationSnapshot[];
    qaLogId?: string;
  }) =>
    apiRequest<{ savedAnswer: SavedAnswerRecord }>('/api/saved-answers', {
      method: 'POST',
      body: payload,
    }),

  deleteSavedAnswer: (id: string) =>
    apiRequest<{ deletedId: string }>(`/api/saved-answers/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  getInsights: () => apiRequest<InsightsPayload>('/api/insights'),
};

