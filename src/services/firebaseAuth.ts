/// <reference types="vite/client" />
/**
 * Optional Firebase Authentication (Google Sign-In) Adapter for Supabase Third-Party Auth
 *
 * Activated ONLY when:
 *   VITE_AUTH_PROVIDER=firebase
 *   VITE_FIREBASE_API_KEY=...
 *   VITE_FIREBASE_AUTH_DOMAIN=...
 *   VITE_FIREBASE_PROJECT_ID=...
 *   VITE_FIREBASE_APP_ID=...
 *
 * Instant rollback: unset `VITE_AUTH_PROVIDER` (or set to `'supabase'`).
 *
 * Key guarantees:
 *   - Always awaits `auth.authStateReady()` (never loses session on page reload).
 *   - Deduplicates `getRedirectResult()` once per page load.
 *   - Ensures `role: 'authenticated'` custom claim via `firebase-claim-role` Edge Function
 *     with bounded exponential backoff + jitter and 30s failure cooldown (never poisons
 *     a UID permanently on transient errors, never enters infinite refresh loops).
 *   - Exposes Supabase-compatible `Session` & `onAuthStateChange` shims so ALL existing
 *     call sites (Registration, Team Portal, Organizer Desk, Digital Pass, Edge Functions)
 *     work seamlessly in Firebase mode without any code duplication.
 */

import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import { recordGuardEvent } from '../utils/browserSecurityGuard';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithCredential,
  signInWithPopup,
  signInWithRedirect,
  signInWithCustomToken,
  getRedirectResult,
  onIdTokenChanged,
  signOut,
  type Auth,
  type User,
} from 'firebase/auth';

export interface ClaimProgressState {
  phase: 'waiting_retry' | 'bootstrapping';
  attempt: number;
  maxAttempts: number;
  retryInSec: number;
  message: string;
  isRateLimited: boolean;
}

export interface FirebaseSignInOptions {
  signal?: AbortSignal;
  onClaimProgress?: (state: ClaimProgressState) => void;
}

export interface FirebaseSignInResult {
  ok: boolean;
  cancelled?: boolean;
  redirecting?: boolean;
  code?: string;
  status?: number;
  message?: string;
  user?: User | null;
}

export interface SupabaseLikeSession {
  access_token: string;
  refresh_token: string;
  token_type: 'bearer';
  expires_in: number;
  expires_at: number;
  user: {
    id: string;
    aud: string;
    role: string;
    email: string;
    email_confirmed_at?: string;
    app_metadata: { provider: string; providers: string[] };
    user_metadata: {
      full_name: string;
      name: string;
      avatar_url: string;
      picture: string;
      email: string;
      email_verified: boolean;
    };
    identities: unknown[];
    created_at: string;
    updated_at: string;
  };
}

type AuthEventName = 'INITIAL_SESSION' | 'SIGNED_IN' | 'TOKEN_REFRESHED' | 'SIGNED_OUT';
type AuthChangeCallback = (event: AuthEventName, session: SupabaseLikeSession | null) => void;

const cleanEnv = (v: unknown): string => String(v ?? '').trim();

export const isFirebaseAuthEnabled =
  cleanEnv(import.meta.env?.VITE_AUTH_PROVIDER).toLowerCase() === 'firebase' &&
  Boolean(cleanEnv(import.meta.env?.VITE_FIREBASE_API_KEY)) &&
  Boolean(cleanEnv(import.meta.env?.VITE_FIREBASE_AUTH_DOMAIN)) &&
  Boolean(cleanEnv(import.meta.env?.VITE_FIREBASE_PROJECT_ID)) &&
  Boolean(cleanEnv(import.meta.env?.VITE_FIREBASE_APP_ID));

let cachedApp: FirebaseApp | null = null;
let cachedAuth: Auth | null = null;
let authReadyPromise: Promise<void> | null = null;
let redirectChecked = false;
let lastRedirectUser: User | null = null;

const claimInFlightByUid = new Map<string, Promise<boolean>>();
const claimProgressListenersByUid = new Map<string, Set<(state: ClaimProgressState) => void>>();
const claimLastErrorByUid = new Map<string, { code: string; status?: number }>();
const claimFailedCooldownUntilByUid = new Map<string, number>();
const CLAIM_FAILURE_COOLDOWN_MS = 30_000;
const CLAIM_MAX_ATTEMPTS = 10;
const CLAIM_RATE_LIMIT_MESSAGE =
  'High login traffic — activating your account automatically when capacity opens. Please keep this page open.';

function emitClaimProgress(uid: string, state: ClaimProgressState): void {
  const listeners = claimProgressListenersByUid.get(uid);
  if (!listeners) return;
  for (const fn of listeners) {
    try {
      fn(state);
    } catch {}
  }
}

export function parseClaimRetryDelayMs(
  retryAfterHeader: string | null,
  bodyRetryAfterSec: number | undefined,
  attempt: number,
  isRateLimited: boolean,
  rng: () => number = Math.random
): number {
  const r = Math.min(1, Math.max(0, rng()));
  const rawSec =
    (retryAfterHeader && Number.isFinite(Number(retryAfterHeader)) && Number(retryAfterHeader) > 0
      ? Number(retryAfterHeader)
      : undefined) ??
    (typeof bodyRetryAfterSec === 'number' && Number.isFinite(bodyRetryAfterSec) && bodyRetryAfterSec > 0
      ? bodyRetryAfterSec
      : undefined);

  if (rawSec !== undefined) {
    // Honor server Retry-After (capped to 48s) with up to +15% jitter to prevent synchronized waves
    const baseMs = Math.min(48_000, Math.round(rawSec * 1000));
    const jitterMs = Math.round(Math.min(2500, baseMs * 0.15) * r);
    return baseMs + jitterMs;
  }

  if (isRateLimited) {
    // Wide decorrelated backoff when 500 new users arrive concurrently (keeps aggregate <=10 req/s)
    const exp = Math.min(45_000, 4000 * Math.pow(1.6, Math.max(0, attempt - 1)));
    return Math.max(2500, Math.round(exp * (0.4 + 0.6 * r)));
  }

  const exp = Math.min(10_000, 800 * Math.pow(2, Math.max(0, attempt - 1)));
  return Math.max(450, Math.round(exp * (0.5 + 0.5 * r)));
}

async function sleepWithProgress(
  uid: string,
  totalMs: number,
  attempt: number,
  maxAttempts: number,
  isRateLimited: boolean,
  signal?: AbortSignal
): Promise<boolean> {
  let remainingMs = totalMs;
  while (remainingMs > 0) {
    if (signal?.aborted) return false;
    emitClaimProgress(uid, {
      phase: 'waiting_retry',
      attempt,
      maxAttempts,
      retryInSec: Math.max(1, Math.ceil(remainingMs / 1000)),
      message: isRateLimited
        ? CLAIM_RATE_LIMIT_MESSAGE
        : 'Temporary connection issue — retrying session activation automatically.',
      isRateLimited,
    });
    const step = Math.min(1000, remainingMs);
    const completed = await new Promise<boolean>((resolve) => {
      if (signal?.aborted) {
        resolve(false);
        return;
      }
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve(true);
      }, step);
      const onAbort = () => {
        clearTimeout(timer);
        resolve(false);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
    });
    if (!completed) return false;
    remainingMs -= step;
  }
  return true;
}

function getFirebaseAuthInstance(): Auth | null {
  if (!isFirebaseAuthEnabled) return null;
  if (cachedAuth) return cachedAuth;

  const config = {
    apiKey: cleanEnv(import.meta.env.VITE_FIREBASE_API_KEY),
    authDomain: cleanEnv(import.meta.env.VITE_FIREBASE_AUTH_DOMAIN),
    projectId: cleanEnv(import.meta.env.VITE_FIREBASE_PROJECT_ID),
    appId: cleanEnv(import.meta.env.VITE_FIREBASE_APP_ID),
  };

  cachedApp = getApps().length > 0 ? getApps()[0] : initializeApp(config);
  cachedAuth = getAuth(cachedApp);
  return cachedAuth;
}

async function waitForAuthReady(auth: Auth): Promise<void> {
  if (!authReadyPromise) {
    authReadyPromise = (async () => {
      if (typeof auth.authStateReady === 'function') {
        await auth.authStateReady();
      }
      if (!redirectChecked) {
        redirectChecked = true;
        try {
          const res = await getRedirectResult(auth);
          if (res?.user) lastRedirectUser = res.user;
        } catch {
          // Ignore redirect probe errors when no redirect flow was active
        }
      }
    })();
  }
  await authReadyPromise;
}

function mapFirebaseErrorMessage(code: string, fallback: string): string {
  switch (code) {
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return 'Sign-in popup was closed before completing.';
    case 'auth/popup-blocked':
      return 'Sign-in popup was blocked by your browser. Please allow popups for this site and try again.';
    case 'auth/unauthorized-domain':
      return 'This domain is not authorized for Google Sign-In. Please contact the organizer.';
    case 'auth/network-request-failed':
      return 'Network error connecting to Google Sign-In. Check your internet connection and retry.';
    case 'auth/too-many-requests':
      return 'High login traffic detected. Please wait a few seconds and try again.';
    case 'auth/internal-error':
      return 'Google Sign-In could not initialize. Please disable ad-blockers/extensions for this site, allow popups, or hard-reload (Ctrl+Shift+R) and try again.';
    default:
      return fallback || 'Google Sign-In failed. Please try again.';
  }
}

async function sleepMs(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Ensures the signed-in Firebase user carries `role: 'authenticated'` in their ID token.
 * Idempotent fast path: users who already have `role === 'authenticated'` bypass the
 * Edge Function completely (zero extra latency during the 500-team event-day login burst).
 *
 * Under a 500-user FIRST-TIME login burst, Firebase Spark caps `accounts:update` at
 * 10 req/s per project. Instead of failing after 1.6s and locking users out for 30s,
 * this honors HTTP 429 + `Retry-After` with decorrelated jitter across up to 10 attempts,
 * multiplexing progress ticks to all callers sharing the UID's in-flight promise.
 */
export async function ensureAuthenticatedRoleClaim(
  user: User,
  options?: FirebaseSignInOptions
): Promise<boolean> {
  const tokenResult = await user.getIdTokenResult();
  if (tokenResult.claims?.role === 'authenticated') {
    claimFailedCooldownUntilByUid.delete(user.uid);
    claimLastErrorByUid.delete(user.uid);
    return true;
  }

  const cooldownUntil = claimFailedCooldownUntilByUid.get(user.uid) || 0;
  if (Date.now() < cooldownUntil) return false;

  if (options?.onClaimProgress) {
    let set = claimProgressListenersByUid.get(user.uid);
    if (!set) {
      set = new Set();
      claimProgressListenersByUid.set(user.uid, set);
    }
    set.add(options.onClaimProgress);
  }

  const cleanupListener = () => {
    if (!options?.onClaimProgress) return;
    const set = claimProgressListenersByUid.get(user.uid);
    if (set) {
      set.delete(options.onClaimProgress);
      if (set.size === 0) claimProgressListenersByUid.delete(user.uid);
    }
  };

  const existing = claimInFlightByUid.get(user.uid);
  if (existing) {
    try {
      if (!options?.signal) return await existing;
      return await new Promise<boolean>((resolve) => {
        if (options.signal!.aborted) {
          claimLastErrorByUid.set(user.uid, { code: 'CANCELLED' });
          resolve(false);
          return;
        }
        const onAbort = () => {
          claimLastErrorByUid.set(user.uid, { code: 'CANCELLED' });
          resolve(false);
        };
        options.signal!.addEventListener('abort', onAbort, { once: true });
        existing.then(
          (ok) => {
            options.signal!.removeEventListener('abort', onAbort);
            resolve(ok);
          },
          () => {
            options.signal!.removeEventListener('abort', onAbort);
            resolve(false);
          }
        );
      });
    } finally {
      cleanupListener();
    }
  }

  const supabaseUrl = cleanEnv(import.meta.env?.VITE_SUPABASE_URL).replace(/\/+$/, '');
  const supabaseKey = cleanEnv(import.meta.env?.VITE_SUPABASE_PUBLISHABLE_KEY);
  if (!supabaseUrl || !supabaseKey) {
    cleanupListener();
    return false;
  }

  const promise = (async (): Promise<boolean> => {
    claimLastErrorByUid.delete(user.uid);
    for (let attempt = 1; attempt <= CLAIM_MAX_ATTEMPTS; attempt++) {
      if (options?.signal?.aborted) {
        claimLastErrorByUid.set(user.uid, { code: 'CANCELLED' });
        return false;
      }
      let isRateLimited = false;
      let retryAfterHeader: string | null = null;
      let bodyRetryAfterSec: number | undefined;

      try {
        emitClaimProgress(user.uid, {
          phase: 'bootstrapping',
          attempt,
          maxAttempts: CLAIM_MAX_ATTEMPTS,
          retryInSec: 0,
          message: 'Activating your secure session...',
          isRateLimited: false,
        });
        const idToken = await user.getIdToken();
        const res = await fetch(`${supabaseUrl}/functions/v1/firebase-claim-role`, {
          method: 'POST',
          signal: options?.signal,
          headers: {
            'Content-Type': 'application/json',
            apikey: supabaseKey,
            Authorization: `Bearer ${idToken}`,
          },
        });
        if (res.ok) {
          const refreshed = await user.getIdTokenResult(true);
          if (refreshed.claims?.role === 'authenticated') {
            claimFailedCooldownUntilByUid.delete(user.uid);
            claimLastErrorByUid.delete(user.uid);
            return true;
          }
          // One extra force refresh after short jitter in case of brief propagation lag
          await sleepMs(200 + Math.floor(Math.random() * 200));
          const refreshed2 = await user.getIdTokenResult(true);
          if (refreshed2.claims?.role === 'authenticated') {
            claimFailedCooldownUntilByUid.delete(user.uid);
            claimLastErrorByUid.delete(user.uid);
            return true;
          }
          claimLastErrorByUid.set(user.uid, { code: 'CLAIM_ROLE_FAILED' });
          return false;
        }
        // Short-circuit permanent auth/account errors (never retry storm)
        if (res.status === 401 || res.status === 403 || res.status === 404) {
          claimLastErrorByUid.set(user.uid, { code: 'CLAIM_ROLE_FAILED', status: res.status });
          claimFailedCooldownUntilByUid.set(user.uid, Date.now() + CLAIM_FAILURE_COOLDOWN_MS);
          return false;
        }
        isRateLimited = res.status === 429;
        retryAfterHeader = res.headers?.get?.('Retry-After') ?? null;
        try {
          const body = (await res.json()) as { code?: string; retryAfterSec?: number; error?: string };
          if (body?.code === 'RATE_LIMITED' || String(body?.error || '').toUpperCase().includes('QUOTA_EXCEEDED')) {
            isRateLimited = true;
          }
          if (typeof body?.retryAfterSec === 'number') {
            bodyRetryAfterSec = body.retryAfterSec;
          }
        } catch {}
      } catch (err) {
        if (options?.signal?.aborted || (err as { name?: string })?.name === 'AbortError') {
          claimLastErrorByUid.set(user.uid, { code: 'CANCELLED' });
          return false;
        }
        // Transient network error — retry below with jitter
      }

      if (attempt < CLAIM_MAX_ATTEMPTS) {
        const delayMs = parseClaimRetryDelayMs(retryAfterHeader, bodyRetryAfterSec, attempt, isRateLimited);
        const slept = await sleepWithProgress(
          user.uid,
          delayMs,
          attempt,
          CLAIM_MAX_ATTEMPTS,
          isRateLimited,
          options?.signal
        );
        if (!slept) {
          claimLastErrorByUid.set(user.uid, { code: 'CANCELLED' });
          return false;
        }
      } else {
        claimLastErrorByUid.set(user.uid, {
          code: isRateLimited ? 'CLAIM_RATE_LIMITED' : 'CLAIM_ROLE_FAILED',
          status: isRateLimited ? 429 : undefined,
        });
        if (!isRateLimited) {
          claimFailedCooldownUntilByUid.set(user.uid, Date.now() + CLAIM_FAILURE_COOLDOWN_MS);
        }
      }
    }
    return false;
  })().finally(() => {
    claimInFlightByUid.delete(user.uid);
    claimProgressListenersByUid.delete(user.uid);
  });

  claimInFlightByUid.set(user.uid, promise);
  try {
    return await promise;
  } finally {
    cleanupListener();
  }
}

function toSupabaseLikeSession(
  user: User,
  token: string,
  expirationTimeIso?: string
): SupabaseLikeSession {
  const parsedExpMs = expirationTimeIso ? Date.parse(expirationTimeIso) : NaN;
  const expiresAtSec = Number.isFinite(parsedExpMs)
    ? Math.floor(parsedExpMs / 1000)
    : Math.floor(Date.now() / 1000) + 3600;
  const expiresInSec = Math.max(0, expiresAtSec - Math.floor(Date.now() / 1000));
  const email = (user.email || '').trim().toLowerCase();
  const displayName = (user.displayName || '').trim();
  const photo = user.photoURL || '';
  const createdAt = user.metadata?.creationTime || '';
  const updatedAt = user.metadata?.lastSignInTime || createdAt;

  return {
    access_token: token,
    refresh_token: '',
    token_type: 'bearer',
    expires_in: expiresInSec,
    expires_at: expiresAtSec,
    user: {
      id: user.uid,
      aud: 'authenticated',
      role: 'authenticated',
      email,
      email_confirmed_at: user.emailVerified ? createdAt || new Date().toISOString() : undefined,
      app_metadata: { provider: 'google', providers: ['google'] },
      user_metadata: {
        full_name: displayName,
        name: displayName,
        avatar_url: photo,
        picture: photo,
        email,
        email_verified: Boolean(user.emailVerified),
      },
      identities: [],
      created_at: createdAt,
      updated_at: updatedAt,
    },
  };
}

export async function signInWithFirebaseGoogle(
  options?: FirebaseSignInOptions
): Promise<FirebaseSignInResult> {
  const auth = getFirebaseAuthInstance();
  if (!auth) {
    return { ok: false, code: 'UNAUTHENTICATED', message: 'Firebase Auth is not configured.' };
  }
  await waitForAuthReady(auth);

  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });

  let signedInUser: User;
  try {
    const { isNativeAndroidApp } = await import('../utils/nativeApp');
    if (isNativeAndroidApp()) {
      const { FirebaseAuthentication } = await import('@capacitor-firebase/authentication');
      const nativeRes = await FirebaseAuthentication.signInWithGoogle({
        useCredentialManager: true,
      });
      const idToken = nativeRes?.credential?.idToken;
      if (!idToken) {
        return {
          ok: false,
          code: 'NO_ID_TOKEN',
          message: 'Native Google Sign-In did not return an ID token. Please try again.',
        };
      }
      const cred = GoogleAuthProvider.credential(idToken);
      const result = await signInWithCredential(auth, cred);
      signedInUser = result.user;
    } else {
      const result = await signInWithPopup(auth, provider);
      signedInUser = result.user;
    }
  } catch (err: unknown) {
    const errAny = err as { code?: string; message?: string };
    const code = String(errAny?.code || '').trim();
    const rawMsg = String(errAny?.message || '').toLowerCase();
    if (
      code === 'auth/popup-closed-by-user' ||
      code === 'auth/cancelled-popup-request' ||
      rawMsg.includes('cancel')
    ) {
      return {
        ok: false,
        cancelled: true,
        code: 'CANCELLED',
        message: mapFirebaseErrorMessage('auth/popup-closed-by-user', ''),
      };
    }
    if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment') {
      try {
        await signInWithRedirect(auth, provider);
        return { ok: true, redirecting: true };
      } catch (redirErr: unknown) {
        const rCode = String((redirErr as { code?: string })?.code || '');
        return {
          ok: false,
          code: rCode || code,
          message: mapFirebaseErrorMessage(rCode || code, String((redirErr as { message?: string })?.message || '')),
        };
      }
    }
    return {
      ok: false,
      code: code || 'AUTH_ERROR',
      status: code === 'auth/too-many-requests' ? 429 : undefined,
      message: mapFirebaseErrorMessage(code, String(errAny?.message || '')),
    };
  }

  if (!signedInUser.emailVerified) {
    await signOutFirebase();
    return {
      ok: false,
      code: 'EMAIL_NOT_VERIFIED',
      message: 'Please sign in with a verified Google email account.',
    };
  }

  // Assign `role: 'authenticated'` immediately so the very first DB query succeeds with zero 401s.
  // Under a 500-user first-time burst, honors HTTP 429 + Retry-After with live progress ticks.
  const claimOk = await ensureAuthenticatedRoleClaim(signedInUser, options);
  if (!claimOk) {
    const lastErr = claimLastErrorByUid.get(signedInUser.uid);
    if (lastErr?.code === 'CANCELLED' || options?.signal?.aborted) {
      recordGuardEvent({
        severity: 'info',
        type: 'LOGIN_DENIED',
        actor: signedInUser.email,
        source: 'firebase-google',
        detail: 'Sign-in activation cancelled.',
      });
      return {
        ok: false,
        cancelled: true,
        code: 'CANCELLED',
        message: 'Sign-in activation cancelled.',
      };
    }
    if (lastErr?.code === 'CLAIM_RATE_LIMITED') {
      recordGuardEvent({
        severity: 'warning',
        type: 'LOGIN_DENIED',
        actor: signedInUser.email,
        source: 'firebase-google',
        detail: 'CLAIM_RATE_LIMITED (HTTP 429) during burst.',
      });
      return {
        ok: false,
        code: 'CLAIM_RATE_LIMITED',
        status: 429,
        message:
          'High login traffic is still clearing. Please keep this tab open and tap Continue with Google again — your Google login is saved.',
      };
    }
    recordGuardEvent({
      severity: 'warning',
      type: 'LOGIN_DENIED',
      actor: signedInUser.email,
      source: 'firebase-google',
      detail: `CLAIM_ROLE_FAILED (status ${lastErr?.status || 'unknown'}).`,
    });
    return {
      ok: false,
      code: 'CLAIM_ROLE_FAILED',
      status: lastErr?.status,
      message: 'Signed in with Google, but could not activate your access session. Please click Sign In again in a few seconds.',
    };
  }

  recordGuardEvent({
    severity: 'info',
    type: 'LOGIN_SUCCESS',
    actor: signedInUser.email,
    source: 'firebase-google',
    detail: 'Verified Google login completed.',
  });
  return { ok: true, user: signedInUser };
}

/**
 * Completes Apps Script Organizer Email OTP by exchanging a server-issued
 * Firebase Custom Token (minted strictly after `organizer-otp-exchange` verifies
 * the Apps Script OTP session AND live `public.organizer_access` membership).
 */
export async function signInWithFirebaseCustomToken(customToken: string): Promise<FirebaseSignInResult> {
  const auth = getFirebaseAuthInstance();
  if (!auth) {
    return { ok: false, code: 'UNAUTHENTICATED', message: 'Firebase Auth is not configured.' };
  }
  await waitForAuthReady(auth);
  try {
    const result = await signInWithCustomToken(auth, customToken);
    const user = result.user;
    if (!user.emailVerified) {
      await user.reload().catch(() => {});
    }
    // Read claims directly from the fresh ID token returned by signInWithCustomToken
    // (avoids an unnecessary extra force-refresh round-trip of ~300–600 ms).
    const tokenResult = await user.getIdTokenResult(false);
    if (tokenResult.claims?.role !== 'authenticated') {
      const claimOk = await ensureAuthenticatedRoleClaim(user);
      if (!claimOk) {
        return {
          ok: false,
          code: 'CLAIM_ROLE_FAILED',
          message: 'OTP verified, but could not activate your authenticated session. Please try again.',
        };
      }
    }
    recordGuardEvent({
      severity: 'info',
      type: 'LOGIN_SUCCESS',
      actor: user.email,
      source: 'firebase-otp',
      detail: 'Organizer OTP custom-token session established.',
    });
    return { ok: true, user };
  } catch (err: unknown) {
    const errAny = err as { code?: string; message?: string };
    recordGuardEvent({
      severity: 'warning',
      type: 'LOGIN_DENIED',
      source: 'firebase-otp',
      detail: `Custom token sign-in failed (${String(errAny?.code || 'CUSTOM_TOKEN_ERROR')}).`,
    });
    return {
      ok: false,
      code: String(errAny?.code || 'CUSTOM_TOKEN_ERROR'),
      message: String(errAny?.message || 'Could not complete OTP sign-in session.'),
    };
  }
}

export async function checkFirebaseRedirectResult(): Promise<User | null> {
  const auth = getFirebaseAuthInstance();
  if (!auth) return null;
  await waitForAuthReady(auth);
  return lastRedirectUser ?? auth.currentUser ?? null;
}

export async function getValidFirebaseIdToken(forceRefresh = false): Promise<string | null> {
  const auth = getFirebaseAuthInstance();
  if (!auth) return null;
  await waitForAuthReady(auth);
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return null;
  const claimOk = await ensureAuthenticatedRoleClaim(user);
  if (!claimOk) return null;
  return await user.getIdToken(forceRefresh);
}

export async function getFirebaseSupabaseSession(): Promise<SupabaseLikeSession | null> {
  const auth = getFirebaseAuthInstance();
  if (!auth) return null;
  await waitForAuthReady(auth);
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return null;
  const claimOk = await ensureAuthenticatedRoleClaim(user);
  if (!claimOk) return null;
  const tokenResult = await user.getIdTokenResult();
  if (tokenResult.claims?.role !== 'authenticated') return null;
  return toSupabaseLikeSession(user, tokenResult.token, tokenResult.expirationTime);
}

export function getCurrentFirebaseUser(): User | null {
  return getFirebaseAuthInstance()?.currentUser ?? null;
}

export function subscribeFirebaseAuthState(callback: (user: User | null) => void): () => void {
  const auth = getFirebaseAuthInstance();
  if (!auth) return () => {};
  return onIdTokenChanged(auth, callback);
}

export function subscribeFirebaseAsSupabaseAuth(callback: AuthChangeCallback): () => void {
  const auth = getFirebaseAuthInstance();
  if (!auth) return () => {};

  let disposed = false;
  let hasEmittedInitial = false;
  let lastUid: string | null = null;
  let lastToken: string | null = null;

  const unsubscribe = onIdTokenChanged(auth, (fbUser) => {
    void (async () => {
      await waitForAuthReady(auth);
      if (disposed) return;

      if (!fbUser || !fbUser.emailVerified) {
        if (!hasEmittedInitial) {
          hasEmittedInitial = true;
          lastUid = null;
          lastToken = null;
          callback('INITIAL_SESSION', null);
          return;
        }
        if (lastUid !== null) {
          lastUid = null;
          lastToken = null;
          callback('SIGNED_OUT', null);
        }
        return;
      }

      const claimOk = await ensureAuthenticatedRoleClaim(fbUser);
      if (disposed) return;
      if (!claimOk) return;

      const tokenResult = await fbUser.getIdTokenResult();
      if (disposed || tokenResult.claims?.role !== 'authenticated') return;

      const session = toSupabaseLikeSession(fbUser, tokenResult.token, tokenResult.expirationTime);

      if (!hasEmittedInitial) {
        hasEmittedInitial = true;
        lastUid = fbUser.uid;
        lastToken = tokenResult.token;
        callback('INITIAL_SESSION', session);
        callback('SIGNED_IN', session);
        return;
      }

      if (lastUid !== fbUser.uid) {
        lastUid = fbUser.uid;
        lastToken = tokenResult.token;
        callback('SIGNED_IN', session);
        return;
      }

      if (lastToken !== tokenResult.token) {
        lastToken = tokenResult.token;
        callback('TOKEN_REFRESHED', session);
      }
    })();
  });

  return () => {
    disposed = true;
    unsubscribe();
  };
}

export async function signOutFirebase(): Promise<void> {
  const auth = getFirebaseAuthInstance();
  const uid = auth?.currentUser?.uid;
  const email = auth?.currentUser?.email;
  if (uid) {
    claimFailedCooldownUntilByUid.delete(uid);
    claimLastErrorByUid.delete(uid);
  }
  recordGuardEvent({
    severity: 'info',
    type: 'LOGOUT',
    actor: email,
    source: 'firebase',
    detail: 'User signed out and cleared client auth caches.',
  });
  claimFailedCooldownUntilByUid.clear();
  claimLastErrorByUid.clear();
  lastRedirectUser = null;
  try {
    const { isNativeAndroidApp } = await import('../utils/nativeApp');
    if (isNativeAndroidApp()) {
      const { FirebaseAuthentication } = await import('@capacitor-firebase/authentication');
      await FirebaseAuthentication.signOut().catch(() => {});
    }
  } catch {}
  if (!auth) return;
  await signOut(auth);
}
