// Supabase Edge Function: Durable Registration Sync Queue Worker
// Drains `public.registration_sync_queue` (created by Migration 030) and mirrors
// committed registrations to Google Sheets (`APPS_SCRIPT_URL`) asynchronously so
// the participant registration HTTP response NEVER waits on Google Apps Script.
//
// Auth:
//   - Server cron / webhook: header `x-sync-worker-secret: <SYNC_WORKER_SECRET>`
//   - Manual Organizer trigger: valid Admin JWT (`organizer_access.role = 'admin'`)
//
// Required Secrets:
//   - APPS_SCRIPT_URL        (main Code.gs Web App /exec URL)
//   - APPS_SCRIPT_ADMIN_KEY  (matches ADMIN_PASSCODE in Code.gs Script Properties)
//   - SYNC_WORKER_SECRET     (random 32+ char string for scheduled cron invocations)
//
// Deploy:
//   supabase functions deploy sync-worker --no-verify-jwt

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { verifyBearerJwt } from '../_shared/verifyAuthJwt.ts';
import { guardJsonResponse, readBoundedJson, recordSecurityAlert } from '../_shared/securityGuard.ts';

const DEFAULT_ALLOWED_ORIGINS = new Set([
  'https://kandukurijagan1.github.io',
  'https://synorahackathon.netlify.app',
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
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-sync-worker-secret',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  };
}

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

function timingSafeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

type SyncErrorClass = 'transient' | 'permanent' | 'rate_limited' | 'timeout';

interface ClaimedJob {
  id: string;
  teamId: string;
  jobType: string;
  attempts: number;
  maxAttempts: number;
  payload: Record<string, unknown>;
}

function classifyGasFailure(status: number, body: Record<string, unknown>, raw: string): {
  ok: boolean;
  errorClass?: SyncErrorClass;
  error?: string;
} {
  const gsStatus = String(body.status || '').toLowerCase();
  const msg = String(body.message || raw || `HTTP ${status}`).slice(0, 400);

  // Treat duplicate teamId in Sheet as idempotent success (already mirrored!)
  if (status >= 200 && status < 300 && (gsStatus === 'success' || (gsStatus === 'duplicate' && String(body.field || '').toLowerCase() === 'teamid'))) {
    return { ok: true };
  }
  if (status === 429 || gsStatus === 'rate_limited' || gsStatus === 'busy' || msg.toLowerCase().includes('too many') || msg.toLowerCase().includes('another registration is being finalized')) {
    return { ok: false, errorClass: 'rate_limited', error: msg };
  }
  if (status === 400 || status === 422 || gsStatus === 'unauthorized' || String(body.code || '').toUpperCase() === 'INVALID_EMAIL') {
    return { ok: false, errorClass: 'permanent', error: msg };
  }
  return { ok: false, errorClass: 'transient', error: msg };
}

function buildGasRegistrationParams(
  job: ClaimedJob,
  adminKey: string
): URLSearchParams {
  const p = job.payload || {};
  const memberDetails = Array.isArray(p.memberDetails) ? (p.memberDetails as Array<Record<string, unknown>>) : [];
  const membersArr = Array.isArray(p.members) ? (p.members as string[]) : [];

  const params = new URLSearchParams();
  params.append('action', 'register');
  params.append('adminKey', adminKey);
  params.append('teamId', String(p.teamId || job.teamId));
  params.append('teamName', String(p.teamName || ''));
  params.append('track', String(p.track || ''));
  params.append('college', String(p.college || ''));
  params.append('collegeType', String(p.collegeType || 'external'));
  params.append('category', String(p.participantCategory || 'student'));
  params.append('teamLeaderName', String(p.leaderName || ''));
  params.append('leaderName', String(p.leaderName || ''));
  params.append('teamLeaderMail', String(p.leaderEmail || ''));
  params.append('leaderEmail', String(p.leaderEmail || ''));
  params.append('teamLeaderMobile', String(p.leaderPhone || ''));
  params.append('leaderPhone', String(p.leaderPhone || ''));
  params.append('leaderYear', String(p.leaderDesignation || ''));
  params.append('members', membersArr.join(', '));
  params.append('memberCount', String(Math.max(1, membersArr.length + 1)));
  params.append('internalRegNo', String(p.internalRegNo || ''));
  params.append('externalTxnId', String(p.txnId || ''));
  params.append('txnId', String(p.txnId || ''));
  params.append('hasPaid', 'yes');
  params.append('totalFee', String(p.totalFee ?? 0));
  if (p.paymentScreenshotUrl) params.append('receiptStoragePath', String(p.paymentScreenshotUrl));
  if (p.collegeIdCardUrl) params.append('idCardStoragePath', String(p.collegeIdCardUrl));
  if (p.collegeIdCardName) params.append('idCardName', String(p.collegeIdCardName));

  for (let i = 0; i < Math.min(3, memberDetails.length); i++) {
    const m = memberDetails[i] || {};
    const idx = i + 1;
    if (m.name) {
      params.append(`member${idx}Name`, String(m.name));
      params.append(`member${idx}Mail`, String(m.email || ''));
      params.append(`member${idx}Phone`, String(m.phone || ''));
      params.append(`member${idx}Year`, String(m.designation || ''));
    }
  }
  return params;
}

Deno.serve(async (req: Request) => {
  const corsHeaders = buildCorsHeaders(req);
  const respond = (data: Record<string, unknown>, status: number) =>
    guardJsonResponse(data, status, corsHeaders);

  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return respond({ ok: false, message: 'Method not allowed.' }, 405);

  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const serviceKey = getAdminKey();
  const appsScriptUrl = (Deno.env.get('APPS_SCRIPT_URL') || '').trim();
  const appsScriptAdminKey = (Deno.env.get('APPS_SCRIPT_ADMIN_KEY') || '').trim();
  const workerSecret = (Deno.env.get('SYNC_WORKER_SECRET') || '').trim();

  if (!supabaseUrl || !serviceKey) {
    return respond({ ok: false, message: 'Supabase service credentials missing.' }, 500);
  }
  const adminClient = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Authenticate via SYNC_WORKER_SECRET OR Admin JWT
  const providedSecret = (req.headers.get('x-sync-worker-secret') || '').trim();
  let authorized = Boolean(workerSecret && workerSecret.length >= 16 && timingSafeEqual(providedSecret, workerSecret));

  if (!authorized) {
    const authHeader = req.headers.get('authorization') || '';
    if (!authHeader.startsWith('Bearer ')) {
      await recordSecurityAlert(adminClient, {
        severity: 'high',
        category: 'unauthorized_sync_trigger',
        actorRole: 'unverified',
        targetType: 'sync_worker',
        summary: 'Blocked unauthorized sync-worker invocation (missing bearer token or secret).',
      });
      return respond({ ok: false, message: 'Unauthorized.' }, 401);
    }
    const token = authHeader.slice(7).trim();
    const verifiedUser = await verifyBearerJwt(token, adminClient, {
      cognitoIssuerUrl: Deno.env.get('COGNITO_ISSUER_URL') || '',
      cognitoClientId: Deno.env.get('COGNITO_CLIENT_ID') || '',
    });
    const email = verifiedUser?.email || '';
    if (!email) {
      await recordSecurityAlert(adminClient, {
        severity: 'high',
        category: 'unauthorized_sync_trigger',
        actorRole: 'unverified',
        targetType: 'sync_worker',
        summary: 'Blocked sync-worker invocation with invalid bearer token.',
      });
      return respond({ ok: false, message: 'Invalid session token.' }, 401);
    }
    const { data: accessRow } = await adminClient
      .from('organizer_access')
      .select('role')
      .eq('email', email)
      .maybeSingle();
    if (!accessRow || String(accessRow.role || '').toLowerCase() !== 'admin') {
      await recordSecurityAlert(adminClient, {
        severity: 'high',
        category: 'unauthorized_sync_trigger',
        actorEmail: email,
        actorRole: String(accessRow?.role || 'non_staff'),
        targetType: 'sync_worker',
        summary: 'Blocked non-admin attempt to trigger sync-worker.',
      });
      return respond({ ok: false, message: 'Admin access required.' }, 403);
    }
    authorized = true;
  }

  if (!authorized) return respond({ ok: false, message: 'Unauthorized.' }, 401);

  if (!/^https:\/\/script\.google\.com\/macros\/s\//i.test(appsScriptUrl) || !appsScriptAdminKey) {
    return respond({
      ok: false,
      message: 'APPS_SCRIPT_URL and APPS_SCRIPT_ADMIN_KEY secrets are required for sync-worker.',
    }, 500);
  }

  let limit = 10;
  const parsedBody = await readBoundedJson<{ limit?: number }>(req, 4 * 1024);
  if (!parsedBody.ok && parsedBody.status === 413) {
    return respond({ ok: false, message: parsedBody.error }, 413);
  }
  if (parsedBody.ok && typeof parsedBody.data.limit === 'number') {
    limit = Math.max(1, Math.min(25, Math.floor(parsedBody.data.limit)));
  }

  const workerId = `edge-${crypto.randomUUID().slice(0, 8)}`;
  const { data: claimed, error: claimErr } = await adminClient.rpc('claim_registration_sync_jobs', {
    p_limit: limit,
    p_worker_id: workerId,
  });

  if (claimErr) {
    return respond({ ok: false, message: claimErr.message }, 500);
  }

  const jobs = Array.isArray(claimed) ? (claimed as ClaimedJob[]) : [];
  let succeeded = 0;
  let failed = 0;
  let deadLettered = 0;

  // Process sequentially to avoid saturating Apps Script's single ScriptLock
  for (const job of jobs) {
    const params = buildGasRegistrationParams(job, appsScriptAdminKey);
    let ok = false;
    let errorClass: SyncErrorClass | undefined;
    let errorMsg: string | undefined;

    try {
      const res = await fetch(appsScriptUrl, {
        method: 'POST',
        redirect: 'follow',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params.toString(),
        signal: AbortSignal.timeout(15_000),
      });
      const raw = await res.text();
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(raw);
      } catch {}
      const classified = classifyGasFailure(res.status, parsed, raw);
      ok = classified.ok;
      errorClass = classified.errorClass;
      errorMsg = classified.error;
    } catch (err) {
      const isTimeout = err instanceof DOMException && err.name === 'TimeoutError';
      errorClass = isTimeout ? 'timeout' : 'transient';
      errorMsg = isTimeout ? 'Apps Script request timed out after 15s.' : String(err).slice(0, 300);
    }

    const { data: doneData } = await adminClient.rpc('complete_registration_sync_job', {
      p_job_id: job.id,
      p_ok: ok,
      p_error: errorMsg || null,
      p_error_class: errorClass || null,
    });

    if (ok) {
      succeeded++;
    } else {
      failed++;
      if ((doneData as { status?: string } | null)?.status === 'dead_letter') {
        deadLettered++;
      }
    }
  }

  // 2. Also drain generalized priority `background_jobs` (attendance_backup batched in 1 Sheet call!)
  let bgClaimed = 0;
  let bgSucceeded = 0;
  let bgFailed = 0;
  try {
    const { data: bgRows } = await adminClient.rpc('claim_background_jobs', {
      p_limit: Math.min(25, limit * 2),
      p_worker_id: workerId,
      p_job_types: ['attendance_backup'],
    });
    const attJobs = Array.isArray(bgRows) ? (bgRows as ClaimedJob[]) : [];
    bgClaimed = attJobs.length;
    if (attJobs.length > 0) {
      const batchParams = new URLSearchParams({
        action: 'batchcheckin',
        adminKey: appsScriptAdminKey,
        items: JSON.stringify(attJobs.map((j) => j.payload || { teamId: j.teamId })),
      });
      let batchOk = false;
      let batchClass: SyncErrorClass | undefined;
      let batchErr: string | undefined;
      try {
        const res = await fetch(appsScriptUrl, {
          method: 'POST',
          redirect: 'follow',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: batchParams.toString(),
          signal: AbortSignal.timeout(15_000),
        });
        const raw = await res.text();
        let parsed: Record<string, unknown> = {};
        try { parsed = JSON.parse(raw); } catch {}
        const classified = classifyGasFailure(res.status, parsed, raw);
        batchOk = classified.ok;
        batchClass = classified.errorClass;
        batchErr = classified.error;
      } catch (err) {
        const isTimeout = err instanceof DOMException && err.name === 'TimeoutError';
        batchClass = isTimeout ? 'timeout' : 'transient';
        batchErr = isTimeout ? 'Batch check-in timed out after 15s.' : String(err).slice(0, 300);
      }

      for (const j of attJobs) {
        await adminClient.rpc('complete_background_job', {
          p_job_id: j.id,
          p_ok: batchOk,
          p_error: batchErr || null,
          p_error_class: batchClass || null,
        });
        if (batchOk) bgSucceeded++;
        else bgFailed++;
      }
    }
  } catch {
    // Migration 031 may not be applied yet; keep registration_sync_queue working independently
  }

  return respond({
    ok: true,
    workerId,
    claimed: jobs.length,
    succeeded,
    failed,
    deadLettered,
    backgroundJobs: {
      claimed: bgClaimed,
      succeeded: bgSucceeded,
      failed: bgFailed,
    },
  }, 200);
});
