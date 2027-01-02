// Supabase Edge Function: Scalable Certificate Email Dispatch
// Provider priority:
//   1. COLLEGE_MAILER_URL + COLLEGE_MAILER_SECRET (College Google Workspace Apps Script — 1,500/day, ZIP supported)
//   2. RESEND_API_KEY
//   3. BREVO_API_KEY
// Deploy with JWT verification ENABLED (default):
//   supabase functions deploy send-certificate-email

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { verifyBearerJwt } from '../_shared/verifyAuthJwt.ts';
import { checkPersistentLimit, guardJsonResponse, recordSecurityAlert } from '../_shared/securityGuard.ts';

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

const ALLOWED_ROLES = new Set(['admin', 'verifier', 'coordinator']);
const ALLOWED_MIME_TYPES = new Set(['application/zip', 'application/pdf', 'image/png', 'image/jpeg']);
const MAX_ATTACHMENTS = 5;
const MAX_SINGLE_BYTES = 10 * 1024 * 1024; // 10 MB decoded (supports 4-member 300 DPI ZIP)
const MAX_TOTAL_BYTES = 15 * 1024 * 1024; // 15 MB total decoded
const MAX_RAW_REQUEST_BYTES = 22 * 1024 * 1024; // 22 MB raw JSON envelope cap
const DUPLICATE_WINDOW_MS = 2 * 60 * 1000; // 2 minutes anti-duplicate dispatch window

function hasExpectedMagicPrefix(base64: string, mime: string): boolean {
  try {
    const sample = atob(base64.slice(0, 16));
    if (sample.length < 4) return false;
    const b0 = sample.charCodeAt(0);
    const b1 = sample.charCodeAt(1);
    const b2 = sample.charCodeAt(2);
    const b3 = sample.charCodeAt(3);
    if (mime === 'application/zip') return b0 === 0x50 && b1 === 0x4b;
    if (mime === 'application/pdf') return sample.length >= 5 && b0 === 0x25 && b1 === 0x50 && b2 === 0x44 && b3 === 0x46 && sample.charCodeAt(4) === 0x2d;
    if (mime === 'image/png') return b0 === 0x89 && b1 === 0x50 && b2 === 0x4e && b3 === 0x47;
    if (mime === 'image/jpeg') return b0 === 0xff && b1 === 0xd8 && b2 === 0xff;
    return false;
  } catch {
    return false;
  }
}

function hasZipMagicPrefix(base64: string): boolean {
  // Base64 for bytes 0x50 0x4B ('PK') starts with 'UEs'
  return base64.startsWith('UEs');
}

interface Attachment {
  name: string;
  mimeType: string;
  base64Data: string;
}

interface RequestBody {
  teamId: string;
  eventName?: string;
  attachments: Attachment[];
  allowIneligible?: boolean;
  forceResend?: boolean;
}

function getAdminKey(): string {
  const secretKeysRaw = Deno.env.get('SUPABASE_SECRET_KEYS');
  if (secretKeysRaw) {
    try {
      const parsed = JSON.parse(secretKeysRaw) as Record<string, string>;
      if (parsed.default) return parsed.default;
    } catch {
      // fall through to standard server env var
    }
  }
  return Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
}

function escapeHtml(input: string): string {
  return String(input || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeFileName(name: string, index: number): string {
  const cleaned = String(name || `Certificate_${index + 1}.pdf`)
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 80);
  return cleaned || `Certificate_${index + 1}.pdf`;
}

function estimateBase64Bytes(base64: string): number {
  const stripped = base64.replace(/\s+/g, '');
  if (!stripped) return 0;
  const padding = stripped.endsWith('==') ? 2 : stripped.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((stripped.length * 3) / 4) - padding);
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
    return respond({ success: false, message: 'Method not allowed.' }, 405);
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
    const adminKey = getAdminKey();
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';

    if (!supabaseUrl || !adminKey) {
      return respond({ success: false, message: 'Server configuration incomplete.' }, 500);
    }

    // 1. Require a real Supabase Auth Bearer JWT (reject publishable key alone)
    const authHeader = req.headers.get('authorization') || '';
    if (!authHeader.toLowerCase().startsWith('bearer ')) {
      return respond({ success: false, message: 'Authentication required.' }, 401);
    }
    const jwt = authHeader.slice(7).trim();
    if (!jwt || jwt === anonKey) {
      return respond({ success: false, message: 'Invalid organizer session token.' }, 401);
    }

    const adminClient = createClient(supabaseUrl, adminKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const verifiedUser = await verifyBearerJwt(jwt, adminClient, {
      cognitoIssuerUrl: Deno.env.get('COGNITO_ISSUER_URL') || '',
      cognitoClientId: Deno.env.get('COGNITO_CLIENT_ID') || '',
    });
    if (!verifiedUser?.email) {
      return respond({ success: false, message: 'Session expired or invalid.' }, 401);
    }

    const actorEmail = verifiedUser.email;

    // 2. Verify organizer role from database (server-side RBAC, null-safe check before reading role)
    const { data: accessRow, error: accessErr } = await adminClient
      .from('organizer_access')
      .select('role')
      .eq('email', actorEmail)
      .maybeSingle();

    if (accessErr || !accessRow) {
      await recordSecurityAlert(adminClient, {
        severity: 'high',
        category: 'unauthorized_cert_dispatch',
        actorEmail,
        actorRole: 'non_staff',
        targetType: 'send_certificate_email',
        summary: 'Blocked unauthorized certificate email dispatch attempt.',
      });
      return respond({ success: false, message: 'Forbidden: insufficient certificate dispatch permission.' }, 403);
    }
    const actorRole = String(accessRow.role || '').toLowerCase();
    const isAdmin = actorRole === 'admin';
    if (!ALLOWED_ROLES.has(actorRole)) {
      await recordSecurityAlert(adminClient, {
        severity: 'high',
        category: 'unauthorized_cert_dispatch',
        actorEmail,
        actorRole,
        targetType: 'send_certificate_email',
        summary: `Blocked certificate email dispatch by unauthorized role: ${actorRole}.`,
      });
      return respond({ success: false, message: 'Forbidden: insufficient certificate dispatch permission.' }, 403);
    }

    // 3. Parse & validate payload with both header AND actual body length caps (blocks chunked bypass)
    const contentLength = Number(req.headers.get('content-length') || '0');
    if (contentLength > MAX_RAW_REQUEST_BYTES) {
      return respond({ success: false, message: 'Request payload exceeds maximum allowed size.' }, 413);
    }
    const rawBody = await req.text();
    if (new TextEncoder().encode(rawBody).byteLength > MAX_RAW_REQUEST_BYTES) {
      return respond({ success: false, message: 'Request payload exceeds maximum allowed size.' }, 413);
    }

    let body: RequestBody;
    try {
      body = JSON.parse(rawBody) as RequestBody;
    } catch {
      return respond({ success: false, message: 'Invalid JSON request body.' }, 400);
    }
    const teamId = String(body?.teamId || '').trim().toUpperCase();
    const attachments = Array.isArray(body?.attachments) ? body.attachments : [];
    const eventName = String(body?.eventName || "CRISPR '26").trim().slice(0, 80);
    // Strict server-side RBAC: ONLY admin role may override eligibility, feedback gate, or resend cooldown
    const requestedPrivilegedOverride =
      Boolean(body?.allowIneligible) ||
      Boolean((body as Record<string, unknown>)?.allowWithoutFeedback) ||
      Boolean(body?.forceResend);
    if (requestedPrivilegedOverride && !isAdmin) {
      await recordSecurityAlert(adminClient, {
        severity: 'warning',
        category: 'unauthorized_cert_override',
        actorEmail,
        actorRole,
        targetType: 'send_certificate_email',
        summary: `Non-admin (${actorRole}) attempted privileged certificate override flags.`,
      });
    }
    const allowIneligible = Boolean(body?.allowIneligible) && isAdmin;
    const allowWithoutFeedback = Boolean((body as Record<string, unknown>)?.allowWithoutFeedback) && isAdmin;
    const forceResend = Boolean(body?.forceResend) && isAdmin;

    // Rate-limit certificate dispatch per authenticated staff member (allows 2-worker bulk runs)
    const actorRate = await checkPersistentLimit(adminClient, 'cert_mail_actor', actorEmail, 40, 60);
    if (!actorRate.ok) {
      return respond({ success: false, message: actorRate.message }, actorRate.status || 429);
    }

    if (!/^[A-Z0-9-]{4,32}$/.test(teamId) || attachments.length === 0) {
      return respond({ success: false, message: 'Missing valid teamId or certificate attachments.' }, 400);
    }
    if (attachments.length > MAX_ATTACHMENTS) {
      return respond({ success: false, message: `Too many attachments (max ${MAX_ATTACHMENTS}).` }, 400);
    }

    let totalBytes = 0;
    const sanitizedAttachments: Attachment[] = [];
    for (let i = 0; i < attachments.length; i++) {
      const a = attachments[i];
      const mime = String(a?.mimeType || '').toLowerCase().trim();
      if (!ALLOWED_MIME_TYPES.has(mime)) {
        return respond({ success: false, message: 'Unsupported attachment MIME type.' }, 400);
      }
      const rawB64 = String(a?.base64Data || '').includes(',')
        ? String(a.base64Data).split(',')[1]
        : String(a?.base64Data || '');
      const cleanB64 = rawB64.replace(/\s+/g, '');
      const sizeBytes = estimateBase64Bytes(cleanB64);
      if (sizeBytes <= 0 || sizeBytes > MAX_SINGLE_BYTES) {
        return respond({ success: false, message: 'Attachment exceeds 10 MB limit or is empty.' }, 400);
      }
      if ((mime === 'application/zip' && !hasZipMagicPrefix(cleanB64)) || !hasExpectedMagicPrefix(cleanB64, mime)) {
        return respond({ success: false, message: 'Attachment file signature does not match declared MIME type.' }, 400);
      }
      totalBytes += sizeBytes;
      if (totalBytes > MAX_TOTAL_BYTES) {
        return respond({ success: false, message: 'Combined attachments exceed 15 MB limit.' }, 400);
      }
      sanitizedAttachments.push({
        name: sanitizeFileName(a.name, i),
        mimeType: mime,
        base64Data: cleanB64,
      });
    }

    // 4. Fetch authoritative team record & verify eligibility (reject soft-deleted teams!)
    const { data: teamRow, error: teamErr } = await adminClient
      .from('teams')
      .select('team_id, team_name, college, college_type, payment_status, total_fee, txn_id, deleted_at, leader_name, leader_email, members, checked_in, problem_statement_locked, certificate_status, certificate_emailed_at')
      .eq('team_id', teamId)
      .maybeSingle();

    if (teamErr || !teamRow) {
      return respond({ success: false, message: 'Team record not found.' }, 404);
    }
    if (teamRow.deleted_at) {
      return respond({ success: false, code: 'SOFT_DELETED', message: 'Cannot dispatch certificates for a deleted team.' }, 409);
    }

    // Fetch event policy once (checks both emergency lockdown and feedback gate fail-closed)
    const { data: cfgRow, error: cfgErr } = await adminClient
      .from('event_config')
      .select('feedback_required_for_certificates, security_lockdown')
      .eq('id', 'default')
      .maybeSingle();
    if (cfgErr || !cfgRow) {
      return respond({
        success: false,
        code: 'CONFIG_UNAVAILABLE',
        message: 'Could not verify event security policy right now. Please retry shortly.',
      }, 503);
    }
    if (Boolean(cfgRow.security_lockdown) && !isAdmin) {
      return respond({
        success: false,
        code: 'SECURITY_LOCKDOWN',
        message: 'Emergency security lockdown is active. Non-admin certificate dispatch is paused.',
      }, 403);
    }

    const isStandardEligible =
      Boolean(teamRow.checked_in) &&
      Boolean(teamRow.problem_statement_locked) &&
      teamRow.certificate_status === 'issued';
    const isExternalPaidEligible =
      String(teamRow.college_type || 'external').trim().toLowerCase() === 'external' &&
      Boolean(teamRow.checked_in) &&
      String(teamRow.payment_status || 'pending').trim().toLowerCase() === 'verified' &&
      Number(teamRow.total_fee || 0) > 0 &&
      Boolean(String(teamRow.txn_id || '').trim()) &&
      teamRow.certificate_status === 'issued';
    const isTeamEligible = isStandardEligible || isExternalPaidEligible;

    if (!isTeamEligible && !allowIneligible) {
      return respond({
        success: false,
        code: 'NOT_ELIGIBLE',
        message: 'Team is not eligible for certificate email dispatch. Admins can enable "Allow Non-Eligible" to override.',
      }, 409);
    }

    // Hard FAIL-CLOSED server-side Event & Website Feedback gate before releasing certificates
    if (!allowWithoutFeedback) {
      const feedbackRequired = Boolean(cfgRow.feedback_required_for_certificates);
      if (feedbackRequired) {
        const { data: fbRow, error: fbErr } = await adminClient
          .from('event_feedback')
          .select('team_id')
          .eq('team_id', teamId)
          .maybeSingle();
        if (fbErr) {
          return respond({
            success: false,
            code: 'FEEDBACK_CHECK_FAILED',
            message: 'Could not verify team feedback status right now. Please retry shortly.',
          }, 503);
        }
        if (!fbRow) {
          return respond({
            success: false,
            code: 'FEEDBACK_REQUIRED',
            message:
              'Event & Website feedback is required before sending certificates for this team. Ask the Team Leader to submit feedback in the Team Portal.',
          }, 409);
        }
      }
    }

    // Atomic pre-send dispatch claim prevents concurrent duplicate sends (TOCTOU fix).
    // All subsequent steps run inside try/finally so ANY early return/error reverts the claim.
    const prevEmailedAt = teamRow.certificate_emailed_at || null;
    const claimTs = new Date().toISOString();
    let claimed = false;
    let sent = false;
    if (!forceResend) {
      const cutoffIso = new Date(Date.now() - DUPLICATE_WINDOW_MS).toISOString();
      const { data: claimedRow, error: claimErr } = await adminClient
        .from('teams')
        .update({ certificate_emailed_at: claimTs })
        .eq('team_id', teamId)
        .or(`certificate_emailed_at.is.null,certificate_emailed_at.lt.${cutoffIso}`)
        .select('team_id')
        .maybeSingle();
      if (claimErr) {
        return respond({ success: false, message: 'Could not reserve email dispatch slot. Please retry.' }, 503);
      }
      if (!claimedRow) {
        return respond({
          success: false,
          code: 'DUPLICATE_DISPATCH',
          message: 'Certificates were recently dispatched (or are currently sending) for this team. Use Resend (Admin) or wait 2 minutes.',
        }, 429);
      }
      claimed = true;
    }

    try {

    const recipientEmail = String(teamRow.leader_email || '').trim().toLowerCase();
    const teamName = String(teamRow.team_name || teamId);
    const leaderName = String(teamRow.leader_name || 'Participant');
    const collegeName = String(teamRow.college || '').trim();
    const rawMembers = Array.isArray(teamRow.members) ? teamRow.members : [];
    const participantNames = Array.from(
      new Set([leaderName, ...rawMembers.map((m) => String(m || '').trim())].filter(Boolean))
    );
    const participantsLabel = participantNames.join(', ');
    if (!recipientEmail || !recipientEmail.includes('@')) {
      return respond({ success: false, message: 'No valid leader email on file for this team.' }, 422);
    }

    const collegeMailerUrl = (Deno.env.get('COLLEGE_MAILER_URL') || '').trim();
    const collegeMailerSecret = (Deno.env.get('COLLEGE_MAILER_SECRET') || '').trim();
    const resendKey = Deno.env.get('RESEND_API_KEY');
    const brevoKey = Deno.env.get('BREVO_API_KEY');
    const fromEmail = Deno.env.get('FROM_EMAIL') || `${eventName} <noreply@example.com>`;

    const safeEvent = escapeHtml(eventName);
    const safeLeader = escapeHtml(leaderName);
    const safeTeam = escapeHtml(teamName);
    const safeTeamId = escapeHtml(teamId);
    const safeCollege = escapeHtml(collegeName || 'Not specified');
    const safeParticipants = escapeHtml(participantsLabel);
    const hasZip = sanitizedAttachments.some((a) => a.mimeType === 'application/zip');
    const attachmentLabel = sanitizeFileName(sanitizedAttachments[0]?.name || 'certificates.zip', 0);
    const safeAttachmentLabel = escapeHtml(attachmentLabel);
    const senderDisplayName = `${eventName} Organizing Committee`;
    const memberCount = participantNames.length;
    const certWord = memberCount === 1 ? 'Certificate' : `Certificates (${memberCount})`;

    const subject = `${eventName} Official Participation ${certWord} - Team ${teamName} [${teamId}]`;
    const textBody = [
      `SIMATS ENGINEERING`,
      `Saveetha Institute of Medical and Technical Sciences`,
      `Department of Medical Biotechnology`,
      `================================================`,
      ``,
      `OFFICIAL CERTIFICATE OF PARTICIPATION — ${eventName.toUpperCase()}`,
      ``,
      `Dear ${leaderName},`,
      ``,
      `Warm greetings from the Department of Medical Biotechnology, SIMATS Engineering.`,
      ``,
      `Congratulations to you and your team on participating in ${eventName}. Please find attached ${hasZip ? `the ZIP archive (${attachmentLabel})` : 'your certificate file(s)'} containing the official 300 DPI print-ready ${certWord} for your team.`,
      ``,
      `TEAM CERTIFICATE SUMMARY`,
      `- Event: ${eventName}`,
      `- Team Name: ${teamName}`,
      `- Registration ID: ${teamId}`,
      collegeName ? `- Institution: ${collegeName}` : null,
      `- Certified Member(s): ${participantsLabel}`,
      `- Attachment: ${attachmentLabel} (300 DPI Print Format)`,
      ``,
      hasZip
        ? `HOW TO ACCESS YOUR CERTIFICATES:\n1. Download the attached ZIP file.\n2. Extract / unzip the folder to view every member's individual certificate.\n3. Share each certificate with your teammates and save a backup copy.`
        : `Kindly download and preserve the attached certificate(s) for your official records.`,
      ``,
      `Need a name or team correction? Reply directly to this email quoting Registration ID ${teamId}.`,
      ``,
      `With best wishes,`,
      `Organizing Committee`,
      `Department of Medical Biotechnology`,
      `SIMATS Engineering`,
      `Saveetha Institute of Medical and Technical Sciences`,
      `Thandalam, Chennai – 602105, Tamil Nadu, India`,
    ]
      .filter((line) => line !== null)
      .join('\n');

    const membersListHtml = participantNames
      .map(
        (person, idx) =>
          `<li style="margin-bottom:4px; color:#1e293b;"><strong>${escapeHtml(person)}</strong>${idx === 0 ? ' <span style="color:#0284c7; font-size:12px;">(Team Leader)</span>' : ''}</li>`
      )
      .join('');

    const html = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
</head>
<body style="margin:0; padding:0; background-color:#f1f5f9; font-family:'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; color:#1e293b;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#f1f5f9; padding:24px 0;">
    <tr>
      <td align="center">
        <table width="100%" cellpadding="0" cellspacing="0" style="max-width:600px; background-color:#ffffff; border-radius:16px; overflow:hidden; box-shadow:0 10px 25px rgba(0,0,0,0.08); border:1px solid #e2e8f0;">

          <!-- HEADER BANNER (matches official registration pass email) -->
          <tr>
            <td style="background:linear-gradient(135deg, #090514 0%, #1e1035 50%, #064e3b 100%); background-color:#090514; padding:36px 28px; text-align:center;">
              <div style="font-size:13px; font-weight:700; color:#06b6d4; letter-spacing:2px; text-transform:uppercase; margin-bottom:8px;">
                SIMATS Engineering &middot; National Event
              </div>
              <h1 style="margin:0; font-size:32px; font-weight:800; color:#ffffff; letter-spacing:-0.5px;">
                ${safeEvent}
              </h1>
              <p style="margin:8px 0 0 0; font-size:14px; color:#cbd5e1;">
                Department of Medical Biotechnology
              </p>
            </td>
          </tr>

          <!-- BADGE & GREETING -->
          <tr>
            <td style="padding:28px 28px 12px 28px;">
              <div style="display:inline-block; background-color:#ecfdf5; border:1px solid #a7f3d0; color:#065f46; font-size:12px; font-weight:700; padding:4px 12px; border-radius:9999px; text-transform:uppercase; letter-spacing:0.5px; margin-bottom:16px;">
                &#9989; Certificate Issued &middot; ID: ${safeTeamId}
              </div>
              <h2 style="margin:0 0 12px 0; font-size:20px; color:#0f172a;">
                Hello ${safeLeader},
              </h2>
              <p style="margin:0; font-size:15px; line-height:1.6; color:#475569;">
                Congratulations! Your team <strong>${safeTeam}</strong> has officially received the <strong>${safeEvent}</strong> participation ${certWord.toLowerCase()}.
              </p>
            </td>
          </tr>

          <!-- CERTIFICATE ARCHIVE CARD -->
          <tr>
            <td align="center" style="padding:12px 28px;">
              <table width="100%" cellpadding="0" cellspacing="0" style="background:linear-gradient(180deg, #f8fafc 0%, #ffffff 100%); background-color:#f8fafc; border:2px solid #06b6d4; border-radius:16px; padding:20px; text-align:center;">
                <tr>
                  <td align="center" style="padding:4px 8px;">
                    <div style="font-size:12px; font-weight:800; color:#0284c7; text-transform:uppercase; letter-spacing:1.5px; margin-bottom:6px;">
                      Official Certificate Archive
                    </div>
                    <div style="font-size:19px; font-weight:800; color:#0f172a; margin-bottom:10px;">
                      ${safeTeam} <span style="color:#0284c7; font-size:15px;">(${safeTeamId})</span>
                    </div>
                    <div style="display:inline-block; background-color:#ffffff; border:1px solid #cbd5e1; border-radius:10px; padding:10px 16px; font-family:monospace; font-size:12.5px; color:#0f172a; margin-bottom:10px; word-break:break-all;">
                      ${safeAttachmentLabel}
                    </div>
                    <div style="font-size:12.5px; font-weight:700; color:#059669; letter-spacing:0.4px;">
                      &#10003; ${hasZip ? 'HIGH-RESOLUTION 300 DPI CERTIFICATES (ZIP ATTACHED BELOW)' : 'HIGH-RESOLUTION 300 DPI CERTIFICATE ATTACHED BELOW'}
                    </div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- DETAILS TABLE -->
          <tr>
            <td style="padding:12px 28px;">
              <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#f8fafc; border-radius:12px; border:1px solid #e2e8f0; overflow:hidden;">
                <tr>
                  <td colspan="2" style="padding:12px 16px; background-color:#f1f5f9; border-bottom:1px solid #e2e8f0; font-size:13px; font-weight:700; color:#334155; text-transform:uppercase;">
                    Certificate Summary
                  </td>
                </tr>
                <tr>
                  <td style="padding:10px 16px; font-size:13px; color:#64748b; width:36%; border-bottom:1px solid #e2e8f0;">Pass ID</td>
                  <td style="padding:10px 16px; font-size:13px; font-weight:700; color:#0284c7; border-bottom:1px solid #e2e8f0;">${safeTeamId}</td>
                </tr>
                <tr>
                  <td style="padding:10px 16px; font-size:13px; color:#64748b; border-bottom:1px solid #e2e8f0;">Team Name</td>
                  <td style="padding:10px 16px; font-size:13px; font-weight:600; color:#0f172a; border-bottom:1px solid #e2e8f0;">${safeTeam}</td>
                </tr>
                ${collegeName ? `
                <tr>
                  <td style="padding:10px 16px; font-size:13px; color:#64748b; border-bottom:1px solid #e2e8f0;">College / Inst.</td>
                  <td style="padding:10px 16px; font-size:13px; font-weight:600; color:#0f172a; border-bottom:1px solid #e2e8f0;">${safeCollege}</td>
                </tr>` : ''}
                <tr>
                  <td style="padding:10px 16px; font-size:13px; color:#64748b;">Format</td>
                  <td style="padding:10px 16px; font-size:13px; font-weight:600; color:#0f172a;">300 DPI Print-Ready ${hasZip ? 'ZIP Archive' : 'Certificate'}</td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- CERTIFIED MEMBERS LIST -->
          <tr>
            <td style="padding:8px 28px 16px 28px;">
              <div style="font-size:13px; font-weight:700; color:#334155; text-transform:uppercase; margin-bottom:8px;">
                Certified Team Members (${memberCount})
              </div>
              <ul style="margin:0; padding-left:20px; font-size:13px; line-height:1.6;">
                ${membersListHtml}
              </ul>
            </td>
          </tr>

          <!-- ACCESS & CORRECTION NOTICE -->
          <tr>
            <td style="padding:0 28px 20px 28px;">
              <div style="background-color:#f0fdf4; border:1px solid #86efac; border-radius:8px; padding:14px; text-align:left;">
                <strong style="color:#166534; font-size:13px; display:block; margin-bottom:4px;">
                  How to Access &amp; Share
                </strong>
                <span style="color:#14532d; font-size:12.5px; line-height:1.55;">
                  ${hasZip
                    ? 'Download and extract the attached <strong>ZIP file</strong> to get every team member&#39;s individual high-resolution certificate, and share copies with your teammates.'
                    : 'Download and preserve the attached certificate for your records.'}
                  If any name correction is needed, reply directly to this email quoting <strong>${safeTeamId}</strong>.
                </span>
              </div>
            </td>
          </tr>

          <!-- FOOTER -->
          <tr>
            <td style="background-color:#0f172a; padding:24px; text-align:center; color:#94a3b8; font-size:12px; line-height:1.5;">
              <div style="color:#ffffff; font-weight:700; margin-bottom:4px;">
                Department of Medical Biotechnology &middot; SIMATS Engineering
              </div>
              <div>Saveetha Nagar, Thandalam, Chennai, Tamil Nadu - 602105</div>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`.trim();

    let provider = 'none';
    let errorMsg = '';
    let remainingQuota: number | undefined;
    let quotaExceeded = false;
    const idempotencyKey = `${teamId}:${claimTs}:${forceResend ? 'r' : 's'}`;

    const tryCollegeMailer = async (): Promise<void> => {
      provider = 'college_apps_script';
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const gsRes = await fetch(collegeMailerUrl, {
            method: 'POST',
            redirect: 'follow',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              secret: collegeMailerSecret,
              idempotencyKey,
              to: recipientEmail,
              senderName: senderDisplayName,
              leaderName,
              teamName,
              teamId,
              eventName,
              subject,
              text: textBody,
              html,
              attachments: sanitizedAttachments,
            }),
            signal: AbortSignal.timeout(30_000),
          });
          const gsRaw = await gsRes.text();
          let gsJson: { status?: string; message?: string; remainingQuota?: number } = {};
          try {
            gsJson = JSON.parse(gsRaw);
          } catch {
            gsJson = {};
          }
          if (gsRes.ok && gsJson.status === 'success') {
            sent = true;
            if (typeof gsJson.remainingQuota === 'number') remainingQuota = gsJson.remainingQuota;
            return;
          }
          if (gsJson.status === 'quota_exceeded' || gsJson.remainingQuota === 0) {
            quotaExceeded = true;
            remainingQuota = 0;
            errorMsg = gsJson.message || 'Daily College Mailer quota exhausted.';
            return;
          }
          errorMsg = gsJson.message || gsRaw.slice(0, 300) || `HTTP ${gsRes.status}`;
          if (gsRes.status < 500 && gsRes.status !== 429 && gsJson.status !== 'rate_limited') return;
        } catch (fetchErr) {
          errorMsg = String(fetchErr).slice(0, 300);
        }
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 800 + Math.floor(Math.random() * 600)));
        }
      }
      console.error('College mailer error:', errorMsg);
    };

    const tryResend = async (): Promise<void> => {
      provider = 'resend';
      const resendRes = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: fromEmail,
          to: [recipientEmail],
          subject,
          html,
          attachments: sanitizedAttachments.map((a) => ({
            filename: a.name,
            content: a.base64Data,
          })),
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (resendRes.ok) {
        sent = true;
        quotaExceeded = false;
      } else {
        errorMsg = await resendRes.text();
        console.error('Resend error:', resendRes.status, errorMsg.slice(0, 300));
      }
    };

    const tryBrevo = async (): Promise<void> => {
      provider = 'brevo';
      const [senderName, senderEmailRaw] = fromEmail.includes('<')
        ? fromEmail.replace('>', '').split('<').map((s) => s.trim())
        : [eventName, fromEmail.trim()];

      const brevoRes = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          'api-key': brevoKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sender: { name: senderName, email: senderEmailRaw },
          to: [{ email: recipientEmail, name: leaderName }],
          subject,
          htmlContent: html,
          attachment: sanitizedAttachments.map((a) => ({
            name: a.name,
            content: a.base64Data,
          })),
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (brevoRes.ok) {
        sent = true;
        quotaExceeded = false;
      } else {
        errorMsg = await brevoRes.text();
        console.error('Brevo error:', brevoRes.status, errorMsg.slice(0, 300));
      }
    };

    if (collegeMailerUrl && collegeMailerSecret && collegeMailerUrl.startsWith('https://script.google.com/macros/s/')) {
      await tryCollegeMailer();
      if (!sent && quotaExceeded && resendKey) {
        await tryResend();
      } else if (!sent && quotaExceeded && brevoKey) {
        await tryBrevo();
      }
    } else if (resendKey) {
      await tryResend();
    } else if (brevoKey) {
      await tryBrevo();
    } else {
      return respond({
        success: false,
        code: 'NO_PROVIDER',
        message: 'Email provider is not configured on the Edge Function.',
      }, 501);
    }

    const auditFlags = [
      !isStandardEligible && isExternalPaidEligible ? 'ext_paid' : '',
      !isTeamEligible && allowIneligible ? 'override' : '',
      forceResend ? 'resend' : '',
    ].filter(Boolean);
    const loggedProvider = auditFlags.length > 0 ? `${provider}:${auditFlags.join(',')}` : provider;

    const { error: logErr } = await adminClient.from('email_dispatch_log').insert({
      team_id: teamId,
      recipient_email: recipientEmail,
      provider: loggedProvider,
      status: sent ? 'sent' : 'failed',
      error_message: sent ? null : errorMsg.slice(0, 500),
      dispatched_by: actorEmail,
    });
    if (logErr) {
      console.error('email_dispatch_log insert failed:', logErr.message);
    }

    if (sent && forceResend) {
      await adminClient
        .from('teams')
        .update({ certificate_emailed_at: new Date().toISOString() })
        .eq('team_id', teamId);
    }
    if (sent && (allowIneligible || allowWithoutFeedback || forceResend)) {
      await recordSecurityAlert(adminClient, {
        severity: 'warning',
        category: 'cert_admin_override',
        actorEmail,
        actorRole,
        targetType: 'teams',
        targetId: teamId,
        summary: `Admin override used for certificate dispatch on team ${teamId}.`,
        metadata: { allowIneligible, allowWithoutFeedback, forceResend },
      });
    }

    return respond(
      {
        success: sent,
        code: quotaExceeded ? 'QUOTA_EXCEEDED' : undefined,
        provider: loggedProvider,
        remainingQuota,
        message: sent
          ? `${forceResend ? 'Resent' : 'Delivered'} ${hasZip ? 'certificate ZIP' : `${sanitizedAttachments.length} certificate(s)`} to ${recipientEmail} via ${provider}${
              !isTeamEligible && allowIneligible ? ' [admin override]' : ''
            }${typeof remainingQuota === 'number' ? ` (${remainingQuota} emails left today)` : ''}.`
          : quotaExceeded
            ? 'Daily College Mailer quota exhausted (0 emails left today). Remaining teams paused.'
            : 'Email provider rejected the dispatch request. Check Edge Function logs for details.',
      },
      sent ? 200 : quotaExceeded ? 429 : 502
    );
    } finally {
      if (claimed && !sent) {
        try {
          await adminClient
            .from('teams')
            .update({ certificate_emailed_at: prevEmailedAt })
            .eq('team_id', teamId)
            .eq('certificate_emailed_at', claimTs);
        } catch {}
      }
    }
  } catch (err) {
    console.error('send-certificate-email error:', err);
    return respond({ success: false, message: 'Internal error while dispatching certificates.' }, 500);
  }
});
