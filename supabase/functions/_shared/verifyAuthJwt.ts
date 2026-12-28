// Shared Edge Function JWT verifier supporting:
//   1. Native Supabase Auth JWTs (default, instant rollback via `adminClient.auth.getUser`)
//   2. Optional Firebase Third-Party Auth RS256 JWTs (when FIREBASE_PROJECT_ID or FIREBASE_SERVICE_ACCOUNT_JSON is set)
//   3. Optional Amazon Cognito Third-Party Auth RS256 JWTs (when COGNITO_ISSUER_URL is set)
//
// Security invariants:
//   - Strict exact issuer & audience match (never substring matching).
//   - RS256 signature verification via Web Crypto API against cached provider JWKS.
//   - Enforces `exp`, `nbf`, `iat`/`auth_time` sanity, non-empty `sub` (UUID for Cognito,
//     non-empty alphanumeric UID for Firebase), valid `email`, and `email_verified === true`.
//   - Never trusts `role` from token claims to grant admin privileges; callers still
//     query `public.organizer_access` using the verified lowercase `email`.

export interface VerifiedAuthUser {
  id: string;
  email: string;
  name?: string;
  provider: 'supabase' | 'cognito' | 'firebase';
  claims?: Record<string, unknown>;
}

interface JwkEntry {
  kid: string;
  kty: string;
  n: string;
  e: string;
  alg?: string;
}

const FIREBASE_JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

const jwksCache = new Map<string, { keys: JwkEntry[]; fetchedAt: number }>();
const JWKS_TTL_MS = 60 * 60 * 1000; // 1 hour
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FIREBASE_UID_RE = /^[A-Za-z0-9:_-]{1,128}$/;

export function b64UrlToBytes(input: string): Uint8Array {
  const pad = '='.repeat((4 - (input.length % 4)) % 4);
  const b64 = (input + pad).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(b64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export function decodeJwtPart(part: string): Record<string, unknown> | null {
  try {
    const bytes = b64UrlToBytes(part);
    return JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function fetchJwksFromUrl(jwksUrl: string, forceRefresh = false): Promise<JwkEntry[]> {
  const cached = jwksCache.get(jwksUrl);
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < JWKS_TTL_MS) return cached.keys;
  const res = await fetch(jwksUrl);
  if (!res.ok) throw new Error(`JWKS fetch failed: HTTP ${res.status}`);
  const data = (await res.json()) as { keys?: JwkEntry[] };
  const keys = Array.isArray(data.keys) ? data.keys : [];
  jwksCache.set(jwksUrl, { keys, fetchedAt: Date.now() });
  return keys;
}

async function findJwkByKid(jwksUrl: string, kid: string): Promise<JwkEntry | null> {
  const keys = await fetchJwksFromUrl(jwksUrl, false);
  const match = keys.find((k) => k.kid === kid && k.kty === 'RSA');
  if (match) return match;
  // Handle key rotation immediately with one cache refresh
  const refreshed = await fetchJwksFromUrl(jwksUrl, true);
  return refreshed.find((k) => k.kid === kid && k.kty === 'RSA') || null;
}

async function verifyRs256Signature(
  parts: string[],
  jwk: JwkEntry
): Promise<boolean> {
  const key = await crypto.subtle.importKey(
    'jwk',
    { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify']
  );
  const signingInput = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  const signature = b64UrlToBytes(parts[2]);
  return await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, signature, signingInput);
}

export function resolveFirebaseProjectId(explicit?: string): string {
  const direct = String(explicit || '').trim();
  if (direct) return direct;
  try {
    const envId = String(
      (globalThis as { Deno?: { env?: { get: (k: string) => string | undefined } } }).Deno?.env?.get('FIREBASE_PROJECT_ID') || ''
    ).trim();
    if (envId) return envId;
    const saRaw = (globalThis as { Deno?: { env?: { get: (k: string) => string | undefined } } }).Deno?.env?.get('FIREBASE_SERVICE_ACCOUNT_JSON') || '';
    if (saRaw) {
      const parsed = JSON.parse(saRaw) as { project_id?: string };
      if (typeof parsed.project_id === 'string' && parsed.project_id.trim()) {
        return parsed.project_id.trim();
      }
    }
  } catch {}
  return '';
}

export async function verifyFirebaseRs256(
  jwt: string,
  projectId: string,
  jwksUrl = FIREBASE_JWKS_URL
): Promise<VerifiedAuthUser | null> {
  const cleanProject = String(projectId || '').trim();
  if (!cleanProject) return null;

  const parts = jwt.split('.');
  if (parts.length !== 3) return null;
  const header = decodeJwtPart(parts[0]);
  const payload = decodeJwtPart(parts[1]);
  if (!header || !payload) return null;
  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) return null;

  const expectedIssuer = `https://securetoken.google.com/${cleanProject}`;
  if (payload.iss !== expectedIssuer) return null;
  if (payload.aud !== cleanProject) return null;

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) return null;
  if (typeof payload.nbf === 'number' && payload.nbf > nowSec + 30) return null;
  if (typeof payload.iat === 'number' && payload.iat > nowSec + 300) return null;
  if (typeof payload.auth_time === 'number' && payload.auth_time > nowSec + 300) return null;

  const jwk = await findJwkByKid(jwksUrl, header.kid);
  if (!jwk) return null;
  if (!(await verifyRs256Signature(parts, jwk))) return null;

  const sub = String(payload.sub || '').trim();
  const email = String(payload.email || '').trim().toLowerCase();
  const verified = payload.email_verified === true;
  const name = typeof payload.name === 'string' ? payload.name.trim().slice(0, 80) : undefined;

  if (!FIREBASE_UID_RE.test(sub) || !email || !email.includes('@') || !verified) return null;
  return name
    ? { id: sub, email, name, provider: 'firebase', claims: payload }
    : { id: sub, email, provider: 'firebase', claims: payload };
}

async function verifyCognitoRs256(
  jwt: string,
  issuerUrl: string,
  expectedClientId?: string
): Promise<VerifiedAuthUser | null> {
  const parts = jwt.split('.');
  if (parts.length !== 3) return null;
  const header = decodeJwtPart(parts[0]);
  const payload = decodeJwtPart(parts[1]);
  if (!header || !payload) return null;
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') return null;

  const cleanIssuer = issuerUrl.replace(/\/+$/, '');
  if (payload.iss !== cleanIssuer) return null;

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) return null;
  if (typeof payload.nbf === 'number' && payload.nbf > nowSec + 30) return null;

  const tokenUse = String(payload.token_use || '');
  if (tokenUse !== 'access' && tokenUse !== 'id') return null;

  if (expectedClientId) {
    const claimClient = tokenUse === 'access' ? String(payload.client_id || '') : String(payload.aud || '');
    if (claimClient !== expectedClientId) return null;
  }

  const jwk = await findJwkByKid(`${cleanIssuer}/.well-known/jwks.json`, header.kid);
  if (!jwk) return null;
  if (!(await verifyRs256Signature(parts, jwk))) return null;

  const sub = String(payload.sub || '');
  const email = String(payload.email || '').trim().toLowerCase();
  const verified = payload.email_verified === true || String(payload.email_verified || '').toLowerCase() === 'true';
  const name = typeof payload.name === 'string' ? payload.name.trim().slice(0, 80) : undefined;

  if (!UUID_RE.test(sub) || !email || !verified) return null;
  return name ? { id: sub, email, name, provider: 'cognito' } : { id: sub, email, provider: 'cognito' };
}

export async function verifyBearerJwt(
  jwt: string,
  adminClient: { auth: { getUser: (token: string) => Promise<{ data: { user: { id: string; email?: string | null; user_metadata?: Record<string, unknown> } | null }; error: unknown }> } },
  options?: { cognitoIssuerUrl?: string; cognitoClientId?: string; firebaseProjectId?: string; firebaseJwksUrl?: string }
): Promise<VerifiedAuthUser | null> {
  if (!jwt) return null;

  const parts = jwt.split('.');
  const payload = parts.length === 3 ? decodeJwtPart(parts[1]) : null;

  // 1. Firebase Third-Party Auth path (explicitly configured project ID or derived from service account secret)
  const fbProject = resolveFirebaseProjectId(options?.firebaseProjectId);
  if (fbProject && payload && payload.iss === `https://securetoken.google.com/${fbProject}`) {
    return await verifyFirebaseRs256(jwt, fbProject, options?.firebaseJwksUrl);
  }

  // 2. Amazon Cognito Third-Party Auth path
  const issuer = String(options?.cognitoIssuerUrl || '').trim().replace(/\/+$/, '');
  if (issuer && payload && payload.iss === issuer) {
    return await verifyCognitoRs256(jwt, issuer, options?.cognitoClientId?.trim() || undefined);
  }

  // 3. Default / rollback path: native Supabase Auth verification
  const { data, error } = await adminClient.auth.getUser(jwt);
  if (error || !data?.user?.id || !data.user.email) return null;
  const meta = data.user.user_metadata;
  const rawName = String(meta?.full_name || meta?.name || '').trim().slice(0, 80) || undefined;
  const cleanEmail = String(data.user.email).trim().toLowerCase();
  return rawName
    ? { id: data.user.id, email: cleanEmail, name: rawName, provider: 'supabase' }
    : { id: data.user.id, email: cleanEmail, provider: 'supabase' };
}
