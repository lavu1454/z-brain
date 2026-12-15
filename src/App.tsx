import { useCallback, useEffect, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import type { MeResponse } from '../shared/types';
import { AccessDeniedGate, AuthView, VerificationGate } from './components/AuthView';
import { ErrorBoundary } from './components/ErrorBoundary';
import { WorkspaceShell } from './components/WorkspaceShell';
import { api, ApiClientError } from './lib/apiClient';
import { auth, completeGoogleRedirectSignIn, testFirestoreConnection } from './lib/firebase';

function ZBrainApp() {
  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [session, setSession] = useState<MeResponse | null>(null);
  const [loadingSession, setLoadingSession] = useState(false);
  const [accessDenied, setAccessDenied] = useState<{ code: string; message: string } | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [sessionError, setSessionError] = useState<{ code: string; message: string } | null>(null);

  // Startup connectivity & configuration check
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const [health, dbStatus] = await Promise.all([
          api.getHealth(),
          testFirestoreConnection(),
        ]);
        if (!active) return;
        if (!health.firebaseConfigured) {
          setHealthError('Firebase project configuration is incomplete on the server.');
        } else if (!dbStatus.online) {
          setHealthError('Unable to reach Firestore. Check your network connection.');
        } else {
          setHealthError(null);
        }
      } catch {
        if (active) {
          setHealthError('Unable to reach the Z-Brain backend service.');
        }
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const fetchSession = useCallback(async (forceRefreshToken = false) => {
    setLoadingSession(true);
    setAccessDenied(null);
    setSessionError(null);
    try {
      const me = await api.getMe(forceRefreshToken);
      setSession(me);
    } catch (err) {
      setSession(null);
      if (err instanceof ApiClientError) {
        if (
          err.code === 'NOT_INVITED' ||
          err.code === 'ACCOUNT_DISABLED' ||
          err.code === 'NO_MEMBERSHIP' ||
          err.code === 'ORG_INACTIVE' ||
          err.code === 'ADMIN_SETUP_INCOMPLETE' ||
          err.code === 'ORG_ACCESS_DENIED' ||
          err.code === 'PERMISSION_DENIED' ||
          err.code === 'EMAIL_NOT_VERIFIED'
        ) {
          setAccessDenied({ code: err.code, message: err.message });
        } else {
          setSessionError({ code: err.code, message: err.message });
        }
      } else {
        setSessionError({
          code: 'WORKSPACE_CONFIG_ERROR',
          message: 'Unable to verify your workspace membership. Please try again.',
        });
      }
    } finally {
      setLoadingSession(false);
    }
  }, []);

  useEffect(() => {
    void completeGoogleRedirectSignIn().catch((err) => {
      console.error('Google redirect sign-in failed:', err);
      setSessionError({
        code: (err as { code?: string })?.code || 'AUTH_REDIRECT_FAILED',
        message:
          err instanceof Error
            ? err.message
            : 'Unable to complete Google redirect sign-in. Please try again.',
      });
    });

    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setFirebaseUser(user);
      setAuthReady(true);
      if (!user) {
        setSession(null);
        setAccessDenied(null);
        setSessionError(null);
        setLoadingSession(false);
      } else if (user.emailVerified) {
        void fetchSession(false);
      } else {
        setSession(null);
        setAccessDenied(null);
        setSessionError(null);
        setLoadingSession(false);
      }
    });
    return unsubscribe;
  }, [fetchSession]);

  if (!authReady) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="text-sm text-slate-600">Loading Z-Brain...</div>
      </div>
    );
  }

  if (!firebaseUser) {
    return <AuthView healthError={healthError} />;
  }

  if (!firebaseUser.emailVerified) {
    return (
      <VerificationGate
        user={firebaseUser}
        onRecheck={async () => {
          await firebaseUser.reload();
          setFirebaseUser(auth.currentUser);
          if (auth.currentUser?.emailVerified) {
            await fetchSession(true);
          }
        }}
      />
    );
  }

  if (loadingSession && !session) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="bg-white border border-slate-200 rounded-xl px-6 py-5 text-sm text-slate-600">
          Verifying organisation membership...
        </div>
      </div>
    );
  }

  if (accessDenied) {
    return (
      <AccessDeniedGate
        email={firebaseUser.email || ''}
        code={accessDenied.code}
        message={accessDenied.message}
        onRetry={() => fetchSession(true)}
      />
    );
  }

  if (sessionError && !session) {
    return (
      <AccessDeniedGate
        email={firebaseUser.email || ''}
        code={sessionError.code}
        message={sessionError.message}
        onRetry={() => fetchSession(true)}
      />
    );
  }

  if (!session) {
    return <AuthView healthError={healthError} />;
  }

  return (
    <WorkspaceShell
      session={session}
      onRefreshSession={() => fetchSession(false)}
    />
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <ZBrainApp />
    </ErrorBoundary>
  );
}
