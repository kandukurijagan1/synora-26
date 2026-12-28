// Shared Edge Function JWT verifier supporting BOTH:
//   1. Native Supabase Auth JWTs (default, instant rollback via `adminClient.auth.getUser`)
//   2. Optional Amazon Cognito Third-Party Auth RS256 JWTs (ONLY when COGNITO_ISSUER_URL is set)
//
// Security invariants:
//   - Strict exact issuer match (never substring matching).
//   - RS256 signature verification via Web Crypto API against cached Cognito JWKS.
//   - Enforces `exp`, `nbf`, `sub` (UUID format), `email`, and `email_verified === true`.
//   - Never trusts `role` from token claims to grant admin privileges; callers still
//     query `public.organizer_access` using the verified lowercase `email`.

export interface VerifiedAuthUser {
  id: string;
  email: string;
  name?: string;
  provider: 'supabase' | 'cognito';
}

interface JwkEntry {
  kid: string;
  kty: string;
  n: string;
  e: string;
  alg?: string;
}

const jwksCache = new Map<string, { keys: JwkEntry[]; fetchedAt: number }>();
const JWKS_TTL_MS = 60 * 60 * 1000; // 1 hour
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function b64UrlToBytes(input: string): Uint8Array {
  const pad = '='.repeat((4 - (input.length % 4)) % 4);
  const b64 = (input + pad).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(b64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function decodeJwtPart(part: string): Record<string, unknown> | null {
  try {
    const bytes = b64UrlToBytes(part);
    return JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function fetchJwks(issuerUrl: string): Promise<JwkEntry[]> {
  const cached = jwksCache.get(issuerUrl);
  if (cached && Date.now() - cached.fetchedAt < JWKS_TTL_MS) return cached.keys;
  const res = await fetch(`${issuerUrl.replace(/\/+$/, '')}/.well-known/jwks.json`);
  if (!res.ok) throw new Error(`JWKS fetch failed: HTTP ${res.status}`);
  const data = (await res.json()) as { keys?: JwkEntry[] };
  const keys = Array.isArray(data.keys) ? data.keys : [];
  jwksCache.set(issuerUrl, { keys, fetchedAt: Date.now() });
  return keys;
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

  const keys = await fetchJwks(cleanIssuer);
  const jwk = keys.find((k) => k.kid === header.kid && k.kty === 'RSA');
  if (!jwk) return null;

  const key = await crypto.subtle.importKey(
    'jwk',
    { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify']
  );

  const signingInput = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  const signature = b64UrlToBytes(parts[2]);
  const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, signature, signingInput);
  if (!valid) return null;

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
  options?: { cognitoIssuerUrl?: string; cognitoClientId?: string }
): Promise<VerifiedAuthUser | null> {
  if (!jwt) return null;

  const issuer = String(options?.cognitoIssuerUrl || '').trim().replace(/\/+$/, '');
  if (issuer) {
    const parts = jwt.split('.');
    const payload = parts.length === 3 ? decodeJwtPart(parts[1]) : null;
    if (payload && payload.iss === issuer) {
      return await verifyCognitoRs256(jwt, issuer, options?.cognitoClientId?.trim() || undefined);
    }
  }

  // Default / rollback path: native Supabase Auth verification
  const { data, error } = await adminClient.auth.getUser(jwt);
  if (error || !data?.user?.id || !data.user.email) return null;
  const meta = data.user.user_metadata;
  const rawName = String(meta?.full_name || meta?.name || '').trim().slice(0, 80) || undefined;
  const cleanEmail = String(data.user.email).trim().toLowerCase();
  return rawName
    ? { id: data.user.id, email: cleanEmail, name: rawName, provider: 'supabase' }
    : { id: data.user.id, email: cleanEmail, provider: 'supabase' };
}
