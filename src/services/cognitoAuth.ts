/// <reference types="vite/client" />
/**
 * Optional Amazon Cognito Essentials OAuth 2.0 + PKCE (S256) Client Adapter
 *
 * Activated ONLY when:
 *   VITE_AUTH_PROVIDER=cognito
 *   VITE_COGNITO_DOMAIN=https://<prefix>.auth.ap-south-1.amazoncognito.com
 *   VITE_COGNITO_CLIENT_ID=<public_app_client_id>
 *   VITE_COGNITO_ISSUER=https://cognito-idp.ap-south-1.amazonaws.com/<pool_id>
 *
 * Security guarantees:
 *   - Authorization Code Flow with PKCE (SHA-256 S256 challenge).
 *   - CSPRNG `state` parameter verified verbatim on callback (CSRF protection).
 *   - Single-use `code` replay guard.
 *   - Defense-in-depth client check that `email_verified === true` AND `iss` matches
 *     `VITE_COGNITO_ISSUER` (authoritative enforcement lives in Cognito Pre-Token
 *     Generation Lambda V2 + PostgreSQL `public.auth_email_is_verified()`).
 *   - Zero AWS Amplify bloat (~4 KB pure Web Crypto API + fetch).
 *   - Instant rollback: unset `VITE_AUTH_PROVIDER` (or set to `'supabase'`).
 */

export interface CognitoSession {
  accessToken: string;
  idToken?: string;
  refreshToken?: string;
  expiresAtMs: number;
  sub: string;
  email: string;
  name?: string;
}

export interface CognitoConfig {
  domain: string;
  clientId: string;
  issuer: string;
  redirectUri: string;
}

const SESSION_KEY = 'synora_cognito_session_v1';
const PKCE_VERIFIER_KEY = 'synora_cognito_pkce_verifier';
const OAUTH_STATE_KEY = 'synora_cognito_oauth_state';
const CONSUMED_CODE_KEY = 'synora_cognito_last_code';

export const isCognitoAuthEnabled =
  String(import.meta.env?.VITE_AUTH_PROVIDER || '').toLowerCase() === 'cognito' &&
  Boolean(import.meta.env?.VITE_COGNITO_DOMAIN) &&
  Boolean(import.meta.env?.VITE_COGNITO_CLIENT_ID) &&
  Boolean(import.meta.env?.VITE_COGNITO_ISSUER);

export function getCognitoConfigFromEnv(): CognitoConfig | null {
  const domain = String(import.meta.env?.VITE_COGNITO_DOMAIN || '').trim().replace(/\/+$/, '');
  const clientId = String(import.meta.env?.VITE_COGNITO_CLIENT_ID || '').trim();
  const issuer = String(import.meta.env?.VITE_COGNITO_ISSUER || '').trim().replace(/\/+$/, '');
  if (!domain || !clientId || !issuer) return null;
  const redirectUri =
    typeof window !== 'undefined' ? `${window.location.origin}/#team` : 'https://synorahackathon.netlify.app/#team';
  return { domain, clientId, issuer, redirectUri };
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomUrlSafe(byteLength = 32): string {
  const buf = new Uint8Array(byteLength);
  crypto.getRandomValues(buf);
  return bytesToBase64Url(buf);
}

export async function createPkcePair(): Promise<{ verifier: string; challenge: string }> {
  const verifier = randomUrlSafe(48);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return { verifier, challenge: bytesToBase64Url(new Uint8Array(digest)) };
}

export function decodeJwtPayloadUnsafe(jwt: string): Record<string, unknown> | null {
  try {
    const parts = jwt.split('.');
    if (parts.length !== 3) return null;
    const pad = '='.repeat((4 - (parts[1].length % 4)) % 4);
    const b64 = (parts[1] + pad).replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(b64)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function validateCognitoTokenClaims(
  jwt: string,
  expectedIssuer: string,
  expectedClientId?: string
): { ok: true; sub: string; email: string; name?: string; expMs: number } | { ok: false; code: string; message: string } {
  const payload = decodeJwtPayloadUnsafe(jwt);
  if (!payload) return { ok: false, code: 'MALFORMED_TOKEN', message: 'Malformed authentication token.' };
  const cleanIssuer = expectedIssuer.replace(/\/+$/, '');
  if (payload.iss !== cleanIssuer) {
    return { ok: false, code: 'ISSUER_MISMATCH', message: 'Authentication issuer mismatch.' };
  }
  const tokenUse = String(payload.token_use || '');
  if (tokenUse !== 'access' && tokenUse !== 'id') {
    return { ok: false, code: 'INVALID_TOKEN_USE', message: 'Invalid token type.' };
  }
  if (expectedClientId) {
    const claimClient = tokenUse === 'access' ? String(payload.client_id || '') : String(payload.aud || '');
    if (claimClient !== expectedClientId) {
      return { ok: false, code: 'CLIENT_MISMATCH', message: 'Authentication client mismatch.' };
    }
  }
  const verified = payload.email_verified === true || String(payload.email_verified || '').toLowerCase() === 'true';
  const email = String(payload.email || '').trim().toLowerCase();
  const sub = String(payload.sub || '');
  if (!sub || !email || !verified) {
    return { ok: false, code: 'EMAIL_NOT_VERIFIED', message: 'Verified Google email address is required.' };
  }
  const expSec = Number(payload.exp || 0);
  if (!Number.isFinite(expSec) || expSec * 1000 <= Date.now()) {
    return { ok: false, code: 'TOKEN_EXPIRED', message: 'Session expired. Please sign in again.' };
  }
  return {
    ok: true,
    sub,
    email,
    name: typeof payload.name === 'string' ? payload.name : undefined,
    expMs: expSec * 1000,
  };
}

export async function startCognitoGoogleOAuth(cfg = getCognitoConfigFromEnv()): Promise<string> {
  if (!cfg) throw new Error('Cognito is not configured.');
  const { verifier, challenge } = await createPkcePair();
  const state = randomUrlSafe(24);
  sessionStorage.setItem(PKCE_VERIFIER_KEY, verifier);
  sessionStorage.setItem(OAUTH_STATE_KEY, state);

  const params = new URLSearchParams({
    response_type: 'code',
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    scope: 'openid email profile',
    identity_provider: 'Google',
    state,
    code_challenge_method: 'S256',
    code_challenge: challenge,
  });
  const url = `${cfg.domain}/oauth2/authorize?${params.toString()}`;
  if (typeof window !== 'undefined') window.location.assign(url);
  return url;
}

export async function completeCognitoOAuthCallback(
  callbackUrl: string,
  cfg = getCognitoConfigFromEnv(),
  fetchImpl: typeof fetch = fetch
): Promise<{ ok: true; session: CognitoSession } | { ok: false; code: string; message: string }> {
  if (!cfg) return { ok: false, code: 'NOT_CONFIGURED', message: 'Cognito is not configured.' };
  const parsed = new URL(callbackUrl);
  const errParam = parsed.searchParams.get('error');
  if (errParam) {
    return { ok: false, code: errParam.toUpperCase(), message: parsed.searchParams.get('error_description') || 'Google sign-in was cancelled or denied.' };
  }
  const code = parsed.searchParams.get('code') || '';
  const state = parsed.searchParams.get('state') || '';
  if (!code || !state) return { ok: false, code: 'MISSING_PARAMS', message: 'Missing OAuth authorization code or state.' };

  if (sessionStorage.getItem(CONSUMED_CODE_KEY) === code) {
    return { ok: false, code: 'CODE_ALREADY_USED', message: 'Authorization code was already processed. Please sign in again.' };
  }
  const expectedState = sessionStorage.getItem(OAUTH_STATE_KEY) || '';
  const verifier = sessionStorage.getItem(PKCE_VERIFIER_KEY) || '';
  if (!expectedState || state !== expectedState || !verifier) {
    return { ok: false, code: 'STATE_MISMATCH', message: 'Security check failed (OAuth state mismatch). Please restart sign-in.' };
  }

  sessionStorage.setItem(CONSUMED_CODE_KEY, code);
  sessionStorage.removeItem(OAUTH_STATE_KEY);
  sessionStorage.removeItem(PKCE_VERIFIER_KEY);

  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: cfg.clientId,
    code,
    redirect_uri: cfg.redirectUri,
    code_verifier: verifier,
  });
  const res = await fetchImpl(`${cfg.domain}/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  if (!res.ok) {
    return {
      ok: false,
      code: res.status === 429 ? 'RATE_LIMITED' : `HTTP_${res.status}`,
      message: res.status === 429 ? 'High login traffic detected. Please wait and retry.' : 'Could not complete Cognito token exchange.',
    };
  }
  const json = (await res.json()) as { access_token?: string; id_token?: string; refresh_token?: string; expires_in?: number };
  if (!json.access_token) return { ok: false, code: 'NO_TOKEN', message: 'Token exchange returned no access token.' };

  const validated = validateCognitoTokenClaims(json.access_token, cfg.issuer, cfg.clientId);
  if (!validated.ok) return validated;

  const session: CognitoSession = {
    accessToken: json.access_token,
    idToken: json.id_token,
    refreshToken: json.refresh_token,
    expiresAtMs: validated.expMs,
    sub: validated.sub,
    email: validated.email,
    name: validated.name,
  };
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  return { ok: true, session };
}

export function getStoredCognitoSession(): CognitoSession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CognitoSession;
    if (!parsed?.accessToken || !parsed?.sub || !parsed?.email) return null;
    return parsed;
  } catch {
    return null;
  }
}

let inFlightRefresh: Promise<string | null> | null = null;

function emitSessionRefreshNeeded(reason: string): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('synora-session-refresh-needed', { detail: { reason } }));
  }
}

export async function getValidCognitoAccessToken(
  cfg = getCognitoConfigFromEnv(),
  fetchImpl: typeof fetch = fetch,
  options?: { maxRetries?: number; baseDelayMs?: number }
): Promise<string | null> {
  const session = getStoredCognitoSession();
  if (!session) return null;
  // Refresh 90s before expiry (single-flight prevents concurrent refresh storms!)
  if (session.expiresAtMs - Date.now() > 90_000) return session.accessToken;
  if (!session.refreshToken || !cfg) {
    emitSessionRefreshNeeded('Session expired. Please sign in again.');
    return null;
  }
  if (inFlightRefresh) return inFlightRefresh;

  const maxRetries = Math.min(4, Math.max(1, options?.maxRetries ?? 3));
  const baseDelayMs = Math.max(50, options?.baseDelayMs ?? 600);

  inFlightRefresh = (async () => {
    try {
      const body = new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: cfg.clientId,
        refresh_token: session.refreshToken!,
      });
      for (let attempt = 1; attempt <= maxRetries; attempt++) {
        let res: Response;
        try {
          res = await fetchImpl(`${cfg.domain}/oauth2/token`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: body.toString(),
          });
        } catch {
          // Transient network drop — bounded exponential backoff + jitter (never loses refresh_token!)
          if (attempt < maxRetries) {
            const jitter = Math.floor(Math.random() * 250);
            await new Promise((r) => setTimeout(r, Math.min(10_000, baseDelayMs * 2 ** (attempt - 1) + jitter)));
            continue;
          }
          emitSessionRefreshNeeded('Network interrupted while refreshing your session. Reconnect and try again.');
          return session.expiresAtMs > Date.now() ? session.accessToken : null;
        }

        if (res.status === 429 || res.status >= 500) {
          if (attempt < maxRetries) {
            const retryAfterSec = Number(res.headers?.get?.('retry-after') || 0);
            const waitMs =
              retryAfterSec > 0 && Number.isFinite(retryAfterSec)
                ? Math.min(10_000, retryAfterSec * 1000)
                : Math.min(10_000, baseDelayMs * 2 ** (attempt - 1) + Math.floor(Math.random() * 250));
            await new Promise((r) => setTimeout(r, waitMs));
            continue;
          }
          emitSessionRefreshNeeded('High auth traffic while refreshing session. Please retry shortly.');
          return session.expiresAtMs > Date.now() ? session.accessToken : null;
        }

        if (!res.ok) {
          // Permanent rejection (400 invalid_grant / revoked / expired refresh token) — NEVER retry!
          clearCognitoSession(cfg, false);
          emitSessionRefreshNeeded('Your session expired or was revoked. Please sign in again.');
          return null;
        }

        const json = (await res.json()) as { access_token?: string; id_token?: string; refresh_token?: string };
        if (!json.access_token) return null;
        const validated = validateCognitoTokenClaims(json.access_token, cfg.issuer, cfg.clientId);
        if (!validated.ok) return null;
        const next: CognitoSession = {
          ...session,
          accessToken: json.access_token,
          idToken: json.id_token || session.idToken,
          refreshToken: json.refresh_token || session.refreshToken,
          expiresAtMs: validated.expMs,
        };
        localStorage.setItem(SESSION_KEY, JSON.stringify(next));
        return next.accessToken;
      }
      return null;
    } finally {
      inFlightRefresh = null;
    }
  })();
  return inFlightRefresh;
}

export function clearCognitoSession(cfg = getCognitoConfigFromEnv(), redirectHostedLogout = false): void {
  localStorage.removeItem(SESSION_KEY);
  sessionStorage.removeItem(PKCE_VERIFIER_KEY);
  sessionStorage.removeItem(OAUTH_STATE_KEY);
  sessionStorage.removeItem(CONSUMED_CODE_KEY);
  if (redirectHostedLogout && cfg && typeof window !== 'undefined') {
    const logoutUrl = `${cfg.domain}/logout?client_id=${encodeURIComponent(cfg.clientId)}&logout_uri=${encodeURIComponent(window.location.origin + '/')}`;
    window.location.assign(logoutUrl);
  }
}
