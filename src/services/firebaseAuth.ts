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
const claimFailedCooldownUntilByUid = new Map<string, number>();
const CLAIM_FAILURE_COOLDOWN_MS = 30_000;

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
 */
export async function ensureAuthenticatedRoleClaim(user: User): Promise<boolean> {
  const tokenResult = await user.getIdTokenResult();
  if (tokenResult.claims?.role === 'authenticated') {
    claimFailedCooldownUntilByUid.delete(user.uid);
    return true;
  }

  const cooldownUntil = claimFailedCooldownUntilByUid.get(user.uid) || 0;
  if (Date.now() < cooldownUntil) return false;

  const existing = claimInFlightByUid.get(user.uid);
  if (existing) return await existing;

  const supabaseUrl = cleanEnv(import.meta.env?.VITE_SUPABASE_URL).replace(/\/+$/, '');
  const supabaseKey = cleanEnv(import.meta.env?.VITE_SUPABASE_PUBLISHABLE_KEY);
  if (!supabaseUrl || !supabaseKey) return false;

  const promise = (async (): Promise<boolean> => {
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const idToken = await user.getIdToken();
        const res = await fetch(`${supabaseUrl}/functions/v1/firebase-claim-role`, {
          method: 'POST',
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
            return true;
          }
          // One extra force refresh in case of brief propagation lag
          await sleepMs(250);
          const refreshed2 = await user.getIdTokenResult(true);
          if (refreshed2.claims?.role === 'authenticated') {
            claimFailedCooldownUntilByUid.delete(user.uid);
            return true;
          }
          return false;
        }
        // Short-circuit permanent auth/account errors (never retry storm)
        if (res.status === 401 || res.status === 403 || res.status === 404) {
          claimFailedCooldownUntilByUid.set(user.uid, Date.now() + CLAIM_FAILURE_COOLDOWN_MS);
          return false;
        }
      } catch {
        // Transient network error — retry below
      }
      if (attempt < maxAttempts) {
        const jitter = Math.floor(Math.random() * 350);
        await sleepMs(attempt === 1 ? 450 + jitter : 1200 + jitter);
      }
    }
    claimFailedCooldownUntilByUid.set(user.uid, Date.now() + CLAIM_FAILURE_COOLDOWN_MS);
    return false;
  })().finally(() => {
    claimInFlightByUid.delete(user.uid);
  });

  claimInFlightByUid.set(user.uid, promise);
  return await promise;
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

export async function signInWithFirebaseGoogle(): Promise<FirebaseSignInResult> {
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

  // Assign `role: 'authenticated'` immediately so the very first DB query succeeds with zero 401s
  const claimOk = await ensureAuthenticatedRoleClaim(signedInUser);
  if (!claimOk) {
    return {
      ok: false,
      code: 'CLAIM_ROLE_FAILED',
      message: 'Signed in with Google, but could not activate your access session. Please click Sign In again in a few seconds.',
    };
  }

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
    return { ok: true, user };
  } catch (err: unknown) {
    const errAny = err as { code?: string; message?: string };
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
  if (uid) {
    claimFailedCooldownUntilByUid.delete(uid);
  }
  claimFailedCooldownUntilByUid.clear();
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
