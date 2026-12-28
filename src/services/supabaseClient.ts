/// <reference types="vite/client" />
import { createClient, SupabaseClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const supabasePublishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined;
const authProvider = String(import.meta.env.VITE_AUTH_PROVIDER || 'supabase').toLowerCase();
const isCognitoProvider =
  authProvider === 'cognito' &&
  Boolean(import.meta.env.VITE_COGNITO_DOMAIN) &&
  Boolean(import.meta.env.VITE_COGNITO_CLIENT_ID) &&
  Boolean(import.meta.env.VITE_COGNITO_ISSUER);
const isFirebaseProvider =
  authProvider === 'firebase' &&
  Boolean(import.meta.env.VITE_FIREBASE_API_KEY) &&
  Boolean(import.meta.env.VITE_FIREBASE_AUTH_DOMAIN) &&
  Boolean(import.meta.env.VITE_FIREBASE_PROJECT_ID) &&
  Boolean(import.meta.env.VITE_FIREBASE_APP_ID);

export const isSupabaseConfigured = Boolean(supabaseUrl && supabasePublishableKey);
export const activeAuthProvider: 'supabase' | 'cognito' | 'firebase' = isFirebaseProvider
  ? 'firebase'
  : isCognitoProvider
    ? 'cognito'
    : 'supabase';

function wrapThirdPartyAuthProxy(client: SupabaseClient): SupabaseClient {
  const noopAuth = {
    getSession: async () => ({ data: { session: null }, error: null }),
    getUser: async () => ({ data: { user: null }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    signOut: async () => ({ error: null }),
    signInWithOAuth: async () => {
      if (isFirebaseProvider) {
        const { signInWithFirebaseGoogle } = await import('./firebaseAuth');
        await signInWithFirebaseGoogle();
        return { data: { provider: 'google', url: '' }, error: null };
      }
      return { data: null, error: { message: 'OAuth not supported in this mode' } };
    },
  };
  return new Proxy(client, {
    get(target, prop, receiver) {
      if (prop === 'auth') return noopAuth;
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
        })
      )
    : isCognitoProvider
      ? wrapThirdPartyAuthProxy(
          createClient(supabaseUrl!, supabasePublishableKey!, {
            accessToken: async () => {
              const { getValidCognitoAccessToken } = await import('./cognitoAuth');
              return (await getValidCognitoAccessToken()) ?? null;
            },
          })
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
