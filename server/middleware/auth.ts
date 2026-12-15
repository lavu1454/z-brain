import type { NextFunction, Request, Response } from 'express';
import type { ApiErrorResponse, Member, Organization, Role } from '../../shared/types.ts';
import { verifyFirebaseIdToken, type VerifiedTokenPayload } from '../firebaseAuth.ts';
import { FirestoreRestError, getFirestoreDoc } from '../firestoreRest.ts';

export interface RequestAuthContext extends VerifiedTokenPayload {
  idToken: string;
}

export interface UserDirectoryRecord {
  uid: string;
  orgId: string;
  createdAt: string;
  updatedAt: string;
}

declare global {
  namespace Express {
    interface Request {
      auth?: RequestAuthContext;
      member?: Member;
      organization?: Organization;
    }
  }
}

export function sendApiError(
  res: Response,
  status: number,
  code: string,
  message: string,
  retryable = false
): void {
  const req = res.req;
  if (req && status >= 400) {
    console.warn(
      `[Z-Brain API] ${req.method} ${req.originalUrl || req.path} -> ${status} (${code})`
    );
  }

  const isWebClient = req?.headers['x-zbrain-client'] === 'web';
  // AI Studio's container nginx uses `proxy_intercept_errors on` with
  // `error_page 403 = /forbidden.html` and `error_page 502 503 504 = /warmup.html`,
  // which discards Express JSON bodies for those status codes.
  // For Z-Brain web SPA requests (`X-ZBrain-Client: web`), transport 403 as 422 and
  // 502/503/504 as 500 with `X-ZBrain-Status` + `error.httpStatus` so the exact
  // server-enforced denial code reaches the UI while keeping standard HTTP 403/503
  // for all direct API clients, security probes, and automated tests.
  let wireStatus = status;
  if (isWebClient) {
    if (status === 403) {
      wireStatus = 422;
    } else if (status === 502 || status === 503 || status === 504) {
      wireStatus = 500;
    }
  }

  res.setHeader('X-ZBrain-Server', '1');
  res.setHeader('X-ZBrain-Status', String(status));

  const payload: ApiErrorResponse = {
    error: {
      code,
      message,
      retryable,
      ...(isWebClient ? { httpStatus: status } : {}),
    },
  };
  res.status(wireStatus).json(payload);
}

interface StructuredHttpError {
  status: number;
  code: string;
  message: string;
  retryable?: boolean;
}

function isStructuredHttpError(err: unknown): err is StructuredHttpError {
  if (!err || typeof err !== 'object') return false;
  const candidate = err as Record<string, unknown>;
  return (
    typeof candidate.status === 'number' &&
    candidate.status >= 400 &&
    candidate.status < 600 &&
    typeof candidate.code === 'string' &&
    typeof candidate.message === 'string'
  );
}

export function handleRouteError(res: Response, err: unknown): void {
  if (err instanceof FirestoreRestError) {
    sendApiError(res, err.status, err.code, err.message, err.retryable);
    return;
  }
  if (isStructuredHttpError(err)) {
    sendApiError(res, err.status, err.code, err.message, Boolean(err.retryable));
    return;
  }
  const message =
    err instanceof Error && err.message ? err.message : 'An unexpected server error occurred.';
  sendApiError(res, 500, 'INTERNAL_ERROR', message, false);
}

/**
 * Verifies the Firebase ID token cryptographically on every protected request.
 * Reads X-Firebase-Auth first to avoid Cloud Run / IAP Authorization header collisions,
 * while retaining Authorization: Bearer fallback for direct API clients.
 * Enforces verified email strictly to prevent email spoofing.
 */
export async function requireVerifiedAuth(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const customHeader = req.headers['x-firebase-auth'];
  const authHeader = req.headers.authorization;

  let idToken = '';
  if (typeof customHeader === 'string' && customHeader.trim().length > 0) {
    idToken = customHeader.trim();
  } else if (authHeader && authHeader.startsWith('Bearer ')) {
    idToken = authHeader.slice('Bearer '.length).trim();
  }

  if (!idToken) {
    sendApiError(res, 401, 'UNAUTHENTICATED', 'Authentication is required.', false);
    return;
  }

  if (idToken.length > 8192) {
    sendApiError(res, 401, 'UNAUTHENTICATED', 'Invalid authentication token.', false);
    return;
  }

  try {
    const verified = await verifyFirebaseIdToken(idToken);
    if (!verified.emailLower) {
      sendApiError(res, 403, 'EMAIL_REQUIRED', 'A verified email address is required.', false);
      return;
    }
    if (!verified.emailVerified) {
      sendApiError(
        res,
        403,
        'EMAIL_NOT_VERIFIED',
        'Please verify your email address before accessing Z-Brain.',
        false
      );
      return;
    }

    req.auth = { ...verified, idToken };
    next();
  } catch (err) {
    const errCode = (err as { code?: string })?.code || 'unknown';
    console.error(`[Z-Brain Auth] ID token verification failed on ${req.method} ${req.path} (code=${errCode})`);
    sendApiError(
      res,
      401,
      'INVALID_TOKEN',
      'Your session has expired or is invalid. Please sign in again.',
      false
    );
  }
}

/**
 * Loads active org membership strictly server-side using the verified UID.
 * Never trusts client-supplied orgId, role, or departmentId.
 */
export async function requireActiveMembership(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  if (!req.auth) {
    sendApiError(res, 401, 'UNAUTHENTICATED', 'Authentication is required.', false);
    return;
  }

  try {
    const dir = await getFirestoreDoc<UserDirectoryRecord>(
      req.auth.idToken,
      `userDirectory/${req.auth.uid}`
    );

    if (!dir || !dir.orgId) {
      sendApiError(
        res,
        403,
        'NO_MEMBERSHIP',
        'Your account is not associated with an active organisation.',
        false
      );
      return;
    }

    const member = await getFirestoreDoc<Member>(
      req.auth.idToken,
      `organizations/${dir.orgId}/members/${req.auth.uid}`
    );

    if (!member || member.orgId !== dir.orgId) {
      sendApiError(res, 403, 'NO_MEMBERSHIP', 'Active organisation membership not found.', false);
      return;
    }

    if (!member.active) {
      sendApiError(
        res,
        403,
        'ACCOUNT_DISABLED',
        'Your account has been disabled by an organisation administrator.',
        false
      );
      return;
    }

    const organization = await getFirestoreDoc<Organization>(
      req.auth.idToken,
      `organizations/${dir.orgId}`
    );

    if (!organization || !organization.active) {
      sendApiError(res, 403, 'ORG_INACTIVE', 'Organisation is not active.', false);
      return;
    }

    req.member = member;
    req.organization = organization;
    next();
  } catch (err) {
    handleRouteError(res, err);
  }
}

export function requireRole(...allowedRoles: Role[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.member) {
      sendApiError(res, 403, 'FORBIDDEN', 'Active membership is required.', false);
      return;
    }
    if (!allowedRoles.includes(req.member.role)) {
      sendApiError(
        res,
        403,
        'FORBIDDEN',
        'You do not have permission to perform this operation.',
        false
      );
      return;
    }
    next();
  };
}
