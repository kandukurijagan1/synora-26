import { serve } from 'https://deno.land/std@0.224.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import {
  checkPersistentLimit,
  extractClientIp,
  guardJsonResponse,
  readBoundedJson,
  recordSecurityAlert,
} from '../_shared/securityGuard.ts';

// Default pinned Apps Script Web App URL (never accept an untrusted URL from client requests -> zero SSRF)
const DEFAULT_APPS_SCRIPT_URL =
  'https://script.google.com/macros/s/AKfycbwwaMoP7PRMqlzvKFbck2rENQUaNhEVvC4yeOtx6iyfiy0Cm4CiLeERHF38ihU5qihf7A/exec';

const ALLOWED_STAFF_ROLES = new Set(['admin', 'organizer', 'coordinator', 'reception', 'verifier', 'judge']);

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

function getCorsHeaders(req: Request): Record<string, string> {
  const origin = (req.headers.get('origin') || '').trim();
  const clean = origin.replace(/\/+$/, '');
  const ok =
    Boolean(clean) &&
    (ALLOWED_ORIGINS.has(clean) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(clean));
  return {
    'Access-Control-Allow-Origin': ok ? origin : 'https://synorahackathon.netlify.app',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  };
}

function bytesToB64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function importPkcs8Key(privateKeyPem: string): Promise<CryptoKey> {
  const pem = privateKeyPem
    .replace('-----BEGIN PRIVATE KEY-----', '')
    .replace('-----END PRIVATE KEY-----', '')
    .replace(/\s+/g, '');
  const keyBytes = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  return await crypto.subtle.importKey(
    'pkcs8',
    keyBytes,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
}

// Per-isolate cache for Google OAuth2 access token (~50 min TTL)
let cachedGoogleToken: { token: string; clientEmail: string; expiresAtMs: number } | null = null;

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
  const cryptoKey = await importPkcs8Key(sa.private_key);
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

/**
 * Signs a real Firebase Custom Token (RS256) strictly carrying `{ role: 'authenticated' }`.
 * NEVER embeds admin/superadmin/organizer claims inside Firebase tokens — PostgreSQL
 * `public.organizer_access` remains the single authoritative source of staff roles.
 */
async function signFirebaseCustomToken(
  sa: { client_email: string; private_key: string },
  uid: string
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = bytesToB64Url(new TextEncoder().encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const payload = bytesToB64Url(
    new TextEncoder().encode(
      JSON.stringify({
        iss: sa.client_email,
        sub: sa.client_email,
        aud: 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit',
        iat: now,
        exp: now + 3600,
        uid,
        claims: { role: 'authenticated' },
      })
    )
  );
  const cryptoKey = await importPkcs8Key(sa.private_key);
  const sig = new Uint8Array(
    await crypto.subtle.sign('RSASSA-PKCS1-v1_5', cryptoKey, new TextEncoder().encode(`${header}.${payload}`))
  );
  return `${header}.${payload}.${bytesToB64Url(sig)}`;
}

serve(async (req) => {
  const cors = getCorsHeaders(req);
  const respond = (payload: Record<string, unknown>, status = 200) =>
    guardJsonResponse(payload, status, cors);

  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return respond({ ok: false, error: 'Method not allowed' }, 405);

  try {
    const supabaseUrl = String(Deno.env.get('SUPABASE_URL') || '').trim();
    const serviceKey = String(Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '').trim();
    const saRaw = String(Deno.env.get('FIREBASE_SERVICE_ACCOUNT_JSON') || '').trim();
    const appsScriptUrl = String(Deno.env.get('APPS_SCRIPT_WEBAPP_URL') || DEFAULT_APPS_SCRIPT_URL).trim();

    if (!supabaseUrl || !serviceKey || !saRaw) {
      return respond({ ok: false, error: 'Server auth configuration incomplete.' }, 500);
    }
    if (!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec(?:\?.*)?$/.test(appsScriptUrl)) {
      return respond({ ok: false, error: 'Invalid configured Apps Script endpoint.' }, 500);
    }

    const sa = JSON.parse(saRaw) as { project_id: string; client_email: string; private_key: string };
    const parsedBody = await readBoundedJson<{ sessionToken?: string }>(req, 4 * 1024);
    if (!parsedBody.ok) {
      return respond({ ok: false, error: parsedBody.error }, parsedBody.status);
    }
    const sessionToken = String(parsedBody.data.sessionToken || '').trim();
    if (!/^SES-[A-Za-z0-9-]{20,100}$/.test(sessionToken)) {
      return respond({ ok: false, error: 'Invalid Apps Script OTP session token format.' }, 400);
    }

    const adminClient = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
    const clientIp = extractClientIp(req);
    const ipLimit = await checkPersistentLimit(adminClient, 'otp_ex_ip', clientIp, 30, 600);
    if (!ipLimit.ok) {
      return respond({ ok: false, code: 'RATE_LIMITED', error: ipLimit.message }, ipLimit.status || 429);
    }
    const tokLimit = await checkPersistentLimit(adminClient, 'otp_ex_tok', sessionToken, 5, 300);
    if (!tokLimit.ok) {
      return respond({ ok: false, code: 'RATE_LIMITED', error: tokLimit.message }, tokLimit.status || 429);
    }

    // 1. Verify OTP session server-to-server directly with Google Apps Script (never trust client email/role!)
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12_000);
    let gasRes: Response;
    try {
      gasRes = await fetch(appsScriptUrl, {
        method: 'POST',
        signal: ctrl.signal,
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action: 'verifyadminsession', sessionToken }),
      });
    } finally {
      clearTimeout(timer);
    }

    const gasData = (await gasRes.json().catch(() => ({}))) as {
      status?: string;
      session?: { email?: string; role?: string; name?: string };
    };
    if (!gasRes.ok || gasData.status !== 'success' || !gasData.session?.email) {
      await recordSecurityAlert(adminClient, {
        severity: 'warning',
        category: 'otp_exchange_invalid',
        actorRole: 'unverified',
        targetType: 'organizer_otp_exchange',
        targetId: clientIp,
        summary: 'Rejected invalid or expired organizer OTP session exchange token.',
        metadata: { status: gasData.status || `http_${gasRes.status}` },
      });
      return respond(
        {
          ok: false,
          code: 'OTP_SESSION_INVALID',
          error:
            gasData.status === 'unauthorized'
              ? 'Organizer OTP session is invalid or expired. Please request a new code.'
              : 'Apps Script OTP verification endpoint is unavailable. Redeploy Code.gs with verifyadminsession support.',
        },
        gasData.status === 'unauthorized' ? 401 : 502
      );
    }

    const verifiedEmail = String(gasData.session.email).trim().toLowerCase();

    // 2. Check server-side blocked_emails + live organizer_access + Google OAuth token in parallel
    const [{ data: blockedFlag }, { data: accessRow, error: accessErr }, accessToken] = await Promise.all([
      adminClient.rpc('is_email_blocked', { p_email: verifiedEmail }),
      adminClient
        .from('organizer_access')
        .select('email, role')
        .eq('email', verifiedEmail)
        .maybeSingle(),
      getGoogleAccessToken(sa),
    ]);

    if (blockedFlag === true) {
      await recordSecurityAlert(adminClient, {
        severity: 'high',
        category: 'email_auto_blocked',
        actorEmail: verifiedEmail,
        actorRole: 'blocked',
        targetType: 'organizer_otp_exchange',
        targetId: verifiedEmail,
        summary: `Blocked OTP exchange attempt by banned email: ${verifiedEmail}`,
      });
      return respond(
        {
          ok: false,
          code: 'EMAIL_BLOCKED',
          error: 'This email address has been blocked due to repeated unauthorized Organizer Desk attempts.',
        },
        403
      );
    }

    const dbRole = String(accessRow?.role || '').trim().toLowerCase();
    if (accessErr || !accessRow || !ALLOWED_STAFF_ROLES.has(dbRole)) {
      await adminClient.from('audit_logs').insert({
        actor_email: verifiedEmail,
        actor_role: 'unverified',
        action: 'OTP_EXCHANGE_DENIED',
        target_type: 'organizer_access',
        target_id: verifiedEmail,
        details: { reason: accessErr ? 'db_error' : 'not_in_organizer_access' },
      });
      await adminClient.from('security_alerts').insert({
        severity: 'high',
        category: 'unknown_organizer_login',
        actor_email: verifiedEmail,
        actor_role: 'unverified',
        target_type: 'organizer_access',
        target_id: verifiedEmail,
        summary: `Unknown email attempted Organizer Desk OTP exchange: ${verifiedEmail}`,
        metadata: { reason: accessErr ? 'db_error' : 'not_in_organizer_access' },
      });
      return respond(
        { ok: false, code: 'FORBIDDEN', error: 'This email is not authorized in Organizer Access Control.' },
        403
      );
    }

    // 3. Find or create Firebase Auth user for this verified email (preserve claims, never grant admin claim)
    const lookupRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/projects/${sa.project_id}/accounts:lookup`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: [verifiedEmail] }),
      }
    );
    if (!lookupRes.ok) {
      return respond({ ok: false, error: `Firebase lookup failed: ${lookupRes.status}` }, 502);
    }
    const lookupData = (await lookupRes.json()) as {
      users?: Array<{ localId?: string; disabled?: boolean; emailVerified?: boolean; customAttributes?: string }>;
    };

    let uid = lookupData.users?.[0]?.localId || '';
    const existing = lookupData.users?.[0];
    if (existing?.disabled === true) {
      return respond({ ok: false, code: 'ACCOUNT_DISABLED', error: 'This account is disabled.' }, 403);
    }

    let createdNow = false;
    if (!uid) {
      const createRes = await fetch(
        `https://identitytoolkit.googleapis.com/v1/projects/${sa.project_id}/accounts`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: verifiedEmail,
            emailVerified: true,
            displayName: String(gasData.session.name || verifiedEmail.split('@')[0]).slice(0, 80),
          }),
        }
      );
      if (!createRes.ok) {
        return respond({ ok: false, error: `Firebase account setup failed: ${createRes.status}` }, 502);
      }
      const created = (await createRes.json()) as { localId?: string };
      uid = String(created.localId || '');
      if (!uid) return respond({ ok: false, error: 'Firebase account UID missing.' }, 502);
      createdNow = true;
    }

    // Ensure `{ role: 'authenticated' }` custom claim and `emailVerified: true`
    // while stripping any accidental privileged keys (Postgres `organizer_access` owns roles).
    let existingClaims: Record<string, unknown> = {};
    if (existing?.customAttributes) {
      try {
        const parsed = JSON.parse(existing.customAttributes);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          existingClaims = parsed as Record<string, unknown>;
        }
      } catch {
        return respond({ ok: false, error: 'Malformed existing custom attributes.' }, 502);
      }
    }
    const forbiddenClaimKeys = [
      'admin',
      'isAdmin',
      'is_admin',
      'superadmin',
      'organizer',
      'coordinator',
      'reception',
      'verifier',
      'judge',
      'staff',
    ];
    let strippedPrivilegedKey = false;
    for (const k of forbiddenClaimKeys) {
      if (k in existingClaims) {
        delete existingClaims[k];
        strippedPrivilegedKey = true;
      }
    }
    const needsEmailVerified = !createdNow && existing?.emailVerified !== true;
    if (existingClaims.role !== 'authenticated' || needsEmailVerified || strippedPrivilegedKey) {
      const updateRes = await fetch(
        `https://identitytoolkit.googleapis.com/v1/projects/${sa.project_id}/accounts:update`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            localId: uid,
            emailVerified: true,
            customAttributes: JSON.stringify({ ...existingClaims, role: 'authenticated' }),
          }),
        }
      );
      if (!updateRes.ok) {
        return respond({ ok: false, error: `Firebase claim update failed: ${updateRes.status}` }, 502);
      }
    }

    const customToken = await signFirebaseCustomToken(sa, uid);
    // Non-blocking audit record (never logs sessionToken or customToken)
    void adminClient.from('audit_logs').insert({
      actor_email: verifiedEmail,
      actor_role: dbRole,
      action: 'OTP_EXCHANGE_SUCCESS',
      target_type: 'organizer_access',
      target_id: verifiedEmail,
      details: { provider: 'firebase', createdNow },
    });
    return respond({ ok: true, customToken, email: verifiedEmail, role: dbRole }, 200);
  } catch (err) {
    console.error('organizer-otp-exchange error:', err instanceof Error ? err.message : 'unknown');
    return respond({ ok: false, error: 'Internal OTP exchange error.' }, 500);
  }
});
