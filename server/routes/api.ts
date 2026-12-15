import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import {
  BLUEPRINT_LIMITS,
  type DocumentStatus,
  type HealthResponse,
} from '../../shared/types.ts';
import { getServerConfig } from '../config.ts';
import {
  handleRouteError,
  requireActiveMembership,
  requireRole,
  requireVerifiedAuth,
  sendApiError,
} from '../middleware/auth.ts';
import { listSystemConnectors, runConnectorImport } from '../services/connectorService.ts';
import {
  approveAndPublishDocument,
  archiveDocument,
  cancelIncompleteUpload,
  getDocumentRecoveryStatus,
  getDocumentSourceView,
  getDocumentVersionHistory,
  listPermittedDocuments,
  rejectPendingDocument,
  resumeDocumentProcessing,
  retryFailedDocument,
  updateDocumentMetadata,
  uploadAndProcessFile,
  type DocumentServiceDeps,
} from '../services/documentService.ts';
import {
  createDepartment,
  createOrgInvitation,
  listAuditLogs,
  listDepartments,
  listOrgInvitations,
  listOrgMembers,
  resolveOrBootstrapMe,
  revokeOrgInvitation,
  updateDepartment,
  updateOrgMember,
  updateOrganizationName,
} from '../services/identityService.ts';
import {
  generateSyntheticSampleFile,
  SYNTHETIC_SAMPLE_CATALOG,
} from '../services/sampleGenerator.ts';
import {
  answerQuestion,
  listMyQaHistory,
  type QaServiceDeps,
} from '../services/qaService.ts';
import {
  claimEscalation,
  createEscalation,
  listEscalationQueue,
  listMyEscalations,
  rejectEscalation,
  replyToEscalationClarification,
  requestEscalationClarification,
  resolveEscalation,
  routeEscalation,
  type EscalationServiceDeps,
} from '../services/escalationService.ts';
import {
  deleteSavedAnswer,
  getScopedInsights,
  listSavedAnswersWithFreshness,
  saveAnswerForMember,
  type SavedInsightsDeps,
} from '../services/savedInsightsService.ts';

const idSchema = z
  .string()
  .min(1)
  .max(BLUEPRINT_LIMITS.ID_MAX_LENGTH)
  .regex(BLUEPRINT_LIMITS.ID_PATTERN, 'Invalid identifier format.');

const roleSchema = z.enum(['ADMIN', 'OWNER', 'EMPLOYEE']);

const docCategorySchema = z.enum([
  'POLICY',
  'GUIDE',
  'TRAINING',
  'ANNOUNCEMENT',
  'FINANCIAL',
  'SYSTEM_RECORD',
  'APPROVED_QA',
]);

const docAudienceSchema = z.enum(['ORG', 'DEPARTMENT', 'RESTRICTED']);

const docStatusSchema = z.enum([
  'UPLOADED',
  'PROCESSING',
  'PENDING_APPROVAL',
  'PUBLISHED',
  'FAILED',
  'REJECTED',
  'SUPERSEDED',
  'ARCHIVED',
]);

const isoDateSchema = z
  .string()
  .trim()
  .regex(BLUEPRINT_LIMITS.DATE_PATTERN, 'Date must be in YYYY-MM-DD format.');

const optionalIsoDateSchema = z
  .string()
  .trim()
  .refine((val) => val === '' || BLUEPRINT_LIMITS.DATE_PATTERN.test(val), {
    message: 'Date must be empty or in YYYY-MM-DD format.',
  });

const policyKeySchema = z
  .string()
  .trim()
  .max(BLUEPRINT_LIMITS.DOC_POLICY_KEY_MAX, 'Policy identifier is too long.')
  .regex(
    BLUEPRINT_LIMITS.POLICY_KEY_PATTERN,
    'Policy identifier may only contain letters, numbers, hyphens, and underscores.'
  );

const createDepartmentSchema = z.object({
  name: z
    .string()
    .trim()
    .min(BLUEPRINT_LIMITS.DEPT_NAME_MIN, 'Department name must be at least 2 characters.')
    .max(BLUEPRINT_LIMITS.DEPT_NAME_MAX, 'Department name is too long.'),
  description: z
    .string()
    .trim()
    .max(BLUEPRINT_LIMITS.DEPT_DESC_MAX, 'Description is too long.')
    .optional()
    .default(''),
});

const updateDepartmentSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(BLUEPRINT_LIMITS.DEPT_NAME_MIN)
      .max(BLUEPRINT_LIMITS.DEPT_NAME_MAX)
      .optional(),
    description: z.string().trim().max(BLUEPRINT_LIMITS.DEPT_DESC_MAX).optional(),
    active: z.boolean().optional(),
  })
  .strict();

const updateOrgSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(BLUEPRINT_LIMITS.ORG_NAME_MIN, 'Organisation name must be at least 2 characters.')
      .max(BLUEPRINT_LIMITS.ORG_NAME_MAX, 'Organisation name is too long.'),
  })
  .strict();

const inviteUserSchema = z
  .object({
    email: z.string().trim().email('Enter a valid email address.').max(BLUEPRINT_LIMITS.EMAIL_MAX),
    role: roleSchema,
    departmentId: idSchema,
    ownerDepartmentIds: z
      .array(idSchema)
      .max(BLUEPRINT_LIMITS.OWNER_DEPARTMENTS_MAX)
      .optional()
      .default([]),
  })
  .strict();

const updateMemberSchema = z
  .object({
    role: roleSchema.optional(),
    departmentId: idSchema.optional(),
    ownerDepartmentIds: z.array(idSchema).max(BLUEPRINT_LIMITS.OWNER_DEPARTMENTS_MAX).optional(),
    active: z.boolean().optional(),
    displayName: z
      .string()
      .trim()
      .min(BLUEPRINT_LIMITS.DISPLAY_NAME_MIN)
      .max(BLUEPRINT_LIMITS.DISPLAY_NAME_MAX)
      .optional(),
  })
  .strict();

const uploadDocumentFieldsSchema = z.object({
  title: z
    .string()
    .trim()
    .max(BLUEPRINT_LIMITS.DOC_TITLE_MAX, 'Document title is too long.')
    .optional(),
  category: docCategorySchema.default('POLICY'),
  ownerDepartmentId: idSchema,
  responsibleOwnerId: z.string().trim().max(BLUEPRINT_LIMITS.ID_MAX_LENGTH).optional().default(''),
  audience: docAudienceSchema.default('ORG'),
  allowedUserIds: z
    .union([z.array(idSchema), z.string()])
    .optional()
    .transform((val) => {
      if (!val) return [] as string[];
      if (Array.isArray(val)) return val;
      const trimmed = val.trim();
      if (!trimmed) return [] as string[];
      if (trimmed.startsWith('[')) {
        try {
          const parsed = JSON.parse(trimmed);
          if (Array.isArray(parsed)) {
            return parsed.map((v) => String(v).trim()).filter(Boolean);
          }
        } catch {
          // fallback to comma split
        }
      }
      return trimmed
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    })
    .refine(
      (arr) =>
        arr.length <= BLUEPRINT_LIMITS.DOC_ALLOWED_USERS_MAX &&
        arr.every((id) => BLUEPRINT_LIMITS.ID_PATTERN.test(id)),
      { message: 'Invalid allowedUserIds list.' }
    ),
  policyKey: policyKeySchema.optional().default(''),
  version: z
    .string()
    .trim()
    .min(1)
    .max(BLUEPRINT_LIMITS.DOC_VERSION_MAX)
    .optional()
    .default('1.0'),
  effectiveFrom: isoDateSchema.optional(),
  effectiveTo: optionalIsoDateSchema.optional().default(''),
  supersedesId: z
    .string()
    .trim()
    .refine((val) => val === '' || BLUEPRINT_LIMITS.ID_PATTERN.test(val), {
      message: 'Invalid previous version document identifier.',
    })
    .optional()
    .default(''),
});

const updateDocumentSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(BLUEPRINT_LIMITS.DOC_TITLE_MIN)
      .max(BLUEPRINT_LIMITS.DOC_TITLE_MAX)
      .optional(),
    category: docCategorySchema.optional(),
    responsibleOwnerId: z.string().trim().max(BLUEPRINT_LIMITS.ID_MAX_LENGTH).optional(),
    audience: docAudienceSchema.optional(),
    allowedUserIds: z.array(idSchema).max(BLUEPRINT_LIMITS.DOC_ALLOWED_USERS_MAX).optional(),
    policyKey: policyKeySchema.optional(),
    version: z.string().trim().min(1).max(BLUEPRINT_LIMITS.DOC_VERSION_MAX).optional(),
    effectiveFrom: isoDateSchema.optional(),
    effectiveTo: optionalIsoDateSchema.optional(),
    supersedesId: z
      .string()
      .trim()
      .refine((val) => val === '' || BLUEPRINT_LIMITS.ID_PATTERN.test(val), {
        message: 'Invalid previous version document identifier.',
      })
      .optional(),
  })
  .strict();

const rejectDocumentSchema = z
  .object({
    reason: z
      .string()
      .trim()
      .min(3, 'Please provide a brief rejection reason (at least 3 characters).')
      .max(400, 'Rejection reason must be under 400 characters.'),
  })
  .strict();

const connectorImportSchema = z
  .object({
    sourceKind: z.enum(['SYNTHETIC_FIXTURE', 'ALLOWLISTED_HTTPS']),
    departmentId: idSchema,
    audience: z.enum(['ORG', 'DEPARTMENT']).default('ORG'),
    title: z
      .string()
      .trim()
      .min(BLUEPRINT_LIMITS.DOC_TITLE_MIN)
      .max(BLUEPRINT_LIMITS.DOC_TITLE_MAX)
      .optional(),
    version: z.string().trim().min(1).max(BLUEPRINT_LIMITS.DOC_VERSION_MAX).optional(),
    policyKey: policyKeySchema.optional(),
    endpointUrl: z.string().trim().max(500).optional(),
  })
  .strict();

const askQuestionSchema = z
  .object({
    question: z
      .string()
      .trim()
      .min(BLUEPRINT_LIMITS.QUESTION_MIN, 'Please enter at least 3 characters.')
      .max(BLUEPRINT_LIMITS.QUESTION_MAX, 'Question must be under 1000 characters.'),
    departmentId: idSchema.optional(),
  })
  .strict();

const createEscalationSchema = z
  .object({
    targetDepartmentId: idSchema,
    question: z
      .string()
      .trim()
      .min(BLUEPRINT_LIMITS.QUESTION_MIN, 'Question must be at least 3 characters.')
      .max(BLUEPRINT_LIMITS.QUESTION_MAX),
    contextNotes: z.string().trim().max(1000).optional().default(''),
    qaLogId: z.string().trim().max(BLUEPRINT_LIMITS.ID_MAX_LENGTH).optional().default(''),
  })
  .strict();

const routeEscalationSchema = z
  .object({
    targetDepartmentId: idSchema,
    assignedOwnerUid: z
      .string()
      .trim()
      .refine((v) => v === '' || BLUEPRINT_LIMITS.ID_PATTERN.test(v), 'Invalid owner identifier.')
      .optional()
      .default(''),
  })
  .strict();

const clarifyEscalationSchema = z
  .object({
    clarificationPrompt: z
      .string()
      .trim()
      .min(3, 'Please provide a clear clarification question (at least 3 characters).')
      .max(800, 'Clarification request must be under 800 characters.'),
  })
  .strict();

const replyEscalationSchema = z
  .object({
    reply: z
      .string()
      .trim()
      .min(2, 'Please provide your clarification details (at least 2 characters).')
      .max(1200, 'Clarification reply must be under 1200 characters.'),
  })
  .strict();

const resolveEscalationSchema = z
  .object({
    resolutionAnswer: z
      .string()
      .trim()
      .min(3, 'Please provide a clear resolution answer (at least 3 characters).')
      .max(BLUEPRINT_LIMITS.RESOLUTION_MAX),
    publishAsApprovedQa: z.boolean().optional().default(false),
    qaTitle: z
      .string()
      .trim()
      .min(BLUEPRINT_LIMITS.DOC_TITLE_MIN)
      .max(BLUEPRINT_LIMITS.DOC_TITLE_MAX)
      .optional(),
    qaQuestion: z
      .string()
      .trim()
      .min(BLUEPRINT_LIMITS.QUESTION_MIN)
      .max(BLUEPRINT_LIMITS.QUESTION_MAX)
      .optional(),
    qaAudience: z.enum(['ORG', 'DEPARTMENT', 'RESTRICTED']).optional().default('ORG'),
    qaAllowedUserIds: z.array(idSchema).max(BLUEPRINT_LIMITS.DOC_ALLOWED_USERS_MAX).optional().default([]),
    policyKey: policyKeySchema.optional(),
    citedDocumentIds: z.array(idSchema).max(10).optional().default([]),
  })
  .strict();

const rejectEscalationSchema = z
  .object({
    rejectionReason: z
      .string()
      .trim()
      .min(3, 'Please provide a brief rejection reason (at least 3 characters).')
      .max(400),
  })
  .strict();

const savedCitationSchema = z
  .object({
    documentId: idSchema,
    documentTitle: z.string().trim().min(1).max(160),
    documentVersion: z.string().trim().max(40).optional().default('1.0'),
    departmentId: idSchema,
    departmentName: z.string().trim().max(100).optional().default(''),
    sourceType: z.enum(['PDF', 'DOCX', 'XLSX', 'EML', 'TXT', 'JSON_CONNECTOR', 'APPROVED_QA']),
    chunkId: z.string().trim().max(128).optional().default(''),
    locatorLabel: z.string().trim().max(160).optional().default(''),
    excerpt: z.string().trim().max(420).optional().default(''),
    contentHash: z.string().trim().max(64).optional().default(''),
  })
  .strict();

const saveAnswerSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(BLUEPRINT_LIMITS.DOC_TITLE_MIN)
      .max(BLUEPRINT_LIMITS.DOC_TITLE_MAX)
      .optional(),
    question: z
      .string()
      .trim()
      .min(BLUEPRINT_LIMITS.QUESTION_MIN)
      .max(BLUEPRINT_LIMITS.QUESTION_MAX),
    answerText: z
      .string()
      .trim()
      .min(1)
      .max(BLUEPRINT_LIMITS.SAVED_ANSWER_MAX),
    citations: z.array(savedCitationSchema).max(10).optional().default([]),
    qaLogId: z.string().trim().max(BLUEPRINT_LIMITS.ID_MAX_LENGTH).optional().default(''),
  })
  .strict();

const uploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: BLUEPRINT_LIMITS.MAX_FILE_BYTES,
    files: 1,
  },
});

function handleSingleFileUpload(req: Request, res: Response, next: NextFunction): void {
  uploadMiddleware.single('file')(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        sendApiError(res, 400, 'FILE_TOO_LARGE', 'File exceeds the maximum allowed size of 5 MB.', false);
        return;
      }
      sendApiError(res, 400, 'UPLOAD_ERROR', err.message, false);
      return;
    }
    sendApiError(res, 400, 'UPLOAD_ERROR', 'Unable to process uploaded file.', false);
  });
}

function handleOptionalFileUpload(req: Request, res: Response, next: NextFunction): void {
  if (req.is('multipart/form-data')) {
    handleSingleFileUpload(req, res, next);
    return;
  }
  next();
}

function parseBody<T>(schema: z.ZodType<T>, req: Request, res: Response): T | null {
  const result = schema.safeParse(req.body);
  if (!result.success) {
    const firstIssue = result.error.issues[0];
    sendApiError(
      res,
      400,
      'VALIDATION_ERROR',
      firstIssue?.message || 'Request payload validation failed.',
      false
    );
    return null;
  }
  return result.data;
}

export interface ApiRouterDeps {
  docDeps?: DocumentServiceDeps;
  qaDeps?: QaServiceDeps;
  escalationDeps?: EscalationServiceDeps;
  savedInsightsDeps?: SavedInsightsDeps;
}

export function createApiRouter(
  docDeps?: DocumentServiceDeps,
  extraDeps?: Omit<ApiRouterDeps, 'docDeps'>
): Router {
  const router = Router();
  const qaDeps = extraDeps?.qaDeps;
  const escalationDeps = extraDeps?.escalationDeps;
  const savedInsightsDeps = extraDeps?.savedInsightsDeps;

  router.use((_req, res, next) => {
    res.setHeader('X-ZBrain-Server', '1');
    next();
  });

  // Public minimal health endpoint (no secrets, no internal emails or paths)
  router.get('/health', (_req, res) => {
    const config = getServerConfig();
    const firebaseConfigured = Boolean(
      config.firebase?.projectId && config.firebase?.firestoreDatabaseId
    );
    const data: HealthResponse = {
      status: firebaseConfigured ? 'ok' : 'degraded',
      service: 'z-brain',
      phase: 5,
      firebaseConfigured,
      geminiConfigured: config.geminiApiKeyConfigured,
      timestamp: new Date().toISOString(),
    };
    res.json({ data });
  });

  // Identity resolution, invitation claim, or explicit bootstrap admin setup
  router.get('/me', requireVerifiedAuth, async (req, res) => {
    try {
      const data = await resolveOrBootstrapMe(req.auth!);
      res.json({ data });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // Departments: readable by any active org member, managed by ADMIN
  router.get('/departments', requireVerifiedAuth, requireActiveMembership, async (req, res) => {
    try {
      const departments = await listDepartments(req.auth!.idToken, req.member!.orgId);
      res.json({ data: { departments } });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.post(
    '/departments',
    requireVerifiedAuth,
    requireActiveMembership,
    requireRole('ADMIN'),
    async (req, res) => {
      const input = parseBody(createDepartmentSchema, req, res);
      if (!input) return;
      try {
        const department = await createDepartment(req.auth!, req.member!.orgId, input);
        res.status(201).json({ data: { department } });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  router.patch(
    '/departments/:id',
    requireVerifiedAuth,
    requireActiveMembership,
    requireRole('ADMIN'),
    async (req, res) => {
      const idResult = idSchema.safeParse(req.params.id);
      if (!idResult.success) {
        sendApiError(res, 400, 'INVALID_ID', 'Invalid department identifier.', false);
        return;
      }
      const input = parseBody(updateDepartmentSchema, req, res);
      if (!input) return;
      try {
        const department = await updateDepartment(
          req.auth!,
          req.member!.orgId,
          idResult.data,
          input
        );
        res.json({ data: { department } });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  // Organisation settings (ADMIN only)
  router.patch(
    '/admin/organization',
    requireVerifiedAuth,
    requireActiveMembership,
    requireRole('ADMIN'),
    async (req, res) => {
      const input = parseBody(updateOrgSchema, req, res);
      if (!input) return;
      try {
        const organization = await updateOrganizationName(
          req.auth!,
          req.member!.orgId,
          input.name
        );
        res.json({ data: { organization } });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  // Members management (ADMIN only)
  router.get(
    '/admin/users',
    requireVerifiedAuth,
    requireActiveMembership,
    requireRole('ADMIN'),
    async (req, res) => {
      try {
        const members = await listOrgMembers(req.auth!.idToken, req.member!.orgId);
        res.json({ data: { members } });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  router.patch(
    '/admin/users/:id',
    requireVerifiedAuth,
    requireActiveMembership,
    requireRole('ADMIN'),
    async (req, res) => {
      const idResult = idSchema.safeParse(req.params.id);
      if (!idResult.success) {
        sendApiError(res, 400, 'INVALID_ID', 'Invalid user identifier.', false);
        return;
      }
      const input = parseBody(updateMemberSchema, req, res);
      if (!input) return;
      try {
        const member = await updateOrgMember(req.auth!, req.member!.orgId, idResult.data, input);
        res.json({ data: { member } });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  // Invitations management (ADMIN only)
  router.get(
    '/admin/invitations',
    requireVerifiedAuth,
    requireActiveMembership,
    requireRole('ADMIN'),
    async (req, res) => {
      try {
        const invitations = await listOrgInvitations(req.auth!.idToken, req.member!.orgId);
        res.json({ data: { invitations } });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  router.post(
    '/admin/invite',
    requireVerifiedAuth,
    requireActiveMembership,
    requireRole('ADMIN'),
    async (req, res) => {
      const input = parseBody(inviteUserSchema, req, res);
      if (!input) return;
      try {
        const invitation = await createOrgInvitation(req.auth!, req.organization!, input);
        res.status(201).json({ data: { invitation } });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  router.post(
    '/admin/invitations/:id/revoke',
    requireVerifiedAuth,
    requireActiveMembership,
    requireRole('ADMIN'),
    async (req, res) => {
      const idResult = idSchema.safeParse(req.params.id);
      if (!idResult.success) {
        sendApiError(res, 400, 'INVALID_ID', 'Invalid invitation identifier.', false);
        return;
      }
      try {
        const invitation = await revokeOrgInvitation(req.auth!, req.member!.orgId, idResult.data);
        res.json({ data: { invitation } });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  // Audit logs (ADMIN only)
  router.get(
    '/admin/audit-logs',
    requireVerifiedAuth,
    requireActiveMembership,
    requireRole('ADMIN'),
    async (req, res) => {
      try {
        const auditLogs = await listAuditLogs(req.auth!.idToken, req.member!.orgId);
        res.json({ data: { auditLogs } });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  // =========================================================================
  // Phase 2: Knowledge Hub, Document Ingestion, Source Viewer & Connectors
  // =========================================================================

  router.get('/documents', requireVerifiedAuth, requireActiveMembership, async (req, res) => {
    try {
      let statusFilter: DocumentStatus | undefined;
      if (typeof req.query.status === 'string' && req.query.status.trim()) {
        const parsed = docStatusSchema.safeParse(req.query.status.trim());
        if (!parsed.success) {
          sendApiError(res, 400, 'INVALID_STATUS', 'Invalid document status filter.', false);
          return;
        }
        statusFilter = parsed.data;
      }

      let departmentFilter: string | undefined;
      if (typeof req.query.departmentId === 'string' && req.query.departmentId.trim()) {
        const parsed = idSchema.safeParse(req.query.departmentId.trim());
        if (!parsed.success) {
          sendApiError(res, 400, 'INVALID_ID', 'Invalid department filter.', false);
          return;
        }
        departmentFilter = parsed.data;
      }

      const search = typeof req.query.search === 'string' ? req.query.search.slice(0, 120) : undefined;

      const documents = await listPermittedDocuments(
        req.auth!,
        req.member!,
        { status: statusFilter, departmentId: departmentFilter, search },
        docDeps
      );
      res.json({ data: { documents } });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.post(
    '/documents/upload',
    requireVerifiedAuth,
    requireActiveMembership,
    requireRole('OWNER'),
    handleSingleFileUpload,
    async (req, res) => {
      if (!req.file) {
        sendApiError(res, 400, 'FILE_REQUIRED', 'Please attach a PDF, DOCX, XLSX, EML, or TXT file.', false);
        return;
      }
      const input = parseBody(uploadDocumentFieldsSchema, req, res);
      if (!input) return;

      try {
        const document = await uploadAndProcessFile(
          req.auth!,
          req.member!,
          {
            buffer: req.file.buffer,
            originalname: req.file.originalname,
            mimetype: req.file.mimetype,
          },
          input,
          docDeps
        );
        res.status(201).json({ data: { document } });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  router.patch(
    '/documents/:id',
    requireVerifiedAuth,
    requireActiveMembership,
    requireRole('OWNER', 'ADMIN'),
    async (req, res) => {
      const idResult = idSchema.safeParse(req.params.id);
      if (!idResult.success) {
        sendApiError(res, 400, 'INVALID_ID', 'Invalid document identifier.', false);
        return;
      }
      const input = parseBody(updateDocumentSchema, req, res);
      if (!input) return;
      try {
        const document = await updateDocumentMetadata(
          req.auth!,
          req.member!,
          idResult.data,
          input,
          docDeps
        );
        res.json({ data: { document } });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  router.post(
    '/documents/:id/approve',
    requireVerifiedAuth,
    requireActiveMembership,
    requireRole('OWNER'),
    async (req, res) => {
      const idResult = idSchema.safeParse(req.params.id);
      if (!idResult.success) {
        sendApiError(res, 400, 'INVALID_ID', 'Invalid document identifier.', false);
        return;
      }
      try {
        const document = await approveAndPublishDocument(
          req.auth!,
          req.member!,
          idResult.data,
          docDeps
        );
        res.json({ data: { document } });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  router.post(
    '/documents/:id/reject',
    requireVerifiedAuth,
    requireActiveMembership,
    requireRole('OWNER'),
    async (req, res) => {
      const idResult = idSchema.safeParse(req.params.id);
      if (!idResult.success) {
        sendApiError(res, 400, 'INVALID_ID', 'Invalid document identifier.', false);
        return;
      }
      const input = parseBody(rejectDocumentSchema, req, res);
      if (!input) return;
      try {
        const document = await rejectPendingDocument(
          req.auth!,
          req.member!,
          idResult.data,
          input.reason,
          docDeps
        );
        res.json({ data: { document } });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  router.post(
    '/documents/:id/retry',
    requireVerifiedAuth,
    requireActiveMembership,
    requireRole('OWNER', 'ADMIN'),
    async (req, res) => {
      const idResult = idSchema.safeParse(req.params.id);
      if (!idResult.success) {
        sendApiError(res, 400, 'INVALID_ID', 'Invalid document identifier.', false);
        return;
      }
      try {
        const document = await retryFailedDocument(req.auth!, req.member!, idResult.data, docDeps);
        res.json({ data: { document } });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  router.post(
    '/documents/:id/archive',
    requireVerifiedAuth,
    requireActiveMembership,
    requireRole('OWNER'),
    async (req, res) => {
      const idResult = idSchema.safeParse(req.params.id);
      if (!idResult.success) {
        sendApiError(res, 400, 'INVALID_ID', 'Invalid document identifier.', false);
        return;
      }
      try {
        const document = await archiveDocument(req.auth!, req.member!, idResult.data, docDeps);
        res.json({ data: { document } });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  // Recovery inspection for UPLOADED, PROCESSING, or FAILED documents
  router.get(
    '/documents/:id/recovery',
    requireVerifiedAuth,
    requireActiveMembership,
    async (req, res) => {
      const idResult = idSchema.safeParse(req.params.id);
      if (!idResult.success) {
        sendApiError(res, 400, 'INVALID_ID', 'Invalid document identifier.', false);
        return;
      }
      try {
        const recovery = await getDocumentRecoveryStatus(
          req.auth!,
          req.member!,
          idResult.data,
          docDeps
        );
        res.json({ data: { recovery } });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  // Resume processing on an existing UPLOADED, stalled PROCESSING, or FAILED document (optional reselected file)
  router.post(
    '/documents/:id/resume',
    requireVerifiedAuth,
    requireActiveMembership,
    requireRole('OWNER', 'ADMIN'),
    handleOptionalFileUpload,
    async (req, res) => {
      const idResult = idSchema.safeParse(req.params.id);
      if (!idResult.success) {
        sendApiError(res, 400, 'INVALID_ID', 'Invalid document identifier.', false);
        return;
      }
      try {
        const reselectedFile = req.file
          ? {
              buffer: req.file.buffer,
              originalname: req.file.originalname,
              mimetype: req.file.mimetype,
            }
          : undefined;
        const document = await resumeDocumentProcessing(
          req.auth!,
          req.member!,
          idResult.data,
          reselectedFile,
          docDeps
        );
        res.json({ data: { document } });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  // Cancel an incomplete UPLOADED or stalled PROCESSING upload (archives safely without physical deletion)
  router.post(
    '/documents/:id/cancel',
    requireVerifiedAuth,
    requireActiveMembership,
    requireRole('OWNER'),
    async (req, res) => {
      const idResult = idSchema.safeParse(req.params.id);
      if (!idResult.success) {
        sendApiError(res, 400, 'INVALID_ID', 'Invalid document identifier.', false);
        return;
      }
      try {
        const document = await cancelIncompleteUpload(
          req.auth!,
          req.member!,
          idResult.data,
          docDeps
        );
        res.json({ data: { document } });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  // Permission-protected Document Version History
  router.get(
    '/documents/:id/history',
    requireVerifiedAuth,
    requireActiveMembership,
    async (req, res) => {
      const idResult = idSchema.safeParse(req.params.id);
      if (!idResult.success) {
        sendApiError(res, 400, 'INVALID_ID', 'Invalid document identifier.', false);
        return;
      }
      try {
        const history = await getDocumentVersionHistory(
          req.auth!,
          req.member!,
          idResult.data,
          docDeps
        );
        res.json({ data: history });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  // Permission-protected Source Viewer
  router.get('/sources/:id', requireVerifiedAuth, requireActiveMembership, async (req, res) => {
    const idResult = idSchema.safeParse(req.params.id);
    if (!idResult.success) {
      sendApiError(res, 400, 'INVALID_ID', 'Invalid source identifier.', false);
      return;
    }
    try {
      const payload = await getDocumentSourceView(req.auth!, req.member!, idResult.data, docDeps);
      res.json({ data: payload });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // Internal System Connectors (ADMIN only)
  router.get(
    '/connectors',
    requireVerifiedAuth,
    requireActiveMembership,
    requireRole('ADMIN'),
    async (req, res) => {
      try {
        const connectors = await listSystemConnectors(req.auth!, req.member!, docDeps);
        res.json({ data: { connectors } });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  router.post(
    '/connectors/import',
    requireVerifiedAuth,
    requireActiveMembership,
    requireRole('ADMIN'),
    async (req, res) => {
      const input = parseBody(connectorImportSchema, req, res);
      if (!input) return;
      try {
        const result = await runConnectorImport(req.auth!, req.member!, input, docDeps);
        res.status(201).json({ data: result });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  // Downloadable Synthetic Nova Technologies Demonstration Files (active members)
  router.get('/samples', requireVerifiedAuth, requireActiveMembership, (_req, res) => {
    res.json({ data: { samples: SYNTHETIC_SAMPLE_CATALOG } });
  });

  router.get(
    '/samples/:id/download',
    requireVerifiedAuth,
    requireActiveMembership,
    async (req, res) => {
      const idResult = idSchema.safeParse(req.params.id);
      if (!idResult.success) {
        sendApiError(res, 400, 'INVALID_ID', 'Invalid sample identifier.', false);
        return;
      }
      try {
        const generated = await generateSyntheticSampleFile(idResult.data);
        if (!generated) {
          sendApiError(res, 404, 'SAMPLE_NOT_FOUND', 'Synthetic sample resource not found.', false);
          return;
        }
        res.setHeader('Content-Type', generated.contentType);
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${generated.info.fileName}"`
        );
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.send(generated.buffer);
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  // =========================================================================
  // Phase 3: Ask Z-Brain (Grounded Q&A & Citations)
  // =========================================================================

  router.post('/ask', requireVerifiedAuth, requireActiveMembership, async (req, res) => {
    const input = parseBody(askQuestionSchema, req, res);
    if (!input) return;
    try {
      const result = await answerQuestion(req.auth!, req.member!, input, qaDeps);
      res.json({ data: result });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.get('/qa/history', requireVerifiedAuth, requireActiveMembership, async (req, res) => {
    try {
      const history = await listMyQaHistory(req.auth!, req.member!, qaDeps);
      res.json({ data: { history } });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // =========================================================================
  // Phase 4: Escalations, Clarification & Approved Q&A Publishing
  // =========================================================================

  router.get('/escalations/mine', requireVerifiedAuth, requireActiveMembership, async (req, res) => {
    try {
      const escalations = await listMyEscalations(req.auth!, req.member!, escalationDeps);
      res.json({ data: { escalations } });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.get(
    '/escalations/queue',
    requireVerifiedAuth,
    requireActiveMembership,
    requireRole('ADMIN', 'OWNER'),
    async (req, res) => {
      try {
        const payload = await listEscalationQueue(req.auth!, req.member!, escalationDeps);
        res.json({ data: payload });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  router.post('/escalations', requireVerifiedAuth, requireActiveMembership, async (req, res) => {
    const input = parseBody(createEscalationSchema, req, res);
    if (!input) return;
    try {
      const escalation = await createEscalation(req.auth!, req.member!, input, escalationDeps);
      res.status(201).json({ data: { escalation } });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.post(
    '/escalations/:id/route',
    requireVerifiedAuth,
    requireActiveMembership,
    requireRole('ADMIN'),
    async (req, res) => {
      const idResult = idSchema.safeParse(req.params.id);
      if (!idResult.success) {
        sendApiError(res, 400, 'INVALID_ID', 'Invalid escalation identifier.', false);
        return;
      }
      const input = parseBody(routeEscalationSchema, req, res);
      if (!input) return;
      try {
        const escalation = await routeEscalation(
          req.auth!,
          req.member!,
          idResult.data,
          input,
          escalationDeps
        );
        res.json({ data: { escalation } });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  router.post(
    '/escalations/:id/claim',
    requireVerifiedAuth,
    requireActiveMembership,
    requireRole('OWNER'),
    async (req, res) => {
      const idResult = idSchema.safeParse(req.params.id);
      if (!idResult.success) {
        sendApiError(res, 400, 'INVALID_ID', 'Invalid escalation identifier.', false);
        return;
      }
      try {
        const escalation = await claimEscalation(
          req.auth!,
          req.member!,
          idResult.data,
          escalationDeps
        );
        res.json({ data: { escalation } });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  router.post(
    '/escalations/:id/clarify',
    requireVerifiedAuth,
    requireActiveMembership,
    requireRole('OWNER'),
    async (req, res) => {
      const idResult = idSchema.safeParse(req.params.id);
      if (!idResult.success) {
        sendApiError(res, 400, 'INVALID_ID', 'Invalid escalation identifier.', false);
        return;
      }
      const input = parseBody(clarifyEscalationSchema, req, res);
      if (!input) return;
      try {
        const escalation = await requestEscalationClarification(
          req.auth!,
          req.member!,
          idResult.data,
          input.clarificationPrompt,
          escalationDeps
        );
        res.json({ data: { escalation } });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  router.post(
    '/escalations/:id/reply',
    requireVerifiedAuth,
    requireActiveMembership,
    async (req, res) => {
      const idResult = idSchema.safeParse(req.params.id);
      if (!idResult.success) {
        sendApiError(res, 400, 'INVALID_ID', 'Invalid escalation identifier.', false);
        return;
      }
      const input = parseBody(replyEscalationSchema, req, res);
      if (!input) return;
      try {
        const escalation = await replyToEscalationClarification(
          req.auth!,
          req.member!,
          idResult.data,
          input.reply,
          escalationDeps
        );
        res.json({ data: { escalation } });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  router.post(
    '/escalations/:id/resolve',
    requireVerifiedAuth,
    requireActiveMembership,
    requireRole('OWNER'),
    async (req, res) => {
      const idResult = idSchema.safeParse(req.params.id);
      if (!idResult.success) {
        sendApiError(res, 400, 'INVALID_ID', 'Invalid escalation identifier.', false);
        return;
      }
      const input = parseBody(resolveEscalationSchema, req, res);
      if (!input) return;
      try {
        const result = await resolveEscalation(
          req.auth!,
          req.member!,
          idResult.data,
          input,
          escalationDeps
        );
        res.json({ data: result });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  router.post(
    '/escalations/:id/reject',
    requireVerifiedAuth,
    requireActiveMembership,
    requireRole('OWNER'),
    async (req, res) => {
      const idResult = idSchema.safeParse(req.params.id);
      if (!idResult.success) {
        sendApiError(res, 400, 'INVALID_ID', 'Invalid escalation identifier.', false);
        return;
      }
      const input = parseBody(rejectEscalationSchema, req, res);
      if (!input) return;
      try {
        const escalation = await rejectEscalation(
          req.auth!,
          req.member!,
          idResult.data,
          input.rejectionReason,
          escalationDeps
        );
        res.json({ data: { escalation } });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  // =========================================================================
  // Phase 5: Private Saved Answers (Freshness Detection) & Scoped Insights
  // =========================================================================

  router.get('/saved-answers', requireVerifiedAuth, requireActiveMembership, async (req, res) => {
    try {
      const savedAnswers = await listSavedAnswersWithFreshness(
        req.auth!,
        req.member!,
        savedInsightsDeps
      );
      res.json({ data: { savedAnswers } });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.post('/saved-answers', requireVerifiedAuth, requireActiveMembership, async (req, res) => {
    const input = parseBody(saveAnswerSchema, req, res);
    if (!input) return;
    try {
      const savedAnswer = await saveAnswerForMember(
        req.auth!,
        req.member!,
        input,
        savedInsightsDeps
      );
      res.status(201).json({ data: { savedAnswer } });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.delete(
    '/saved-answers/:id',
    requireVerifiedAuth,
    requireActiveMembership,
    async (req, res) => {
      const idResult = idSchema.safeParse(req.params.id);
      if (!idResult.success) {
        sendApiError(res, 400, 'INVALID_ID', 'Invalid saved answer identifier.', false);
        return;
      }
      try {
        await deleteSavedAnswer(req.auth!, req.member!, idResult.data, savedInsightsDeps);
        res.json({ data: { deletedId: idResult.data } });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  router.get(
    '/insights',
    requireVerifiedAuth,
    requireActiveMembership,
    requireRole('ADMIN', 'OWNER'),
    async (req, res) => {
      try {
        const insights = await getScopedInsights(req.auth!, req.member!, savedInsightsDeps);
        res.json({ data: insights });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  // Fallback for unknown API endpoints
  router.use((_req, res) => {
    sendApiError(res, 404, 'NOT_FOUND', 'API endpoint not found.', false);
  });

  return router;
}

