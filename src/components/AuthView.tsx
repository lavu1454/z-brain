import React, { useState } from 'react';
import type { User } from 'firebase/auth';
import { AlertCircle, CheckCircle2, LogOut, Mail, RefreshCw, ShieldCheck } from 'lucide-react';
import {
  registerInvitedAccount,
  resendVerificationEmail,
  signInWithEmail,
  signInWithGoogle,
  signOutUser,
} from '../lib/firebase';

function formatFirebaseAuthError(err: unknown): string {
  const code = (err as { code?: string })?.code || '';
  switch (code) {
    case 'auth/popup-closed-by-user':
      return 'Sign-in window was closed before completion. Try again when ready.';
    case 'auth/popup-blocked':
      return 'Your browser blocked the sign-in popup. Please allow popups for this site and retry.';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Incorrect email address or password. Please check your credentials and try again.';
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Switch to Sign in instead.';
    case 'auth/weak-password':
      return 'Choose a stronger password with at least 6 characters.';
    case 'auth/invalid-email':
      return 'Enter a valid work email address.';
    case 'auth/operation-not-allowed':
      return 'Email/Password sign-in is not enabled yet in Firebase Console. Ask your administrator to enable Email/Password under Authentication > Sign-in method, or sign in with Google.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Please wait a moment and try again.';
    default:
      return err instanceof Error ? err.message : 'Unable to complete sign-in. Please try again.';
  }
}

interface AuthViewProps {
  healthError: string | null;
}

export function AuthView({ healthError }: AuthViewProps) {
  const [mode, setMode] = useState<'signin' | 'register'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function handleGoogle() {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      setError(formatFirebaseAuthError(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleEmailSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    setNotice(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !password) {
      setError('Enter both your email address and password.');
      return;
    }

    setBusy(true);
    try {
      if (mode === 'signin') {
        await signInWithEmail(trimmedEmail, password);
      } else {
        if (!displayName.trim()) {
          setError('Enter your full name to create your invited account.');
          setBusy(false);
          return;
        }
        await registerInvitedAccount(trimmedEmail, password, displayName);
        setNotice(
          'Account created and verification email sent. Verify your email address to access your organisation.'
        );
      }
    } catch (err) {
      setError(formatFirebaseAuthError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-between px-4 py-10 sm:px-6">
      <div className="w-full max-w-md mx-auto my-auto">
        <div className="mb-8 text-center">
          <div className="inline-flex items-center justify-center w-11 h-11 rounded-xl bg-slate-900 text-teal-400 font-semibold text-lg tracking-tight mb-4">
            Z
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Z-Brain</h1>
          <p className="mt-1.5 text-sm text-slate-600">
            Evidence-backed knowledge workspace for your organisation
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8">
          {healthError && (
            <div
              role="alert"
              className="mb-5 flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-3 text-sm text-amber-900"
            >
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-amber-700" />
              <span>{healthError}</span>
            </div>
          )}

          <button
            type="button"
            onClick={handleGoogle}
            disabled={busy}
            className="w-full flex items-center justify-center gap-2.5 px-4 py-2.5 text-sm font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-60 transition-colors"
          >
            <ShieldCheck className="w-4 h-4 text-teal-400 shrink-0" />
            <span>{busy ? 'Signing in...' : 'Continue with Google'}</span>
          </button>

          <div className="my-6 flex items-center gap-3">
            <div className="h-px flex-1 bg-slate-200" />
            <span className="text-xs text-slate-500">or use work email</span>
            <div className="h-px flex-1 bg-slate-200" />
          </div>

          <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg mb-5">
            <button
              type="button"
              onClick={() => {
                setMode('signin');
                setError(null);
              }}
              className={`py-1.5 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                mode === 'signin'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Sign in
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setError(null);
              }}
              className={`py-1.5 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                mode === 'register'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Accept invite
            </button>
          </div>

          <form onSubmit={handleEmailSubmit} className="space-y-4">
            {mode === 'register' && (
              <div>
                <label htmlFor="auth-name" className="block text-xs font-medium text-slate-700 mb-1.5">
                  Full name
                </label>
                <input
                  id="auth-name"
                  type="text"
                  autoComplete="name"
                  maxLength={120}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Jordan Patel"
                  className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:border-teal-700 focus:outline-none"
                />
              </div>
            )}

            <div>
              <label htmlFor="auth-email" className="block text-xs font-medium text-slate-700 mb-1.5">
                Work email
              </label>
              <input
                id="auth-email"
                type="email"
                autoComplete="email"
                required
                maxLength={254}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@company.com"
                className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:border-teal-700 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="auth-password" className="block text-xs font-medium text-slate-700 mb-1.5">
                Password
              </label>
              <input
                id="auth-password"
                type="password"
                autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === 'signin' ? 'Enter your password' : 'At least 6 characters'}
                className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:border-teal-700 focus:outline-none"
              />
            </div>

            {mode === 'register' && (
              <p className="text-xs text-slate-500 leading-relaxed">
                Access is invitation-only. Creating an account verifies your email and activates
                membership only if an administrator has invited your address.
              </p>
            )}

            {error && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800"
              >
                <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-red-600" />
                <span>{error}</span>
              </div>
            )}

            {notice && (
              <div
                role="status"
                className="flex items-start gap-2 rounded-lg border border-teal-200 bg-teal-50 px-3.5 py-2.5 text-xs text-teal-900"
              >
                <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0 text-teal-700" />
                <span>{notice}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full px-4 py-2.5 text-sm font-medium text-white bg-teal-700 rounded-lg hover:bg-teal-800 disabled:opacity-60 transition-colors"
            >
              {busy
                ? 'Please wait...'
                : mode === 'signin'
                  ? 'Sign in with email'
                  : 'Create invited account'}
            </button>
          </form>
        </div>

        <p className="mt-6 text-center text-xs text-slate-500">
          Protected by verified organisation membership and role-based access controls.
        </p>
      </div>
    </div>
  );
}

interface VerificationGateProps {
  user: User;
  onRecheck: () => Promise<void>;
}

export function VerificationGate({ user, onRecheck }: VerificationGateProps) {
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleResend() {
    if (busy) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      await resendVerificationEmail(user);
      setFeedback('Verification link sent. Check your inbox and spam folder.');
    } catch (err) {
      setError(formatFirebaseAuthError(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleCheck() {
    if (busy) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      await user.reload();
      if (!user.emailVerified) {
        setError('Your email is still unverified. Click the link in your inbox, then check again.');
      } else {
        await onRecheck();
      }
    } catch (err) {
      setError(formatFirebaseAuthError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-8">
        <div className="w-10 h-10 rounded-lg bg-teal-50 text-teal-700 flex items-center justify-center mb-4">
          <Mail className="w-5 h-5" />
        </div>
        <h1 className="text-xl font-semibold text-slate-900">Verify your email address</h1>
        <p className="mt-2 text-sm text-slate-600 leading-relaxed">
          We require a verified email before binding your account to an organisation. Check{' '}
          <span className="font-medium text-slate-900">{user.email}</span> for a verification link.
        </p>

        {feedback && (
          <div className="mt-4 rounded-lg border border-teal-200 bg-teal-50 px-3.5 py-2.5 text-xs text-teal-900">
            {feedback}
          </div>
        )}
        {error && (
          <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800">
            {error}
          </div>
        )}

        <div className="mt-6 flex flex-col gap-2.5">
          <button
            type="button"
            disabled={busy}
            onClick={handleCheck}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-teal-700 rounded-lg hover:bg-teal-800 disabled:opacity-60 transition-colors"
          >
            <RefreshCw className={`w-4 h-4 ${busy ? 'animate-spin' : ''}`} />
            <span>I have verified my email</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={handleResend}
            className="w-full px-4 py-2.5 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60 transition-colors"
          >
            Resend verification email
          </button>
          <button
            type="button"
            onClick={() => void signOutUser()}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign out</span>
          </button>
        </div>
      </div>
    </div>
  );
}

interface AccessDeniedGateProps {
  email: string;
  code: string;
  message: string;
  onRetry: () => Promise<void>;
}

function getAccessStateDisplay(code: string, fallbackMessage: string): {
  category: string;
  title: string;
  description: string;
} {
  switch (code) {
    case 'NOT_INVITED':
    case 'NO_MEMBERSHIP':
      return {
        category: 'Account not invited',
        title: 'Organisation invitation required',
        description:
          fallbackMessage ||
          'Your account is verified, but no active invitation was found for this email address. Ask your Z-Brain Administrator to invite you.',
      };
    case 'ACCOUNT_DISABLED':
      return {
        category: 'Account disabled',
        title: 'Your workspace access is disabled',
        description:
          fallbackMessage ||
          'An administrator has disabled your Z-Brain account. Contact your organisation administrator if you need access restored.',
      };
    case 'EMAIL_NOT_VERIFIED':
    case 'EMAIL_REQUIRED':
      return {
        category: 'Email verification required',
        title: 'Verify your email address to continue',
        description:
          fallbackMessage ||
          'Please verify your email address before opening your organisation workspace.',
      };
    case 'ADMIN_SETUP_INCOMPLETE':
      return {
        category: 'Administrator setup incomplete',
        title: 'Initial administrator setup could not finish',
        description:
          fallbackMessage ||
          'Z-Brain could not complete the initial organisation setup for your administrator account. Retry below or check server logs.',
      };
    case 'ORG_ACCESS_DENIED':
    case 'PERMISSION_DENIED':
    case 'ORG_INACTIVE':
    case 'FORBIDDEN':
      return {
        category: 'Organisation access denied',
        title: 'Unable to access organisation workspace',
        description:
          fallbackMessage ||
          'You do not currently have permission to open this organisation workspace.',
      };
    default:
      return {
        category: 'Workspace configuration error',
        title: 'Unable to verify workspace session',
        description:
          fallbackMessage ||
          'Z-Brain could not reach or validate your workspace session. Retry below or sign in with another account.',
      };
  }
}

export function AccessDeniedGate({ email, code, message, onRetry }: AccessDeniedGateProps) {
  const [checking, setChecking] = useState(false);
  const display = getAccessStateDisplay(code, message);

  async function handleRetry() {
    if (checking) return;
    setChecking(true);
    try {
      await onRetry();
    } finally {
      setChecking(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
      <div className="w-full max-w-lg bg-white border border-slate-200 rounded-xl p-8">
        <p className="text-xs font-medium text-teal-700">{display.category}</p>
        <h1 className="mt-1.5 text-xl font-semibold text-slate-900">{display.title}</h1>
        <p className="mt-2 text-sm text-slate-600 leading-relaxed">{display.description}</p>

        <div className="mt-5 py-3 px-4 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-600">
          Signed in as <span className="font-medium text-slate-900">{email || 'Unknown account'}</span>
        </div>

        <div className="mt-6 flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={checking}
            onClick={handleRetry}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-60 transition-colors"
          >
            <RefreshCw className={`w-4 h-4 ${checking ? 'animate-spin' : ''}`} />
            <span>{checking ? 'Checking...' : 'Try again'}</span>
          </button>
          <button
            type="button"
            onClick={() => void signOutUser()}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors"
          >
            <LogOut className="w-4 h-4" />
            <span>Sign out / Switch account</span>
          </button>
        </div>
      </div>
    </div>
  );
}
