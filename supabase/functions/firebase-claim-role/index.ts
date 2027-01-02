import { serve } from 'https://deno.land/std@0.224.0/http/server.ts';
import { verifyFirebaseRs256 } from '../_shared/verifyAuthJwt.ts';
import { guardJsonResponse, recordSecurityAlertRest } from '../_shared/securityGuard.ts';

function buildAllowedOrigins(): Set<string> {
  const set = new Set<string>([
    'https://synorahackathon.netlify.app',
    'https://kandukurijagan1.github.io',
    'https://localhost',
    'capacitor://localhost',
  ]);
  const configured = String(Deno.env.get('ALLOWED_ORIGIN') || '');
  for (const raw of configured.split(',')) {
    const clean = raw.trim().replace(/\/+$/, '');
    if (clean && clean !== '*') set.add(clean);
  }
  return set;
}

const ALLOWED_ORIGINS = buildAllowedOrigins();

function isOriginAllowed(origin: string): boolean {
  if (!origin) return false;
  const clean = origin.replace(/\/+$/, '');
  if (ALLOWED_ORIGINS.has(clean)) return true;
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(clean)) return true;
  return false;
}

function getCorsHeaders(req: Request): Record<string, string> {
  const origin = (req.headers.get('origin') || '').trim();
  const allowed = isOriginAllowed(origin) ? origin : 'https://synorahackathon.netlify.app';
  return {
    'Access-Control-Allow-Origin': allowed,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Expose-Headers': 'Retry-After',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  };
}

// Per-isolate pacing for Google Identity Toolkit `accounts:update` (project cap: 10 req/s)
// Keeps a single warm isolate safely under the cap and spreads bursts via HTTP 429 + Retry-After.
const UPDATE_MIN_INTERVAL_MS = 120; // ~8.3 req/s max per isolate
const MAX_IN_ISOLATE_QUEUE_WAIT_MS = 1800;
let nextUpdateSlotMs = 0;
let lastQuotaExceededAtMs = 0;

function isIdentityToolkitQuotaError(status: number, errMessage = ''): boolean {
  if (status === 429 || status === 503) return true;
  const upper = errMessage.toUpperCase();
  return (
    upper.includes('QUOTA_EXCEEDED') ||
    upper.includes('RESOURCE_EXHAUSTED') ||
    upper.includes('TOO_MANY_ATTEMPTS') ||
    upper.includes('RATE_LIMIT')
  );
}

function computeSpreadRetryAfterSec(): number {
  const recentlySaturated = Date.now() - lastQuotaExceededAtMs < 15_000;
  if (recentlySaturated) {
    // Decorrelated spread across 6..48s so 500 simultaneous new users pace smoothly at ~10 req/s
    return 6 + Math.floor(Math.random() * 43);
  }
  return 3 + Math.floor(Math.random() * 10);
}

function reserveUpdateSlot(): number | null {
  const now = Date.now();
  const slot = Math.max(now, nextUpdateSlotMs);
  const waitMs = slot - now;
  if (waitMs > MAX_IN_ISOLATE_QUEUE_WAIT_MS) {
    return null;
  }
  nextUpdateSlotMs = slot + UPDATE_MIN_INTERVAL_MS;
  return waitMs;
}

async function sleepMs(ms: number): Promise<void> {
  if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
}

function bytesToB64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// Coalesce bot-blocked alerts via shared guard (max 1 DB row per 60s per isolate)
async function recordBotBlockedAlert(email: string, uid: string): Promise<void> {
  const supabaseUrl = String(Deno.env.get('SUPABASE_URL') || '').trim().replace(/\/+$/, '');
  const serviceKey = String(Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '').trim();
  await recordSecurityAlertRest(supabaseUrl, serviceKey, {
    severity: 'warning',
    category: 'bot_login_blocked',
    actorEmail: email,
    actorRole: 'unregistered',
    targetType: 'firebase_claim_role',
    targetId: uid,
    summary: 'Blocked unregistered Google account attempting login while registration is closed.',
    metadata: { code: 'UNREGISTERED_ACCOUNT' },
  });
}

async function isEmailBlockedOnServer(email: string): Promise<boolean> {
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) return false;
  const supabaseUrl = String(Deno.env.get('SUPABASE_URL') || '').trim().replace(/\/+$/, '');
  const serviceKey = String(Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '').trim();
  if (!supabaseUrl || !serviceKey) return false;
  try {
    const res = await fetch(
      `${supabaseUrl}/rest/v1/blocked_emails?select=email,expires_at&email=eq.${encodeURIComponent(cleanEmail)}&active=eq.true&limit=1`,
      {
        headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
        signal: AbortSignal.timeout(2500),
      }
    );
    if (!res.ok) return false;
    const rows = (await res.json()) as Array<{ email?: string; expires_at?: string | null }>;
    const row = rows?.[0];
    if (!row) return false;
    if (!row.expires_at) return true;
    return Date.parse(String(row.expires_at)) > Date.now();
  } catch {
    return false;
  }
}

// Short 10s isolate cache for non-PII `event_config` registration-open flag
let cachedRegClosed: { closed: boolean; expiresAtMs: number } | null = null;
const ALLOWED_STAFF_ROLES = new Set([
  'admin',
  'organizer',
  'coordinator',
  'verifier',
  'reception',
  'judge',
  'mentor',
]);

async function isClosedEventUnknownAccount(email: string): Promise<'allow' | 'deny_unregistered'> {
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) return 'deny_unregistered';
  const supabaseUrl = String(Deno.env.get('SUPABASE_URL') || '').trim().replace(/\/+$/, '');
  const serviceKey = String(Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '').trim();
  if (!supabaseUrl || !serviceKey) return 'allow';

  const headers = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` };
  try {
    let regClosed: boolean;
    if (cachedRegClosed && Date.now() < cachedRegClosed.expiresAtMs) {
      regClosed = cachedRegClosed.closed;
    } else {
      const cfgRes = await fetch(
        `${supabaseUrl}/rest/v1/event_config?select=registration_open,registration_closes_at,registration_lock_mode&id=eq.default&limit=1`,
        { headers, signal: AbortSignal.timeout(3000) }
      );
      if (!cfgRes.ok) return 'allow';
      const cfgRows = (await cfgRes.json()) as Array<{
        registration_open?: boolean;
        registration_closes_at?: string | null;
        registration_lock_mode?: string | null;
      }>;
      const cfg = cfgRows?.[0];
      if (!cfg) return 'allow';
      const deadlinePassed =
        Boolean(cfg.registration_closes_at) && Date.now() >= Date.parse(String(cfg.registration_closes_at));
      regClosed =
        cfg.registration_open === false ||
        cfg.registration_lock_mode === 'emergency_lock' ||
        deadlinePassed;
      cachedRegClosed = { closed: regClosed, expiresAtMs: Date.now() + 10_000 };
    }

    // While registration is OPEN, allow verified Google accounts so new teams can register.
    if (!regClosed) return 'allow';

    // When registration is CLOSED, allow ONLY registered team leaders or active staff
    // so bots / unknown Gmail accounts cannot burn Google's 10 req/s accounts:update quota.
    const encoded = encodeURIComponent(cleanEmail);
    const [teamRes, orgRes] = await Promise.all([
      fetch(
        `${supabaseUrl}/rest/v1/teams?select=team_id&leader_email=eq.${encoded}&deleted_at=is.null&limit=1`,
        { headers, signal: AbortSignal.timeout(3000) }
      ),
      fetch(
        `${supabaseUrl}/rest/v1/organizer_access?select=email,role&email=eq.${encoded}&limit=1`,
        { headers, signal: AbortSignal.timeout(3000) }
      ),
    ]);

    // Fail open only if Supabase itself errors transiently (never lock out real teams on hiccup)
    if (!teamRes.ok || !orgRes.ok) return 'allow';

    const teams = (await teamRes.json()) as Array<{ team_id?: string }>;
    if (Array.isArray(teams) && teams.length > 0) return 'allow';

    const orgRows = (await orgRes.json()) as Array<{ role?: string }>;
    const role = String(orgRows?.[0]?.role || '').trim().toLowerCase();
    if (orgRows.length > 0 && ALLOWED_STAFF_ROLES.has(role)) return 'allow';

    return 'deny_unregistered';
  } catch {
    return 'allow';
  }
}

  // Per-isolate cache for Google OAuth2 access token (~50 min TTL)
let cachedGoogleToken: { token: string; clientEmail: string; expiresAtMs: number } | null = null;

async function recordOnboardingTelemetry(
  email: string,
  authSub: string,
  status: 'completed' | 'failed',
  sanitizedError: string | null = null
): Promise<void> {
  try {
    const supabaseUrl = String(Deno.env.get('SUPABASE_URL') || '').trim().replace(/\/+$/, '');
    const serviceKey = String(Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '').trim();
    if (!supabaseUrl || !serviceKey || !email) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3000);
    try {
      await fetch(`${supabaseUrl}/rest/v1/rpc/record_auth_onboarding_server`, {
        method: 'POST',
        signal: ctrl.signal,
        headers: {
          'Content-Type': 'application/json',
          apikey: serviceKey,
          Authorization: `Bearer ${serviceKey}`,
        },
        body: JSON.stringify({
          p_email: email,
          p_auth_sub: authSub,
          p_provider: 'firebase',
          p_status: status,
          p_error: sanitizedError ? sanitizedError.slice(0, 240) : null,
        }),
      });
    } finally {
      clearTimeout(timer);
    }
  } catch {
    // Telemetry write is best-effort; never fail authentication on a logging hiccup
  }
}

async function getGoogleAccessToken(sa: { client_email: string; private_key: string }): Promise<string> {
  if (
    cachedGoogleToken &&
    cachedGoogleToken.clientEmail === sa.client_email &&
    Date.now() < cachedGoogleToken.expiresAtMs - 60_000
  ) {
    return cachedGoogleToken.token;
  }

  const now = Math.floor(Date.now() / 1000);
  const header = bytesToB64Url(new TextEncoder().encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const claim = bytesToB64Url(
    new TextEncoder().encode(
      JSON.stringify({
        iss: sa.client_email,
        scope: 'https://www.googleapis.com/auth/identitytoolkit',
        aud: 'https://oauth2.googleapis.com/token',
        iat: now,
        exp: now + 3600,
      })
    )
  );
  const pem = sa.private_key
    .replace('-----BEGIN PRIVATE KEY-----', '')
    .replace('-----END PRIVATE KEY-----', '')
    .replace(/\s+/g, '');
  const keyBytes = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    keyBytes,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign('RSASSA-PKCS1-v1_5', cryptoKey, new TextEncoder().encode(`${header}.${claim}`))
  );
  const assertion = `${header}.${claim}.${bytesToB64Url(sig)}`;
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${encodeURIComponent(assertion)}`,
  });
  const data = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!res.ok || !data.access_token) throw new Error(`Google OAuth token error: ${res.status}`);
  const ttlMs = Math.max(60, Math.min(3000, Number(data.expires_in || 3600) - 600)) * 1000;
  cachedGoogleToken = { token: data.access_token, clientEmail: sa.client_email, expiresAtMs: Date.now() + ttlMs };
  return data.access_token;
}

serve(async (req) => {
  const cors = getCorsHeaders(req);
  const respond = (payload: Record<string, unknown>, status = 200, extraHeaders?: Record<string, string>) =>
    guardJsonResponse(payload, status, cors, extraHeaders);

  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return respond({ ok: false, error: 'Method not allowed' }, 405);

  try {
    const saRaw = Deno.env.get('FIREBASE_SERVICE_ACCOUNT_JSON');
    if (!saRaw) return respond({ ok: false, error: 'FIREBASE_SERVICE_ACCOUNT_JSON not configured' }, 500);
    const sa = JSON.parse(saRaw) as { project_id: string; client_email: string; private_key: string };
    if (!sa.project_id || !sa.client_email || !sa.private_key) {
      return respond({ ok: false, error: 'Invalid service account configuration' }, 500);
    }

    const authHeader = req.headers.get('authorization') || '';
    const token = authHeader.replace(/^Bearer\s+/i, '').trim();
    if (!token) return respond({ ok: false, error: 'Missing Authorization Bearer token' }, 401);

    const verified = await verifyFirebaseRs256(token, sa.project_id);
    if (!verified) {
      return respond({ ok: false, error: 'Invalid, expired, or unverified Firebase ID token' }, 401);
    }

    // Server-side blocked-email enforcement (blocks spammers even before idempotent fast path)
    if (await isEmailBlockedOnServer(verified.email)) {
      await recordSecurityAlertRest(
        String(Deno.env.get('SUPABASE_URL') || '').trim(),
        String(Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '').trim(),
        {
          severity: 'high',
          category: 'email_auto_blocked',
          actorEmail: verified.email,
          actorRole: 'blocked',
          targetType: 'firebase_claim_role',
          targetId: verified.id,
          summary: `Blocked sign-in attempt by banned email: ${verified.email}`,
        }
      );
      return respond(
        {
          ok: false,
          code: 'EMAIL_BLOCKED',
          error: 'This email address has been blocked due to repeated unauthorized login attempts.',
        },
        403
      );
    }

    // Idempotent fast path: bypass Google Identity Toolkit entirely if claim is already set
    if (verified.claims?.role === 'authenticated') {
      return respond({ ok: true, alreadyAssigned: true }, 200);
    }

    // Target UID comes EXCLUSIVELY from verified JWT `sub` (never from client body)
    const uid = verified.id;

    // Bot quota-shield: when registration is closed, block unregistered Gmail accounts
    // BEFORE consuming Google OAuth, pacing slots, Identity Toolkit quota, or telemetry DB writes.
    const eligibility = await isClosedEventUnknownAccount(verified.email);
    if (eligibility === 'deny_unregistered') {
      void recordBotBlockedAlert(verified.email, uid);
      return respond(
        {
          ok: false,
          code: 'UNREGISTERED_ACCOUNT',
          error: 'Registration is closed. Only registered Team Leaders and authorized organizers can sign in.',
        },
        403
      );
    }

    const accessToken = await getGoogleAccessToken(sa);

    // Reserve a paced slot BEFORE calling Google Identity Toolkit so bursts never slam >10 req/s
    const slotWaitMs = reserveUpdateSlot();
    if (slotWaitMs === null) {
      lastQuotaExceededAtMs = Date.now();
      const retryAfterSec = computeSpreadRetryAfterSec();
      return respond(
        { ok: false, error: 'High login traffic — please wait to retry', code: 'RATE_LIMITED', retryAfterSec },
        429,
        { 'Retry-After': String(retryAfterSec) }
      );
    }
    if (slotWaitMs > 0) await sleepMs(slotWaitMs);

    // Lookup account status + existing customAttributes; FAIL CLOSED on lookup errors
    const lookupRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/projects/${sa.project_id}/accounts:lookup`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ localId: [uid] }),
      }
    );
    if (!lookupRes.ok) {
      let lookupErrMsg = '';
      try {
        const errBody = (await lookupRes.json()) as { error?: { message?: string } };
        lookupErrMsg = String(errBody?.error?.message || '').replace(/[^A-Za-z0-9_.: -]/g, '').slice(0, 120);
      } catch {}
      if (isIdentityToolkitQuotaError(lookupRes.status, lookupErrMsg)) {
        lastQuotaExceededAtMs = Date.now();
        const retryAfterSec = computeSpreadRetryAfterSec();
        return respond(
          { ok: false, error: 'High login traffic — lookup rate limited', code: 'RATE_LIMITED', retryAfterSec },
          429,
          { 'Retry-After': String(retryAfterSec) }
        );
      }
      await recordOnboardingTelemetry(verified.email, uid, 'failed', `lookup_failed_${lookupRes.status}`);
      return respond({ ok: false, error: `Identity Toolkit lookup failed: ${lookupRes.status}` }, 502);
    }
    const lookupData = (await lookupRes.json()) as {
      users?: Array<{ localId?: string; disabled?: boolean; emailVerified?: boolean; customAttributes?: string }>;
    };
    const userRecord = lookupData.users?.[0];
    if (!userRecord || userRecord.localId !== uid) {
      await recordOnboardingTelemetry(verified.email, uid, 'failed', 'account_not_found');
      return respond({ ok: false, error: 'Account not found' }, 404);
    }
    if (userRecord.disabled === true) {
      await recordOnboardingTelemetry(verified.email, uid, 'failed', 'account_disabled');
      return respond({ ok: false, error: 'Account is disabled' }, 403);
    }
    if (userRecord.emailVerified !== true) {
      await recordOnboardingTelemetry(verified.email, uid, 'failed', 'email_not_verified');
      return respond({ ok: false, error: 'Email address is not verified' }, 403);
    }

    let existingClaims: Record<string, unknown> = {};
    if (userRecord.customAttributes) {
      try {
        const parsed = JSON.parse(userRecord.customAttributes);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          await recordOnboardingTelemetry(verified.email, uid, 'failed', 'malformed_custom_attributes');
          return respond({ ok: false, error: 'Malformed existing custom attributes' }, 502);
        }
        existingClaims = parsed as Record<string, unknown>;
      } catch {
        // Fail closed instead of wiping existing custom claims
        await recordOnboardingTelemetry(verified.email, uid, 'failed', 'unparseable_custom_attributes');
        return respond({ ok: false, error: 'Unable to parse existing custom attributes' }, 502);
      }
    }

    if (existingClaims.role === 'authenticated') {
      await recordOnboardingTelemetry(verified.email, uid, 'completed', null);
      return respond({ ok: true, alreadyAssigned: true }, 200);
    }

    // Preserve any existing claims and set ONLY `role: 'authenticated'`
    // (never grants admin/organizer/judge/coordinator/service_role).
    const nextClaims: Record<string, unknown> = { ...existingClaims, role: 'authenticated' };
    const updateRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/projects/${sa.project_id}/accounts:update`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ localId: uid, customAttributes: JSON.stringify(nextClaims) }),
      }
    );
    if (!updateRes.ok) {
      let rawCode = '';
      try {
        const errBody = (await updateRes.json()) as { error?: { message?: string } };
        rawCode = String(errBody?.error?.message || '').replace(/[^A-Za-z0-9_.: -]/g, '').slice(0, 120);
      } catch {}
      if (isIdentityToolkitQuotaError(updateRes.status, rawCode)) {
        lastQuotaExceededAtMs = Date.now();
        const retryAfterSec = computeSpreadRetryAfterSec();
        // Skip telemetry write during quota storms so we never add extra DB load
        return respond(
          { ok: false, error: 'High login traffic — account claim update queued', code: 'RATE_LIMITED', retryAfterSec },
          429,
          { 'Retry-After': String(retryAfterSec) }
        );
      }
      const errCode = rawCode ? `update_failed_${updateRes.status}_${rawCode}` : `update_failed_${updateRes.status}`;
      await recordOnboardingTelemetry(verified.email, uid, 'failed', errCode);
      return respond({ ok: false, error: `Identity Toolkit update failed: ${updateRes.status}` }, 502);
    }

    await recordOnboardingTelemetry(verified.email, uid, 'completed', null);
    return respond({ ok: true, assigned: true }, 200);
  } catch (err) {
    console.error('firebase-claim-role error:', err instanceof Error ? err.message : 'unknown');
    return respond({ ok: false, error: 'Internal claim assignment error' }, 500);
  }
});
