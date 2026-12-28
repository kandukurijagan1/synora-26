/// <reference types="vite/client" />
/**
 * Optional Firebase Authentication (Google Sign-In) Adapter
 *
 * Activated ONLY when:
 *   VITE_AUTH_PROVIDER=firebase
 *   VITE_FIREBASE_API_KEY=...
 *   VITE_FIREBASE_AUTH_DOMAIN=...
 *   VITE_FIREBASE_PROJECT_ID=...
 *   VITE_FIREBASE_APP_ID=...
 *
 * Instant rollback: unset `VITE_AUTH_PROVIDER` (or set to `'supabase'`).
 */

import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  onAuthStateChanged,
  signOut,
  type Auth,
  type User,
} from 'firebase/auth';

export const isFirebaseAuthEnabled =
  String(import.meta.env?.VITE_AUTH_PROVIDER || '').toLowerCase() === 'firebase' &&
  Boolean(import.meta.env?.VITE_FIREBASE_API_KEY) &&
  Boolean(import.meta.env?.VITE_FIREBASE_AUTH_DOMAIN) &&
  Boolean(import.meta.env?.VITE_FIREBASE_PROJECT_ID) &&
  Boolean(import.meta.env?.VITE_FIREBASE_APP_ID);

let cachedApp: FirebaseApp | null = null;
let cachedAuth: Auth | null = null;

function getFirebaseAuthInstance(): Auth | null {
  if (!isFirebaseAuthEnabled) return null;
  if (cachedAuth) return cachedAuth;

  const config = {
    apiKey: String(import.meta.env.VITE_FIREBASE_API_KEY),
    authDomain: String(import.meta.env.VITE_FIREBASE_AUTH_DOMAIN),
    projectId: String(import.meta.env.VITE_FIREBASE_PROJECT_ID),
    appId: String(import.meta.env.VITE_FIREBASE_APP_ID),
  };

  cachedApp = getApps().length > 0 ? getApps()[0] : initializeApp(config);
  cachedAuth = getAuth(cachedApp);
  return cachedAuth;
}

export async function signInWithFirebaseGoogle(): Promise<User | null> {
  const auth = getFirebaseAuthInstance();
  if (!auth) throw new Error('Firebase Auth is not configured.');

  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });

  try {
    const result = await signInWithPopup(auth, provider);
    return result.user;
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code || '';
    // Fallback to redirect if popup is blocked or unsupported (e.g. mobile WebView)
    if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment') {
      await signInWithRedirect(auth, provider);
      return null;
    }
    throw err;
  }
}

export async function checkFirebaseRedirectResult(): Promise<User | null> {
  const auth = getFirebaseAuthInstance();
  if (!auth) return null;
  const result = await getRedirectResult(auth);
  return result?.user ?? null;
}

export async function getValidFirebaseIdToken(forceRefresh = false): Promise<string | null> {
  const auth = getFirebaseAuthInstance();
  if (!auth) return null;
  const user = auth.currentUser;
  if (!user) return null;
  return await user.getIdToken(forceRefresh);
}

export function getCurrentFirebaseUser(): User | null {
  return getFirebaseAuthInstance()?.currentUser ?? null;
}

export function subscribeFirebaseAuthState(callback: (user: User | null) => void): () => void {
  const auth = getFirebaseAuthInstance();
  if (!auth) return () => {};
  return onAuthStateChanged(auth, callback);
}

export async function signOutFirebase(): Promise<void> {
  const auth = getFirebaseAuthInstance();
  if (!auth) return;
  await signOut(auth);
}
