// Supabase Edge Function: Secure Registration Document Upload (Private `receipts` Bucket)
// Allows newly registered pending teams to upload a payment receipt or college ID card
// into the PRIVATE `receipts` bucket without making the bucket public or exposing overwrites.
//
// Security controls:
//   - Verifies caller owns the pending team via bcrypt `verify_team_upload_secret` RPC (service_role only)
//   - Strict teamId regex, docType allowlist, MIME allowlist, and decoded magic-byte sniffing
//   - Request content-length cap & base64 length cap before decoding (anti-DoS)
//   - Atomic DB update (`checked_in = false` AND target URL column IS NULL) with orphan cleanup on race loss
//   - Persistent DB-backed rate limiting via `consume_rate_limit` RPC (service_role only, migration 017)
//   - `upsert: false` and randomized non-predictable filenames
//
// Deploy:
//   supabase functions deploy upload-registration-doc --no-verify-jwt

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { verifyBearerJwt } from '../_shared/verifyAuthJwt.ts';
import { guardJsonResponse, recordSecurityAlert } from '../_shared/securityGuard.ts';

const DEFAULT_ALLOWED_ORIGINS = new Set([
  'https://synorahackathon.netlify.app',
  'https://kandukurijagan1.github.io',
  'https://localhost',
  'capacitor://localhost',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
]);

function buildCorsHeaders(req: Request): Record<string, string> {
  const configured = (Deno.env.get('ALLOWED_ORIGIN') || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  const reqOrigin = (req.headers.get('origin') || '').trim();
  const allowed =
    configured.length > 0
      ? configured.includes('*')
        ? '*'
        : configured.includes(reqOrigin)
          ? reqOrigin
          : configured[0]
      : DEFAULT_ALLOWED_ORIGINS.has(reqOrigin)
        ? reqOrigin
        : 'https://synorahackathon.netlify.app';
  return {
    'Access-Control-Allow-Origin': allowed,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  };
}

const RATE_WINDOW_SECONDS = 60;
// Campus Wi-Fi friendly IP ceiling (many legitimate students share 1 NAT IP)
// while keeping strict per-team limit (10/min) and bcrypt/JWT ownership checks.
const RATE_MAX_PER_IP = 120;
const RATE_MAX_PER_TEAM = 10;

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function checkPersistentRateLimit(
  adminClient: ReturnType<typeof createClient>,
  namespace: string,
  identifier: string,
  maxHits: number
): Promise<{ ok: boolean; status?: number; message?: string }> {
  const keyHash = await sha256Hex(`${namespace}:${identifier}`);
  const { data, error } = await adminClient.rpc('consume_rate_limit', {
    p_bucket_key: `${namespace}:${keyHash}`,
    p_max_hits: maxHits,
    p_window_seconds: RATE_WINDOW_SECONDS,
  });
  // Fail closed if the persistent rate limiter is unavailable or misconfigured
  if (error || !data || typeof data !== 'object') {
    console.error('upload-registration-doc rate limiter error:', error?.message || 'invalid response');
    return {
      ok: false,
      status: 503,
      message: 'Upload protection temporarily unavailable. Please retry shortly.',
    };
  }
  if ((data as { allowed?: boolean }).allowed !== true) {
    return {
      ok: false,
      status: 429,
      message: 'Too many upload requests. Please wait a minute and retry.',
    };
  }
  return { ok: true };
}

const ALLOWED_DOC_TYPES = new Set(['receipt', 'id_card', 'addon_receipt', 'id_card_update']);
const ALLOWED_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'application/pdf']);
const TEAM_ID_PATTERN = /^[A-Z0-9-]{4,32}$/;
const MAX_BYTES = 5 * 1024 * 1024; // 5 MB decoded
const MAX_REQUEST_BYTES = 8 * 1024 * 1024; // 8 MB raw JSON/base64 envelope

function getAdminKey(): string {
  const secretKeysRaw = Deno.env.get('SUPABASE_SECRET_KEYS');
  if (secretKeysRaw) {
    try {
      const parsed = JSON.parse(secretKeysRaw) as Record<string, string>;
      if (parsed.default) return parsed.default;
    } catch {}
  }
  return Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
}

function sanitizeFileName(name: string, mimeType = ''): string {
  const extByMime: Record<string, string> = {
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/webp': '.webp',
    'application/pdf': '.pdf',
  };
  const safe = String(name || 'document')
    .replace(/\.\./g, '')
    .replace(/[^a-zA-Z0-9._-]/g, '_');
  const dotIdx = safe.lastIndexOf('.');
  const base = (dotIdx > 0 ? safe.slice(0, dotIdx) : safe).slice(0, 60) || 'document';
  const ext = extByMime[mimeType] || '.bin';
  return `${base}${ext}`;
}

function matchesMagicBytes(bytes: Uint8Array, mimeType: string): boolean {
  if (bytes.length < 12) return false;
  if (mimeType === 'image/png') {
    return bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  }
  if (mimeType === 'image/jpeg') {
    return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (mimeType === 'image/webp') {
    const riff = bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46;
    const webp = bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
    return riff && webp;
  }
  if (mimeType === 'application/pdf') {
    return bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d;
  }
  return false;
}

function jsonResponse(body: Record<string, unknown>, status: number, corsHeaders: Record<string, string>): Response {
  return guardJsonResponse(body, status, corsHeaders);
}

Deno.serve(async (req: Request) => {
  const corsHeaders = buildCorsHeaders(req);
  const respond = (body: Record<string, unknown>, status: number) => jsonResponse(body, status, corsHeaders);
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }
  if (req.method !== 'POST') {
    return respond({ ok: false, message: 'Method not allowed.' }, 405);
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
    const adminKey = getAdminKey();
    if (!supabaseUrl || !adminKey) {
      return respond({ ok: false, message: 'Storage upload service not configured.' }, 500);
    }

    const adminClient = createClient(supabaseUrl, adminKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const clientIp = (() => {
      const cf = (req.headers.get('cf-connecting-ip') || '').trim();
      if (cf) return cf.slice(0, 64);
      const xri = (req.headers.get('x-real-ip') || '').trim();
      if (xri) return xri.slice(0, 64);
      const xff = (req.headers.get('x-forwarded-for') || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      return (xff.length > 0 ? xff[xff.length - 1] : 'unknown').slice(0, 64);
    })();
    const ipLimit = await checkPersistentRateLimit(adminClient, 'upload_ip', clientIp, RATE_MAX_PER_IP);
    if (!ipLimit.ok) {
      return respond({ ok: false, message: ipLimit.message }, ipLimit.status || 429);
    }

    const contentLength = Number(req.headers.get('content-length') || '0');
    if (contentLength > MAX_REQUEST_BYTES) {
      return respond({ ok: false, message: 'Upload payload exceeds maximum allowed size.' }, 413);
    }

    const rawBody = await req.text();
    if (new TextEncoder().encode(rawBody).byteLength > MAX_REQUEST_BYTES) {
      return respond({ ok: false, message: 'Upload payload exceeds maximum allowed size.' }, 413);
    }

    let body: Record<string, unknown>;
    try {
      body = JSON.parse(rawBody) as Record<string, unknown>;
    } catch {
      return respond({ ok: false, message: 'Invalid JSON upload payload.' }, 400);
    }
    const teamId = String(body?.teamId || '').trim().toUpperCase();
    const teamPassword = String(body?.teamPassword || '').trim();
    const docType = String(body?.docType || '').trim().toLowerCase();
    const mimeType = String(body?.mimeType || '').trim().toLowerCase();
    const fileName = sanitizeFileName(String(body?.fileName || 'doc'), mimeType);
    const rawB64 = String(body?.base64Data || '').includes(',')
      ? String(body.base64Data).split(',')[1]
      : String(body?.base64Data || '');
    const cleanB64 = rawB64.replace(/\s+/g, '');
    const isEditModeDoc = docType === 'addon_receipt' || docType === 'id_card_update';

    if (
      !TEAM_ID_PATTERN.test(teamId) ||
      (!isEditModeDoc && !teamPassword) ||
      !ALLOWED_DOC_TYPES.has(docType) ||
      !ALLOWED_MIME_TYPES.has(mimeType) ||
      !cleanB64
    ) {
      return respond({ ok: false, message: 'Invalid upload request.' }, 400);
    }
    const teamLimit = await checkPersistentRateLimit(adminClient, 'upload_team', teamId, RATE_MAX_PER_TEAM);
    if (!teamLimit.ok) {
      return respond({ ok: false, message: teamLimit.message }, teamLimit.status || 429);
    }

    const estimatedMaxB64 = Math.ceil((MAX_BYTES * 4) / 3) + 4;
    if (cleanB64.length > estimatedMaxB64) {
      return respond({ ok: false, message: 'File exceeds 5 MB limit.' }, 413);
    }

    let binaryStr: string;
    try {
      binaryStr = atob(cleanB64);
    } catch {
      return respond({ ok: false, message: 'Malformed base64 file data.' }, 400);
    }
    if (binaryStr.length <= 0 || binaryStr.length > MAX_BYTES) {
      return respond({ ok: false, message: 'File must be between 1 byte and 5 MB.' }, 400);
    }

    const bytes = new Uint8Array(binaryStr.length);
    for (let i = 0; i < binaryStr.length; i++) {
      bytes[i] = binaryStr.charCodeAt(i);
    }

    if (!matchesMagicBytes(bytes, mimeType)) {
      return respond({ ok: false, message: 'Uploaded file signature does not match declared MIME type.' }, 400);
    }

    // Mode A: One-Time Edit Mode upload (addon receipt / updated ID card) — requires verified Team Leader JWT + Admin unlock
    if (isEditModeDoc) {
      const authHeader = req.headers.get('authorization') || '';
      const jwt = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
      if (!jwt) {
        return respond({ ok: false, message: 'Google sign-in session required to upload edit-mode proof.' }, 401);
      }
      const verifiedUser = await verifyBearerJwt(jwt, adminClient, {
        cognitoIssuerUrl: Deno.env.get('COGNITO_ISSUER_URL') || '',
        cognitoClientId: Deno.env.get('COGNITO_CLIENT_ID') || '',
      });
      const userEmail = verifiedUser?.email || '';
      if (!userEmail) {
        return respond({ ok: false, message: 'Invalid or expired sign-in session.' }, 401);
      }

      const { data: teamRow, error: teamErr } = await adminClient
        .from('teams')
        .select('team_id, leader_email, checked_in, registration_edit_unlocked')
        .eq('team_id', teamId)
        .maybeSingle();

      if (teamErr || !teamRow) {
        return respond({ ok: false, message: 'Team registration not found.' }, 404);
      }
      if (String(teamRow.leader_email || '').trim().toLowerCase() !== userEmail) {
        await recordSecurityAlert(adminClient, {
          severity: 'high',
          category: 'unauthorized_upload_attempt',
          actorEmail: userEmail,
          actorRole: 'participant',
          targetType: 'teams',
          targetId: teamId,
          summary: `Blocked cross-team edit-mode document upload attempt targeting ${teamId}.`,
          metadata: { docType },
        });
        return respond({ ok: false, message: 'Forbidden: only the registered Team Leader can upload proof.' }, 403);
      }
      if (teamRow.checked_in === true) {
        return respond({ ok: false, message: 'Edit-mode proof uploads are locked after check-in.' }, 409);
      }
      if (teamRow.registration_edit_unlocked !== true) {
        return respond({ ok: false, message: 'Registration is locked. Ask Admin to unlock one-time edit mode first.' }, 403);
      }

      const folder = docType === 'addon_receipt' ? 'addons' : 'id-cards';
      const prefix = `${folder}/${teamId}`;
      const { data: existingFiles } = await adminClient.storage.from('receipts').list(prefix, { limit: 10 });
      if (Array.isArray(existingFiles) && existingFiles.length >= 4) {
        return respond({ ok: false, message: 'Upload limit reached for edit-mode proof. Contact Admin.' }, 429);
      }
      const path = `${prefix}/${Date.now()}_${crypto.randomUUID().slice(0, 8)}_${fileName}`;
      const { error: uploadErr } = await adminClient.storage.from('receipts').upload(path, bytes, {
        contentType: mimeType,
        upsert: false,
        cacheControl: '3600',
      });
      if (uploadErr) {
        console.error('upload-registration-doc edit-mode storage error:', uploadErr.message);
        return respond({ ok: false, message: 'Storage rejected the uploaded file.' }, 502);
      }
      return respond({ ok: true, path }, 200);
    }

    // Mode B: Initial registration pending upload — verifies caller owns the pending team via bcrypt hash
    const { data: verified, error: verifyErr } = await adminClient.rpc('verify_team_upload_secret', {
      p_team_id: teamId,
      p_team_password: teamPassword,
    });
    if (verifyErr || verified !== true) {
      await recordSecurityAlert(adminClient, {
        severity: 'warning',
        category: 'invalid_upload_secret',
        actorRole: 'unverified',
        targetType: 'teams',
        targetId: teamId,
        summary: `Rejected registration document upload with invalid verification secret for ${teamId}.`,
        metadata: { docType },
      });
      return respond({ ok: false, message: 'Unauthorized: invalid team verification secret.' }, 403);
    }

    const { data: teamRow, error: teamErr } = await adminClient
      .from('teams')
      .select('team_id, checked_in, payment_screenshot_url, college_id_card_url')
      .eq('team_id', teamId)
      .maybeSingle();

    if (teamErr || !teamRow) {
      return respond({ ok: false, message: 'Pending team registration not found.' }, 404);
    }
    if (teamRow.checked_in) {
      return respond({ ok: false, message: 'Uploads are locked after check-in.' }, 409);
    }
    const targetCol = docType === 'receipt' ? 'payment_screenshot_url' : 'college_id_card_url';
    if (teamRow[targetCol]) {
      return respond({ ok: false, message: 'Document already uploaded for this team.' }, 409);
    }

    const folder = docType === 'receipt' ? 'receipts' : 'id-cards';
    const path = `${folder}/${teamId}/${Date.now()}_${crypto.randomUUID().slice(0, 8)}_${fileName}`;

    const { error: uploadErr } = await adminClient.storage.from('receipts').upload(path, bytes, {
      contentType: mimeType,
      upsert: false,
      cacheControl: '3600',
    });

    if (uploadErr) {
      console.error('upload-registration-doc storage error:', uploadErr.message);
      return respond({ ok: false, message: 'Storage rejected the uploaded file.' }, 502);
    }

    const updatePayload =
      docType === 'receipt'
        ? { payment_screenshot_url: path, payment_screenshot_base64: null }
        : { college_id_card_url: path, college_id_card_base64: null, college_id_card_name: fileName };

    // Atomic conditional update prevents concurrent race overwrites; clean up orphan on loss/error
    const { data: updatedRow, error: updateErr } = await adminClient
      .from('teams')
      .update(updatePayload)
      .eq('team_id', teamId)
      .eq('checked_in', false)
      .is(targetCol, null)
      .select('team_id')
      .maybeSingle();

    if (updateErr || !updatedRow) {
      await adminClient.storage.from('receipts').remove([path]).catch(() => {});
      return respond({ ok: false, message: 'Upload conflicted with an existing document or check-in state.' }, 409);
    }

    return respond({ ok: true, path }, 200);
  } catch (err) {
    console.error('upload-registration-doc error:', err);
    return respond({ ok: false, message: 'Internal error processing upload.' }, 500);
  }
});
