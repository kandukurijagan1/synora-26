/// <reference types="vite/client" />
import { createClient, SupabaseClient } from '@supabase/supabase-js';

const cleanEnv = (v: unknown): string => String(v ?? '').trim();

const supabaseUrl = cleanEnv(import.meta.env.VITE_SUPABASE_URL) || undefined;
const supabasePublishableKey = cleanEnv(import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY) || undefined;
const authProvider = cleanEnv(import.meta.env.VITE_AUTH_PROVIDER || 'supabase').toLowerCase();

const isCognitoProvider =
  authProvider === 'cognito' &&
  Boolean(cleanEnv(import.meta.env.VITE_COGNITO_DOMAIN)) &&
  Boolean(cleanEnv(import.meta.env.VITE_COGNITO_CLIENT_ID)) &&
  Boolean(cleanEnv(import.meta.env.VITE_COGNITO_ISSUER));

const isFirebaseProvider =
  authProvider === 'firebase' &&
  Boolean(cleanEnv(import.meta.env.VITE_FIREBASE_API_KEY)) &&
  Boolean(cleanEnv(import.meta.env.VITE_FIREBASE_AUTH_DOMAIN)) &&
  Boolean(cleanEnv(import.meta.env.VITE_FIREBASE_PROJECT_ID)) &&
  Boolean(cleanEnv(import.meta.env.VITE_FIREBASE_APP_ID));

export const isSupabaseConfigured = Boolean(supabaseUrl && supabasePublishableKey);
export const activeAuthProvider: 'supabase' | 'cognito' | 'firebase' = isFirebaseProvider
  ? 'firebase'
  : isCognitoProvider
    ? 'cognito'
    : 'supabase';

/**
 * Wraps a SupabaseClient configured with `accessToken` so that `supabase.auth.*`
 * calls do not throw `@supabase/supabase-js: accessing supabase.auth.getSession is not possible`.
 * In Firebase mode, delegates cleanly to the real Firebase-backed session shim so ALL
 * existing call sites (Registration, Team Portal, Organizer Desk, Digital Pass, Edge Functions)
 * receive real sessions, real auth-state events, real OAuth popup login, and real sign-out.
 */
function wrapThirdPartyAuthProxy(
  client: SupabaseClient,
  mode: 'firebase' | 'cognito'
): SupabaseClient {
  const authShim =
    mode === 'firebase'
      ? {
          getSession: async () => {
            const { getFirebaseSupabaseSession } = await import('./firebaseAuth');
            const session = await getFirebaseSupabaseSession();
            return { data: { session }, error: null };
          },
          getUser: async () => {
            const { getFirebaseSupabaseSession } = await import('./firebaseAuth');
            const session = await getFirebaseSupabaseSession();
            return { data: { user: session?.user ?? null }, error: null };
          },
          refreshSession: async () => {
            const { getValidFirebaseIdToken, getFirebaseSupabaseSession } = await import('./firebaseAuth');
            await getValidFirebaseIdToken(true);
            const session = await getFirebaseSupabaseSession();
            return { data: { session, user: session?.user ?? null }, error: null };
          },
          onAuthStateChange: (cb: (event: string, session: unknown) => void) => {
            let active = true;
            let unsub: (() => void) | null = null;
            void import('./firebaseAuth').then(({ subscribeFirebaseAsSupabaseAuth }) => {
              if (!active) return;
              unsub = subscribeFirebaseAsSupabaseAuth(cb);
            });
            return {
              data: {
                subscription: {
                  unsubscribe: () => {
                    active = false;
                    unsub?.();
                  },
                },
              },
            };
          },
          signInWithOAuth: async () => {
            const { signInWithFirebaseGoogle } = await import('./firebaseAuth');
            const res = await signInWithFirebaseGoogle();
            if (!res.ok) {
              return {
                data: { provider: 'google', url: '' },
                error: { code: res.code, status: res.status, message: res.message || 'Google sign-in failed.' },
              };
            }
            return { data: { provider: 'google', url: '' }, error: null };
          },
          signOut: async () => {
            const { signOutFirebase } = await import('./firebaseAuth');
            await signOutFirebase();
            return { error: null };
          },
          exchangeCodeForSession: async () => ({
            data: { session: null, user: null },
            error: { message: 'PKCE code exchange is handled directly by Firebase Auth.' },
          }),
        }
      : {
          getSession: async () => ({ data: { session: null }, error: null }),
          getUser: async () => ({ data: { user: null }, error: null }),
          onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
          signOut: async () => ({ error: null }),
          signInWithOAuth: async () => ({ data: { provider: 'google', url: '' }, error: { message: 'OAuth is handled by Cognito adapter.' } }),
        };

  return new Proxy(client, {
    get(target, prop, receiver) {
      if (prop === 'auth') return authShim;
      const val = Reflect.get(target, prop, receiver);
      return typeof val === 'function' ? val.bind(target) : val;
    },
  });
}

// Default mode ('supabase') is 100% unchanged; optional 'firebase' / 'cognito' modes route JWTs
// through Supabase Third-Party Auth via lazy-loaded adapters (zero bundle bloat on default builds).
export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? isFirebaseProvider
    ? wrapThirdPartyAuthProxy(
        createClient(supabaseUrl!, supabasePublishableKey!, {
          accessToken: async () => {
            const { getValidFirebaseIdToken } = await import('./firebaseAuth');
            return (await getValidFirebaseIdToken()) ?? null;
          },
        }),
        'firebase'
      )
    : isCognitoProvider
      ? wrapThirdPartyAuthProxy(
          createClient(supabaseUrl!, supabasePublishableKey!, {
            accessToken: async () => {
              const { getValidCognitoAccessToken } = await import('./cognitoAuth');
              return (await getValidCognitoAccessToken()) ?? null;
            },
          }),
          'cognito'
        )
      : createClient(supabaseUrl!, supabasePublishableKey!, {
          auth: {
            // PKCE prevents access tokens from ever appearing in the browser URL hash
            flowType: 'pkce',
            detectSessionInUrl: true,
            persistSession: true,
            autoRefreshToken: true,
          },
        })
  : null;
