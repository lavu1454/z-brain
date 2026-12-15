import { getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import { getServerConfig } from './config.ts';

let adminApp: App | null = null;

function ensureAdminAuthApp(): App {
  if (adminApp) return adminApp;

  const config = getServerConfig();
  if (!config.firebase?.projectId) {
    throw new Error('Firebase project configuration is missing or incomplete.');
  }

  adminApp = getApps().length
    ? getApp()
    : initializeApp({
        projectId: config.firebase.projectId,
      });

  return adminApp;
}

export interface VerifiedTokenPayload {
  uid: string;
  emailLower: string;
  emailVerified: boolean;
  displayName: string;
}

/**
 * Verifies a Firebase ID token cryptographically using Google's public certs.
 * Does not require Cloud IAM permissions and works on free Starter Tier projects.
 */
export async function verifyFirebaseIdToken(idToken: string): Promise<VerifiedTokenPayload> {
  const app = ensureAdminAuthApp();
  const decoded: DecodedIdToken = await getAuth(app).verifyIdToken(idToken);

  const rawEmail = typeof decoded.email === 'string' ? decoded.email.trim().toLowerCase() : '';
  const rawName =
    typeof decoded.name === 'string' && decoded.name.trim().length > 0
      ? decoded.name.trim().slice(0, 120)
      : rawEmail.split('@')[0] || 'Z-Brain User';

  return {
    uid: decoded.uid,
    emailLower: rawEmail,
    emailVerified: decoded.email_verified === true,
    displayName: rawName,
  };
}
