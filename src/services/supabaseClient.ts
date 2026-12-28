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

export const isSupabaseConfigured = Boolean(supabaseUrl && supabasePublishableKey);
export const activeAuthProvider: 'supabase' | 'cognito' = isCognitoProvider ? 'cognito' : 'supabase';

// Default mode ('supabase') is 100% unchanged; optional 'cognito' mode routes JWTs
// through Supabase Third-Party Auth via lazy-loaded `cognitoAuth.ts` (zero bundle bloat
// on default production builds, instant 1-env-var rollback to native Supabase Auth).
export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? isCognitoProvider
    ? createClient(supabaseUrl!, supabasePublishableKey!, {
        accessToken: async () => {
          const { getValidCognitoAccessToken } = await import('./cognitoAuth');
          return (await getValidCognitoAccessToken()) ?? null;
        },
      })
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
