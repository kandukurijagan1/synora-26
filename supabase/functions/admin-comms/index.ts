// Supabase Edge Function: Two-Way Admin Communication, Support Tickets & Event Alerts
// Dispatches reliable email confirmations + in-app Support Inbox + live pings,
// plus OPTIONAL Telegram alerts configured strictly via Supabase Edge Function Secrets
// (`TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` — never hardcoded in source or Git).
//
// Actions:
//   - submit_ticket      (Public or signed-in; rate-limited via consume_rate_limit)
//                        Saves ticket, emails Admin (Reply-To: reporter), emails receipt,
//                        and sends an optional Telegram alert if secrets are set.
//   - reply_ticket       (Admin/Coordinator JWT required)
//                        Saves reply, emails reporter (Reply-To: actor), sends live in-app ping,
//                        and posts an optional Telegram confirmation if secrets are set.
//   - notify_admin_event (Signed-in or heavily rate-limited registration/error events)
//                        Sends immediate structured confirmation/alert email + optional Telegram alert.
//
// Deploy:
//   supabase functions deploy admin-comms --no-verify-jwt
//   (Enforces strict JWT + DB RBAC inside the function for reply_ticket and privileged actions.)

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

const DEFAULT_ALLOWED_ORIGINS = new Set([
  'https://kandukurijagan1.github.io',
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
        : 'https://kandukurijagan1.github.io';
  return {
    'Access-Control-Allow-Origin': allowed,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  };
}

const MAX_BODY_BYTES = 32 * 1024; // 32 KB max JSON payload
const ALLOWED_CATEGORIES = new Set([
  'registration',
  'payment',
  'pass',
  'technical',
  'change_request',
  'other',
]);
const ALLOWED_URGENCIES = new Set(['low', 'normal', 'high', 'urgent']);
const ALLOWED_REPLY_STATUSES = new Set(['in_progress', 'answered', 'resolved', 'closed']);
const ALLOWED_EVENTS = new Set([
  'new_registration',
  'team_addon_payment',
  'registration_closed',
  'registration_reopened',
  'payment_issue',
  'mentor_request',
  'project_submitted',
  'critical_error',
  'user_logged_in',
  'reg_step_completed',
  'user_left',
  'attendance_marked',
  'duplicate_scan',
  'pass_lookup',
]);
// High-frequency live-activity events go straight to Telegram only (keeps email inbox & Brevo quota clean)
const TELEGRAM_ONLY_EVENTS = new Set([
  'user_logged_in',
  'reg_step_completed',
  'user_left',
  'attendance_marked',
  'duplicate_scan',
  'pass_lookup',
]);
const STAFF_ROLES = new Set(['admin', 'coordinator']);
const EMAIL_REGEX = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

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

function escapeHtml(input: string): string {
  return String(input || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function stripHeaderBreaks(input: string): string {
  return String(input || '').replace(/[\r\n]+/g, ' ').trim();
}

function jsonResponse(
  body: Record<string, unknown>,
  status: number,
  corsHeaders: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function generateTicketCode(): string {
  const charset = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const buf = new Uint8Array(8);
  crypto.getRandomValues(buf);
  let a = '';
  let b = '';
  for (let i = 0; i < 4; i++) {
    a += charset[buf[i] % charset.length];
    b += charset[buf[i + 4] % charset.length];
  }
  return `SUP-${a}-${b}`;
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function checkLimit(
  adminClient: ReturnType<typeof createClient>,
  namespace: string,
  identifier: string,
  maxHits: number,
  windowSeconds: number
): Promise<{ ok: boolean; status?: number; message?: string }> {
  const hash = await sha256Hex(`${namespace}:${identifier}`);
  const { data, error } = await adminClient.rpc('consume_rate_limit', {
    p_bucket_key: `${namespace}:${hash}`,
    p_max_hits: maxHits,
    p_window_seconds: windowSeconds,
  });
  if (error || !data || typeof data !== 'object') {
    console.error('admin-comms rate limiter error:', error?.message || 'invalid response');
    return {
      ok: false,
      status: 503,
      message: 'Messaging service protection temporarily unavailable. Please retry shortly.',
    };
  }
  if ((data as { allowed?: boolean }).allowed !== true) {
    return {
      ok: false,
      status: 429,
      message: 'Too many messages sent recently. Please wait a few minutes and try again.',
    };
  }
  return { ok: true };
}

async function sendTelegramAlert(params: {
  title: string;
  lines: string[];
}): Promise<boolean> {
  const token = (Deno.env.get('TELEGRAM_BOT_TOKEN') || '').trim();
  const chatIdRaw = (Deno.env.get('TELEGRAM_CHAT_ID') || '').trim();
  if (!token || !chatIdRaw) return false;

  // Support single or comma-separated chat IDs configured via secret
  const chatIds = chatIdRaw
    .split(',')
    .map((id) => id.trim())
    .filter((id) => /^-?\d{5,20}$/.test(id));
  if (chatIds.length === 0) return false;

  const safeText = [
    `<b>${escapeHtml(stripHeaderBreaks(params.title).slice(0, 160))}</b>`,
    '',
    ...params.lines.map((line) => escapeHtml(String(line || '').slice(0, 600))),
  ]
    .join('\n')
    .slice(0, 3900);

  let sentAny = false;
  for (const chatId of chatIds) {
    try {
      const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text: safeText,
          parse_mode: 'HTML',
          disable_web_page_preview: true,
        }),
      });
      if (res.ok) {
        sentAny = true;
      } else {
        console.error('admin-comms telegram error:', res.status);
      }
    } catch {
      console.error('admin-comms telegram exception');
    }
  }
  return sentAny;
}

async function lookupLeaderContact(
  adminClient: ReturnType<typeof createClient>,
  teamId: string | null,
  verifiedEmail?: string | null
): Promise<{
  teamId: string;
  teamName: string;
  leaderName: string;
  leaderPhone: string;
  college: string;
} | null> {
  try {
    if (teamId) {
      const { data } = await adminClient
        .from('teams')
        .select('team_id, team_name, leader_name, leader_phone, college')
        .eq('team_id', teamId)
        .maybeSingle();
      if (data) {
        return {
          teamId: String(data.team_id || ''),
          teamName: String(data.team_name || ''),
          leaderName: String(data.leader_name || ''),
          leaderPhone: String(data.leader_phone || '').trim(),
          college: String(data.college || ''),
        };
      }
    }
    const cleanEmail = String(verifiedEmail || '').trim().toLowerCase();
    if (cleanEmail && EMAIL_REGEX.test(cleanEmail)) {
      const { data } = await adminClient
        .from('teams')
        .select('team_id, team_name, leader_name, leader_phone, college')
        .ilike('leader_email', cleanEmail)
        .order('registered_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (data) {
        return {
          teamId: String(data.team_id || ''),
          teamName: String(data.team_name || ''),
          leaderName: String(data.leader_name || ''),
          leaderPhone: String(data.leader_phone || '').trim(),
          college: String(data.college || ''),
        };
      }
    }
  } catch {}
  return null;
}

async function resolveAdminRecipients(
  adminClient: ReturnType<typeof createClient>
): Promise<string[]> {
  const envRecipients = (Deno.env.get('ADMIN_ALERT_EMAIL') || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter((e) => EMAIL_REGEX.test(e));
  if (envRecipients.length > 0) {
    return Array.from(new Set(envRecipients));
  }
  const { data } = await adminClient
    .from('organizer_access')
    .select('email')
    .eq('role', 'admin');
  const dbRecipients = (data || [])
    .map((r: { email?: string }) => String(r.email || '').trim().toLowerCase())
    .filter((e: string) => EMAIL_REGEX.test(e));
  return Array.from(new Set(dbRecipients));
}

async function sendEmail(params: {
  to: string;
  subject: string;
  text: string;
  html: string;
  replyTo?: string;
  senderName?: string;
}): Promise<{ ok: boolean; provider: string; error?: string }> {
  const to = stripHeaderBreaks(params.to).toLowerCase();
  if (!EMAIL_REGEX.test(to)) {
    return { ok: false, provider: 'none', error: 'Invalid recipient email.' };
  }
  const subject = stripHeaderBreaks(params.subject).slice(0, 180);
  const replyToRaw = params.replyTo ? stripHeaderBreaks(params.replyTo).toLowerCase() : '';
  const replyTo = replyToRaw && EMAIL_REGEX.test(replyToRaw) ? replyToRaw : undefined;
  const senderName = stripHeaderBreaks(params.senderName || "CRISPR '26 Admin Desk").slice(0, 100);

  const collegeMailerUrl = (Deno.env.get('COLLEGE_MAILER_URL') || '').trim();
  const collegeMailerSecret = (Deno.env.get('COLLEGE_MAILER_SECRET') || '').trim();
  const resendKey = (Deno.env.get('RESEND_API_KEY') || '').trim();
  const brevoKey = (Deno.env.get('BREVO_API_KEY') || '').trim();
  const fromEmail = (Deno.env.get('FROM_EMAIL') || `${senderName} <noreply@example.com>`).trim();

  // 1. Primary mailer: Google Apps Script (CollegeMailer.gs) when configured
  if (collegeMailerUrl && collegeMailerSecret) {
    try {
      const res = await fetch(collegeMailerUrl, {
        method: 'POST',
        redirect: 'follow',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          secret: collegeMailerSecret,
          allowNoAttachments: true,
          to,
          replyTo,
          senderName,
          subject,
          text: params.text,
          html: params.html,
          attachments: [],
        }),
      });
      const raw = await res.text();
      let parsed: { status?: string; message?: string } = {};
      try {
        parsed = JSON.parse(raw);
      } catch {}
      if (res.ok && parsed.status === 'success') {
        return { ok: true, provider: 'college_apps_script' };
      }
      console.error('admin-comms college mailer error:', res.status, (parsed.message || raw).slice(0, 200));
      return {
        ok: false,
        provider: 'college_apps_script',
        error: parsed.message || 'Apps Script mailer rejected notification.',
      };
    } catch (e) {
      console.error('admin-comms college mailer exception:', String(e).slice(0, 200));
      return { ok: false, provider: 'college_apps_script', error: 'Could not reach Apps Script mailer.' };
    }
  }

  // 2. Optional fallbacks (only used when CollegeMailer Apps Script secrets are not set)
  if (brevoKey) {
    try {
      const [fromNameRaw, fromAddrRaw] = fromEmail.includes('<')
        ? fromEmail.replace('>', '').split('<').map((s) => s.trim())
        : [senderName, fromEmail];
      const payload: Record<string, unknown> = {
        sender: { name: senderName || fromNameRaw, email: fromAddrRaw },
        to: [{ email: to }],
        subject,
        textContent: params.text,
        htmlContent: params.html,
      };
      if (replyTo) payload.replyTo = { email: replyTo };
      const res = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: { 'api-key': brevoKey, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.ok) return { ok: true, provider: 'brevo' };
      console.error('admin-comms brevo error:', res.status, (await res.text()).slice(0, 200));
    } catch (e) {
      console.error('admin-comms brevo exception:', String(e).slice(0, 200));
    }
  }

  if (resendKey) {
    try {
      const payload: Record<string, unknown> = {
        from: fromEmail,
        to: [to],
        subject,
        text: params.text,
        html: params.html,
      };
      if (replyTo) payload.reply_to = replyTo;
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.ok) return { ok: true, provider: 'resend' };
      console.error('admin-comms resend error:', res.status, (await res.text()).slice(0, 200));
    } catch (e) {
      console.error('admin-comms resend exception:', String(e).slice(0, 200));
    }
  }

  return { ok: false, provider: 'none', error: 'No email provider accepted the message.' };
}

function wrapEmailHtml(badge: string, heading: string, bodyHtml: string, footerNote: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width,initial-scale=1.0" /></head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:'Segoe UI',Tahoma,Geneva,Verdana,sans-serif;color:#1e293b;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:24px 0;">
    <tr><td align="center">
      <table width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e2e8f0;">
        <tr>
          <td style="background:linear-gradient(135deg,#090514 0%,#1e1035 50%,#064e3b 100%);background-color:#090514;padding:26px 28px;text-align:center;">
            <div style="font-size:11px;font-weight:700;color:#22d3ee;letter-spacing:2px;text-transform:uppercase;margin-bottom:6px;">
              CRISPR '26 &middot; SIMATS Engineering
            </div>
            <h1 style="margin:0;font-size:22px;font-weight:800;color:#ffffff;">${escapeHtml(heading)}</h1>
          </td>
        </tr>
        <tr>
          <td style="padding:24px 28px;">
            <div style="display:inline-block;background:#ecfeff;border:1px solid #a5f3fc;color:#155e75;font-size:11px;font-weight:700;padding:4px 10px;border-radius:9999px;text-transform:uppercase;letter-spacing:0.6px;margin-bottom:14px;">
              ${escapeHtml(badge)}
            </div>
            ${bodyHtml}
          </td>
        </tr>
        <tr>
          <td style="background:#0f172a;padding:18px 24px;text-align:center;color:#94a3b8;font-size:11.5px;line-height:1.5;">
            ${escapeHtml(footerNote)}
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`.trim();
}

Deno.serve(async (req: Request) => {
  const corsHeaders = buildCorsHeaders(req);
  const respond = (body: Record<string, unknown>, status: number) =>
    jsonResponse(body, status, corsHeaders);

  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return respond({ ok: false, message: 'Method not allowed.' }, 405);

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
    const adminKey = getAdminKey();
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';
    if (!supabaseUrl || !adminKey) {
      return respond({ ok: false, message: 'Messaging service is not configured.' }, 500);
    }

    const rawLength = Number(req.headers.get('content-length') || '0');
    if (rawLength > MAX_BODY_BYTES) {
      return respond({ ok: false, message: 'Message payload is too large.' }, 413);
    }
    const rawBody = await req.text();
    if (rawBody.length > MAX_BODY_BYTES) {
      return respond({ ok: false, message: 'Message payload is too large.' }, 413);
    }

    const body = JSON.parse(rawBody || '{}') as Record<string, unknown>;
    const action = String(body.action || '').trim().toLowerCase();

    const adminClient = createClient(supabaseUrl, adminKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    // Optional caller auth check (strictly required for reply_ticket and staff events)
    const authHeader = req.headers.get('authorization') || '';
    const jwt = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
    let authUser: { id: string; email: string; name: string } | null = null;
    if (jwt && jwt !== anonKey) {
      const { data: userData, error: authErr } = await adminClient.auth.getUser(jwt);
      if (!authErr && userData?.user?.email) {
        authUser = {
          id: userData.user.id,
          email: userData.user.email.trim().toLowerCase(),
          name: stripHeaderBreaks(
            String(
              userData.user.user_metadata?.full_name ||
                userData.user.user_metadata?.name ||
                userData.user.email.split('@')[0]
            )
          ).slice(0, 80),
        };
      }
    }

    const clientIp = (
      req.headers.get('cf-connecting-ip') ||
      req.headers.get('x-forwarded-for') ||
      'unknown'
    )
      .split(',')[0]
      .trim()
      .slice(0, 64);

    // ------------------------------------------------------------------------
    // ACTION 1: submit_ticket (Participant/Visitor -> Admin Inbox + Email)
    // ------------------------------------------------------------------------
    if (action === 'submit_ticket') {
      const ipLim = await checkLimit(adminClient, 'ticket_ip', clientIp, 5, 600);
      if (!ipLim.ok) return respond({ ok: false, message: ipLim.message }, ipLim.status || 429);

      const reporterEmail = (authUser?.email || String(body.email || '')).trim().toLowerCase();
      const reporterName = stripHeaderBreaks(
        authUser?.name || String(body.name || 'Participant')
      ).slice(0, 100);
      const teamIdRaw = stripHeaderBreaks(String(body.teamId || '')).toUpperCase().slice(0, 40);
      const teamId = teamIdRaw && /^[A-Z0-9-]{4,32}$/.test(teamIdRaw) ? teamIdRaw : null;
      const categoryRaw = String(body.category || 'other').trim().toLowerCase();
      const category = ALLOWED_CATEGORIES.has(categoryRaw) ? categoryRaw : 'other';
      const urgencyRaw = String(body.urgency || 'normal').trim().toLowerCase();
      const urgency = ALLOWED_URGENCIES.has(urgencyRaw) ? urgencyRaw : 'normal';
      const subject = stripHeaderBreaks(String(body.subject || '')).slice(0, 160);
      const message = String(body.message || '').trim().slice(0, 4000);
      const pageContext = stripHeaderBreaks(String(body.pageContext || 'home')).slice(0, 40);
      const suppliedPhone = stripHeaderBreaks(String(body.phone || ''))
        .replace(/[^0-9+()\- ]/g, '')
        .slice(0, 20);

      if (!EMAIL_REGEX.test(reporterEmail)) {
        return respond({ ok: false, message: 'Please provide a valid email address so the admin can reply.' }, 400);
      }
      if (subject.length < 3 || message.length < 5) {
        return respond({ ok: false, message: 'Please enter a short subject and message (at least 5 characters).' }, 400);
      }

      const emailLim = await checkLimit(adminClient, 'ticket_email', reporterEmail, 3, 600);
      if (!emailLim.ok) return respond({ ok: false, message: emailLim.message }, emailLim.status || 429);

      const ticketCode = generateTicketCode();
      const { data: inserted, error: insertErr } = await adminClient
        .from('support_tickets')
        .insert({
          ticket_code: ticketCode,
          user_id: authUser?.id || null,
          reporter_email: reporterEmail,
          reporter_name: reporterName || 'Participant',
          team_id: teamId,
          category,
          urgency,
          subject,
          message,
          page_context: pageContext,
          status: 'open',
        })
        .select('id, ticket_code, created_at')
        .single();

      if (insertErr || !inserted) {
        console.error('support_tickets insert failed:', insertErr?.message);
        return respond({ ok: false, message: 'Could not save your message. Please try again.' }, 500);
      }

      const leaderContact = await lookupLeaderContact(
        adminClient,
        teamId,
        authUser?.email || reporterEmail
      );
      const resolvedTeamId = teamId || leaderContact?.teamId || null;
      const leaderPhoneDisplay = leaderContact?.leaderPhone || suppliedPhone || '';

      const adminEmails = await resolveAdminRecipients(adminClient);
      const adminSubject = `[${ticketCode}] ${urgency.toUpperCase()} · ${category.replace('_', ' ')}: ${subject}`;
      const adminText = [
        `New Support Ticket: ${ticketCode}`,
        `From: ${reporterName} <${reporterEmail}>`,
        leaderPhoneDisplay ? `Team Leader Mobile: ${leaderPhoneDisplay}` : null,
        resolvedTeamId ? `Team ID: ${resolvedTeamId}${leaderContact?.teamName ? ` (${leaderContact.teamName})` : ''}` : null,
        leaderContact?.college ? `College: ${leaderContact.college}` : null,
        `Category: ${category} | Urgency: ${urgency} | Page: ${pageContext}`,
        `Subject: ${subject}`,
        ``,
        `Message:`,
        message,
        ``,
        `Reply directly to this email (Reply-To goes to the participant) OR answer from Organizer Desk -> Inbox.`,
      ]
        .filter((l) => l !== null)
        .join('\n');

      const adminHtml = wrapEmailHtml(
        `${urgency.toUpperCase()} · ${category.replace('_', ' ')}`,
        `New Support Request (${ticketCode})`,
        `<table width="100%" cellpadding="0" cellspacing="0" style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;margin-bottom:16px;">
          <tr><td style="padding:8px 14px;font-size:12.5px;color:#64748b;width:30%;border-bottom:1px solid #e2e8f0;">Ticket ID</td><td style="padding:8px 14px;font-size:13px;font-weight:700;color:#0284c7;border-bottom:1px solid #e2e8f0;">${escapeHtml(ticketCode)}</td></tr>
          <tr><td style="padding:8px 14px;font-size:12.5px;color:#64748b;border-bottom:1px solid #e2e8f0;">From</td><td style="padding:8px 14px;font-size:13px;color:#0f172a;border-bottom:1px solid #e2e8f0;"><strong>${escapeHtml(reporterName)}</strong> &lt;${escapeHtml(reporterEmail)}&gt;</td></tr>
          ${leaderPhoneDisplay ? `<tr><td style="padding:8px 14px;font-size:12.5px;color:#64748b;border-bottom:1px solid #e2e8f0;">Leader Mobile</td><td style="padding:8px 14px;font-size:13px;font-weight:700;font-family:monospace;color:#0f172a;border-bottom:1px solid #e2e8f0;">${escapeHtml(leaderPhoneDisplay)}</td></tr>` : ''}
          ${resolvedTeamId ? `<tr><td style="padding:8px 14px;font-size:12.5px;color:#64748b;border-bottom:1px solid #e2e8f0;">Team ID</td><td style="padding:8px 14px;font-size:13px;font-family:monospace;color:#0f172a;border-bottom:1px solid #e2e8f0;">${escapeHtml(resolvedTeamId)}${leaderContact?.teamName ? ` (${escapeHtml(leaderContact.teamName)})` : ''}</td></tr>` : ''}
          ${leaderContact?.college ? `<tr><td style="padding:8px 14px;font-size:12.5px;color:#64748b;border-bottom:1px solid #e2e8f0;">College</td><td style="padding:8px 14px;font-size:13px;color:#0f172a;border-bottom:1px solid #e2e8f0;">${escapeHtml(leaderContact.college)}</td></tr>` : ''}
          <tr><td style="padding:8px 14px;font-size:12.5px;color:#64748b;border-bottom:1px solid #e2e8f0;">Page</td><td style="padding:8px 14px;font-size:13px;color:#0f172a;border-bottom:1px solid #e2e8f0;">${escapeHtml(pageContext)}</td></tr>
          <tr><td style="padding:8px 14px;font-size:12.5px;color:#64748b;">Subject</td><td style="padding:8px 14px;font-size:13px;font-weight:600;color:#0f172a;">${escapeHtml(subject)}</td></tr>
        </table>
        <div style="background:#ffffff;border:1px solid #cbd5e1;border-radius:10px;padding:14px;font-size:13.5px;line-height:1.6;color:#0f172a;white-space:pre-wrap;">${escapeHtml(message)}</div>
        <p style="margin:16px 0 0;font-size:12.5px;color:#475569;">Hit <strong>Reply</strong> directly in your email client to answer <strong>${escapeHtml(reporterEmail)}</strong>, or open <strong>Organizer Desk &rarr; Inbox</strong> to send a reply + live on-site notification.</p>`,
        'CRISPR \'26 Admin Alert System · Automated Email Confirmation'
      );

      let anyAdminSent = false;
      let lastErr = '';
      for (const addr of adminEmails) {
        const res = await sendEmail({
          to: addr,
          subject: adminSubject,
          text: adminText,
          html: adminHtml,
          replyTo: reporterEmail,
          senderName: "CRISPR '26 Support Alert",
        });
        if (res.ok) anyAdminSent = true;
        else lastErr = res.error || res.provider;
      }

      await adminClient
        .from('support_tickets')
        .update({
          admin_email_sent: anyAdminSent,
          admin_email_error: anyAdminSent ? null : (lastErr || 'No admin recipient configured').slice(0, 280),
        })
        .eq('id', inserted.id);

      // Best-effort acknowledgement email to participant
      const userHtml = wrapEmailHtml(
        `Ticket Received · ${ticketCode}`,
        'We received your message',
        `<p style="margin:0 0 12px;font-size:14px;color:#334155;">Hello <strong>${escapeHtml(reporterName)}</strong>,</p>
         <p style="margin:0 0 14px;font-size:14px;line-height:1.6;color:#475569;">Your message has been logged with the CRISPR '26 organizing team and forwarded to the admin email. An organizer will reply shortly.</p>
         <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:12px 16px;font-size:13px;color:#0f172a;">
           <div><strong>Ticket ID:</strong> ${escapeHtml(ticketCode)}</div>
           <div style="margin-top:4px;"><strong>Subject:</strong> ${escapeHtml(subject)}</div>
         </div>`,
        'SIMATS Engineering · Department of Medical Biotechnology'
      );
      await sendEmail({
        to: reporterEmail,
        subject: `[${ticketCode}] Received: ${subject}`,
        text: `Hello ${reporterName},\n\nWe received your message (Ticket ID: ${ticketCode}). Our organizing team has been notified and will reply soon.\n\nSubject: ${subject}`,
        html: userHtml,
        replyTo: adminEmails[0],
      }).catch(() => {});

      const telegramSent = await sendTelegramAlert({
        title: `New Support Ticket · ${ticketCode} (${urgency.toUpperCase()})`,
        lines: [
          `From: ${reporterName} <${reporterEmail}>`,
          leaderPhoneDisplay ? `Mobile: ${leaderPhoneDisplay}` : '',
          resolvedTeamId ? `Team: ${resolvedTeamId}${leaderContact?.teamName ? ` (${leaderContact.teamName})` : ''}` : '',
          leaderContact?.college ? `College: ${leaderContact.college}` : '',
          `Category: ${category} | Page: ${pageContext}`,
          `Subject: ${subject}`,
          `Message: ${message.slice(0, 800)}`,
          '',
          'Reply via your email client or Organizer Desk -> Inbox.',
        ].filter(Boolean),
      });

      return respond(
        {
          ok: true,
          ticketCode,
          adminEmailSent: anyAdminSent,
          message: anyAdminSent
            ? `Message sent (${ticketCode}). Confirmation emailed to Admin and to your inbox.`
            : telegramSent
              ? `Message received (${ticketCode}). The organizing team has been notified and will reply shortly.`
              : `Message saved in Admin Inbox (${ticketCode}). Organizers will review it shortly.`,
        },
        200
      );
    }

    // ------------------------------------------------------------------------
    // ACTION 2: reply_ticket (Admin/Coordinator JWT -> Email + Live Ping)
    // ------------------------------------------------------------------------
    if (action === 'reply_ticket') {
      if (!authUser) {
        return respond({ ok: false, message: 'Sign in with Google as Admin/Coordinator first.' }, 401);
      }
      const { data: accessRow, error: accessErr } = await adminClient
        .from('organizer_access')
        .select('role')
        .eq('email', authUser.email)
        .maybeSingle();
      if (accessErr || !accessRow || !STAFF_ROLES.has(String(accessRow.role || '').toLowerCase())) {
        return respond({ ok: false, message: 'Forbidden: only Admin or Coordinator can reply to tickets.' }, 403);
      }

      const ticketId = String(body.ticketId || '').trim();
      const replyText = String(body.reply || '').trim().slice(0, 4000);
      const nextStatusRaw = String(body.status || 'answered').trim().toLowerCase();
      const nextStatus = ALLOWED_REPLY_STATUSES.has(nextStatusRaw) ? nextStatusRaw : 'answered';
      if (!/^[0-9a-f-]{36}$/i.test(ticketId) || replyText.length < 2) {
        return respond({ ok: false, message: 'Valid ticketId and reply message are required.' }, 400);
      }

      const { data: ticket, error: fetchErr } = await adminClient
        .from('support_tickets')
        .select('*')
        .eq('id', ticketId)
        .maybeSingle();
      if (fetchErr || !ticket) {
        return respond({ ok: false, message: 'Support ticket not found.' }, 404);
      }

      const nowIso = new Date().toISOString();
      const { error: updErr } = await adminClient
        .from('support_tickets')
        .update({
          admin_reply: replyText,
          replied_by: authUser.email,
          replied_at: nowIso,
          status: nextStatus,
          updated_at: nowIso,
        })
        .eq('id', ticketId);
      if (updErr) {
        return respond({ ok: false, message: 'Could not save reply.' }, 500);
      }

      const replyHtml = wrapEmailHtml(
        `Reply to ${ticket.ticket_code}`,
        'Organizer Response',
        `<p style="margin:0 0 12px;font-size:14px;color:#334155;">Hello <strong>${escapeHtml(ticket.reporter_name)}</strong>,</p>
         <p style="margin:0 0 12px;font-size:13px;color:#64748b;">Regarding: <strong>${escapeHtml(ticket.subject)}</strong> (${escapeHtml(ticket.ticket_code)})</p>
         <div style="background:#f0fdf4;border:1px solid #86efac;border-radius:10px;padding:14px 16px;font-size:14px;line-height:1.6;color:#14532d;white-space:pre-wrap;margin-bottom:14px;">${escapeHtml(replyText)}</div>
         <p style="margin:0;font-size:12.5px;color:#64748b;">Status: <strong style="text-transform:uppercase;">${escapeHtml(nextStatus.replace('_', ' '))}</strong>. Reply directly to this email if you need further help.</p>`,
        'CRISPR \'26 Organizing Committee · SIMATS Engineering'
      );

      const emailRes = await sendEmail({
        to: ticket.reporter_email,
        subject: `Re: [${ticket.ticket_code}] ${ticket.subject}`,
        text: `Hello ${ticket.reporter_name},\n\nOrganizer reply to "${ticket.subject}" (${ticket.ticket_code}):\n\n${replyText}\n\nStatus: ${nextStatus.toUpperCase()}\n\nReply directly to this email if you need further help.`,
        html: replyHtml,
        replyTo: authUser.email,
        senderName: "CRISPR '26 Organizing Committee",
      });

      // Also drop a live in-app ping (delivered on next heartbeat if the user is online!)
      try {
        await adminClient.from('user_pings').insert({
          target_email: String(ticket.reporter_email).toLowerCase(),
          target_audience: 'email',
          title: `Reply: ${ticket.ticket_code}`,
          message: replyText.slice(0, 280),
          level: nextStatus === 'resolved' ? 'info' : 'warning',
          created_by: authUser.email,
          expires_at: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
        });
      } catch {}

      await sendTelegramAlert({
        title: `Ticket Replied · ${ticket.ticket_code} (${nextStatus.toUpperCase()})`,
        lines: [
          `By: ${authUser.email}`,
          `To: ${ticket.reporter_email}`,
          `Reply: ${replyText.slice(0, 500)}`,
        ],
      }).catch(() => {});

      return respond(
        {
          ok: true,
          emailSent: emailRes.ok,
          message: emailRes.ok
            ? `Reply saved, emailed to ${ticket.reporter_email}, and pushed live on-site.`
            : `Reply saved and pushed live on-site (email delivery failed via ${emailRes.provider}).`,
        },
        200
      );
    }

    // ------------------------------------------------------------------------
    // ACTION 3: notify_admin_event (System Confirmation / Issue Alert Email)
    // ------------------------------------------------------------------------
    if (action === 'notify_admin_event') {
      const eventType = String(body.eventType || '').trim().toLowerCase();
      if (!ALLOWED_EVENTS.has(eventType)) {
        return respond({ ok: false, message: 'Unsupported eventType.' }, 400);
      }

      const isTelegramOnly = TELEGRAM_ONLY_EVENTS.has(eventType);
      const ipLim = isTelegramOnly
        ? await checkLimit(adminClient, 'tel_act_ip', clientIp, 60, 600)
        : await checkLimit(adminClient, 'alert_ip', clientIp, 10, 600);
      if (!ipLim.ok) return respond({ ok: false, message: ipLim.message }, ipLim.status || 429);

      // Gate admin-only state-change confirmations to verified staff
      if (eventType === 'registration_closed' || eventType === 'registration_reopened') {
        if (!authUser) return respond({ ok: false, message: 'Authentication required.' }, 401);
        const { data: accessRow } = await adminClient
          .from('organizer_access')
          .select('role')
          .eq('email', authUser.email)
          .maybeSingle();
        if (!accessRow || !STAFF_ROLES.has(String(accessRow.role || '').toLowerCase())) {
          return respond({ ok: false, message: 'Forbidden.' }, 403);
        }
      }

      const title = stripHeaderBreaks(String(body.title || eventType.replace(/_/g, ' '))).slice(0, 140);
      const summary = String(body.summary || '').trim().slice(0, 2000);
      const replyToCandidate = authUser?.email || String(body.replyTo || '').trim().toLowerCase();
      const replyTo = EMAIL_REGEX.test(replyToCandidate) ? replyToCandidate : undefined;
      const evtContact = authUser?.email
        ? await lookupLeaderContact(adminClient, null, authUser.email)
        : null;

      if (isTelegramOnly) {
        const telegramSent = await sendTelegramAlert({
          title,
          lines: [
            summary || eventType.replace(/_/g, ' ').toUpperCase(),
            evtContact?.teamId ? `Team: ${evtContact.teamId} (${evtContact.teamName})` : '',
            evtContact?.leaderPhone ? `Leader Mobile: ${evtContact.leaderPhone}` : '',
            replyTo ? `User: ${replyTo}` : '',
          ].filter(Boolean),
        });
        return respond(
          {
            ok: telegramSent,
            emailSent: false,
            message: telegramSent ? 'Admin notified.' : 'Notification skipped.',
          },
          telegramSent ? 200 : 202
        );
      }

      const adminEmails = await resolveAdminRecipients(adminClient);
      if (adminEmails.length === 0) {
        return respond({ ok: false, message: 'No admin alert recipient configured.' }, 404);
      }

      const detailsHtml = wrapEmailHtml(
        eventType.replace(/_/g, ' ').toUpperCase(),
        title,
        `<div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:14px 16px;font-size:13.5px;line-height:1.6;color:#0f172a;white-space:pre-wrap;">${escapeHtml(summary || 'Event confirmation recorded.')}</div>
         ${replyTo ? `<p style="margin:14px 0 0;font-size:12.5px;color:#475569;">Triggered by / Reply-To: <strong>${escapeHtml(replyTo)}</strong></p>` : ''}`,
        'CRISPR \'26 Automated Admin Confirmation Email'
      );

      let sentAny = false;
      for (const addr of adminEmails) {
        const res = await sendEmail({
          to: addr,
          subject: `[CRISPR '26] ${title}`,
          text: `${title}\n\n${summary}${replyTo ? `\n\nReply-To: ${replyTo}` : ''}`,
          html: detailsHtml,
          replyTo,
          senderName: "CRISPR '26 Event Alerts",
        });
        if (res.ok) sentAny = true;
      }

      const telegramSent = await sendTelegramAlert({
        title: `[CRISPR '26] ${title}`,
        lines: [
          `Event: ${eventType.replace(/_/g, ' ').toUpperCase()}`,
          summary || 'Event confirmation recorded.',
          replyTo ? `Reply-To / Actor: ${replyTo}` : '',
        ].filter(Boolean),
      });

      const delivered = sentAny || telegramSent;
      return respond(
        {
          ok: delivered,
          emailSent: sentAny,
          message: delivered ? 'Admin notified.' : 'Notification dispatch failed.',
        },
        delivered ? 200 : 502
      );
    }

    // ------------------------------------------------------------------------
    // ACTION 4: resend_registration_email (Admin/Coordinator JWT -> Exact Pass Email)
    // ------------------------------------------------------------------------
    if (action === 'resend_registration_email') {
      if (!authUser) {
        return respond({ ok: false, message: 'Sign in with Google as Admin/Coordinator first.' }, 401);
      }
      const { data: accessRow, error: accessErr } = await adminClient
        .from('organizer_access')
        .select('role')
        .eq('email', authUser.email)
        .maybeSingle();
      if (accessErr || !accessRow || !STAFF_ROLES.has(String(accessRow.role || '').toLowerCase())) {
        return respond({ ok: false, message: 'Only authorized organizers can resend registration emails.' }, 403);
      }

      const actorLim = await checkLimit(adminClient, 'resend_mail_actor', authUser.email, 30, 600);
      if (!actorLim.ok) return respond({ ok: false, message: actorLim.message }, actorLim.status || 429);

      const teamId = stripHeaderBreaks(String(body.teamId || '')).toUpperCase().slice(0, 40);
      if (!teamId || !/^[A-Z0-9-]{4,32}$/.test(teamId)) {
        return respond({ ok: false, message: 'Valid Pass / Team ID is required.' }, 400);
      }

      const teamLim = await checkLimit(adminClient, 'resend_mail_team', teamId, 3, 600);
      if (!teamLim.ok) {
        return respond(
          { ok: false, message: 'Confirmation email was already resent recently for this team. Please wait a few minutes.' },
          teamLim.status || 429
        );
      }

      const { data: teamRow, error: teamErr } = await adminClient
        .from('teams')
        .select('team_id, team_name, college, college_type, leader_name, leader_email, leader_phone, members, member_details')
        .eq('team_id', teamId)
        .maybeSingle();
      if (teamErr || !teamRow) {
        return respond({ ok: false, message: `Team "${teamId}" was not found.` }, 404);
      }

      const leaderEmail = String(teamRow.leader_email || '').trim().toLowerCase();
      if (!EMAIL_REGEX.test(leaderEmail)) {
        return respond({ ok: false, message: 'This team does not have a valid Team Leader email address.' }, 400);
      }

      const teamName = stripHeaderBreaks(String(teamRow.team_name || 'CRISPR Team'));
      const leaderName = stripHeaderBreaks(String(teamRow.leader_name || 'Team Leader'));
      const collegeType = String(teamRow.college_type || '').toLowerCase();
      const college = collegeType === 'internal'
        ? 'SIMATS Engineering'
        : stripHeaderBreaks(String(teamRow.college || 'External College'));

      const memberNames: string[] = [];
      if (Array.isArray(teamRow.member_details) && teamRow.member_details.length > 0) {
        for (const m of teamRow.member_details) {
          const n = stripHeaderBreaks(String((m as { name?: string })?.name || ''));
          if (n) memberNames.push(n);
        }
      } else if (Array.isArray(teamRow.members)) {
        for (const m of teamRow.members) {
          const n = stripHeaderBreaks(String(m || ''));
          if (n) memberNames.push(n);
        }
      }

      const rawBasePassUrl = (Deno.env.get('APPS_SCRIPT_URL') || '').trim();
      const passUrl = /^https:\/\/script\.google\.com\/macros\/s\//i.test(rawBasePassUrl)
        ? `${rawBasePassUrl}?action=pass&id=${encodeURIComponent(teamId)}`
        : `https://synorahackathon.netlify.app/?pass=${encodeURIComponent(teamId)}#pass`;
      const qrImgSrc = `https://quickchart.io/qr?size=350&margin=1&text=${encodeURIComponent(passUrl)}`;

      const membersListHtml = memberNames
        .map((n, idx) => `<li style="margin-bottom:6px; color:#334155;"><strong>Member ${idx + 1}:</strong> ${escapeHtml(n)}</li>`)
        .join('');

      const subject = `CRISPR '26 Official Entry Pass & Receipt - Team ${teamName} [${teamId}]`;
      const htmlBody = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin:0; padding:0; background-color:#f1f5f9; font-family:'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; color:#1e293b;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#f1f5f9; padding:24px 0;">
    <tr>
      <td align="center">
        <table width="100%" cellpadding="0" cellspacing="0" style="max-width:600px; background-color:#ffffff; border-radius:16px; overflow:hidden; box-shadow:0 10px 25px rgba(0,0,0,0.08); border:1px solid #e2e8f0;">
          <tr>
            <td style="background: linear-gradient(135deg, #090514 0%, #1e1035 50%, #064e3b 100%); background-color:#090514; padding: 36px 28px; text-align: center;">
              <div style="font-size: 13px; font-weight: 700; color: #06b6d4; letter-spacing: 2px; text-transform: uppercase; margin-bottom: 8px;">
                SIMATS Engineering &middot; Department of Medical Biotechnology
              </div>
              <h1 style="margin: 0; font-size: 32px; font-weight: 800; color: #ffffff; letter-spacing: -0.5px;">
                CRISPR '26
              </h1>
              <p style="margin: 8px 0 0 0; font-size: 14px; color: #cbd5e1;">
                National Level Hands-on Workshop &middot; Sponsored by IET
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding: 28px 28px 12px 28px;">
              <div style="display:inline-block; background-color:#ecfdf5; border:1px solid #a7f3d0; color:#065f46; font-size:12px; font-weight:700; padding:4px 12px; border-radius:9999px; text-transform:uppercase; letter-spacing:0.5px; margin-bottom:16px;">
                &#9989; Registration Verified &middot; ID: ${escapeHtml(teamId)}
              </div>
              <h2 style="margin:0 0 12px 0; font-size:20px; color:#0f172a;">
                Hello ${escapeHtml(leaderName)},
              </h2>
              <p style="margin:0; font-size:15px; line-height:1.6; color:#475569;">
                Congratulations! Your team <strong>${escapeHtml(teamName)}</strong> has been officially confirmed for <strong>CRISPR '26</strong>.
              </p>
            </td>
          </tr>
          <tr>
            <td align="center" style="padding: 12px 28px;">
              <table width="100%" cellpadding="0" cellspacing="0" style="background: linear-gradient(180deg, #f8fafc 0%, #ffffff 100%); border: 2px solid #06b6d4; border-radius: 16px; padding: 20px; text-align: center;">
                <tr>
                  <td align="center">
                    <div style="font-size: 12px; font-weight: 800; color: #0284c7; text-transform: uppercase; letter-spacing: 1.5px; margin-bottom: 4px;">
                      OFFICIAL VENUE ENTRY PASS
                    </div>
                    <div style="font-size: 19px; font-weight: 800; color: #0f172a; margin-bottom: 12px;">
                      ${escapeHtml(teamName)} <span style="color:#0284c7; font-size:15px;">(${escapeHtml(teamId)})</span>
                    </div>
                    <div style="background: #ffffff; padding: 10px; border-radius: 12px; border: 1px solid #cbd5e1; display: inline-block; margin-bottom: 10px;">
                      <img src="${escapeHtml(qrImgSrc)}" alt="CRISPR 26 Desk QR Pass" width="220" height="220" style="display: block; border-radius: 4px;" />
                    </div>
                    <div style="font-size: 13px; font-weight: 700; color: #059669; letter-spacing: 0.5px;">
                      &#10003; SCAN AT REGISTRATION DESK FOR CHECK-IN
                    </div>
                    <div style="margin-top: 8px;">
                      <a href="${escapeHtml(passUrl)}" target="_blank" style="display:inline-block; background-color:#0284c7; color:#ffffff; font-size:12px; font-weight:700; text-decoration:none; padding:8px 18px; border-radius:6px;">
                        View Live Web Pass &amp; Attendance Status
                      </a>
                    </div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding: 12px 28px;">
              <table width="100%" cellpadding="0" cellspacing="0" style="background-color: #f8fafc; border-radius: 12px; border: 1px solid #e2e8f0; overflow: hidden;">
                <tr>
                  <td colspan="2" style="padding: 12px 16px; background-color: #f1f5f9; border-bottom: 1px solid #e2e8f0; font-size: 13px; font-weight: 700; color: #334155; text-transform: uppercase;">
                    Registration Summary
                  </td>
                </tr>
                <tr>
                  <td style="padding: 10px 16px; font-size: 13px; color: #64748b; width: 35%; border-bottom: 1px solid #e2e8f0;">Pass ID</td>
                  <td style="padding: 10px 16px; font-size: 13px; font-weight: 700; color: #0284c7; border-bottom: 1px solid #e2e8f0;">${escapeHtml(teamId)}</td>
                </tr>
                <tr>
                  <td style="padding: 10px 16px; font-size: 13px; color: #64748b; border-bottom: 1px solid #e2e8f0;">Team Name</td>
                  <td style="padding: 10px 16px; font-size: 13px; font-weight: 600; color: #0f172a; border-bottom: 1px solid #e2e8f0;">${escapeHtml(teamName)}</td>
                </tr>
                <tr>
                  <td style="padding: 10px 16px; font-size: 13px; color: #64748b; border-bottom: 1px solid #e2e8f0;">College / Inst.</td>
                  <td style="padding: 10px 16px; font-size: 13px; font-weight: 600; color: #0f172a; border-bottom: 1px solid #e2e8f0;">${escapeHtml(college)}</td>
                </tr>
                <tr>
                  <td style="padding: 10px 16px; font-size: 13px; color: #64748b; border-bottom: 1px solid #e2e8f0;">Workshop Date</td>
                  <td style="padding: 10px 16px; font-size: 13px; font-weight: 700; color: #0284c7; border-bottom: 1px solid #e2e8f0;">November 20, 2026 &middot; 08:30 AM IST</td>
                </tr>
                <tr>
                  <td style="padding: 10px 16px; font-size: 13px; color: #64748b;">Venue</td>
                  <td style="padding: 10px 16px; font-size: 13px; font-weight: 600; color: #0f172a;">RB Seminar Hall, SIMATS Engineering, Chennai</td>
                </tr>
              </table>
            </td>
          </tr>
          ${membersListHtml ? `<tr><td style="padding: 8px 28px 16px 28px;"><div style="font-size: 13px; font-weight: 700; color: #334155; text-transform: uppercase; margin-bottom: 8px;">Registered Co-Delegates</div><ul style="margin: 0; padding-left: 20px; font-size: 13px; line-height: 1.6;">${membersListHtml}</ul></td></tr>` : ''}
          <tr>
            <td style="padding: 0 28px 16px 28px;">
              <div style="background-color: #f0fdf4; border: 1px solid #86efac; border-radius: 8px; padding: 14px; text-align: left;">
                <strong style="color: #166534; font-size: 13px; display: block; margin-bottom: 4px;">Mandatory Check-In Requirement</strong>
                <span style="color: #14532d; font-size: 12.5px; line-height: 1.5;"><strong>All students must bring their official college ID cards</strong> and downloaded digital pass for reception check-in &amp; IET certificate verification.</span>
              </div>
            </td>
          </tr>
          <tr>
            <td style="background-color: #0f172a; padding: 24px; text-align: center; color: #94a3b8; font-size: 12px; line-height: 1.5;">
              <div style="color: #ffffff; font-weight: 700; margin-bottom: 4px;">Department of Medical Biotechnology &middot; SIMATS Engineering</div>
              <div>Saveetha Nagar, Thandalam, Chennai, Tamil Nadu - 602105</div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

      const plainBody =
        `Dear ${leaderName},\n\n` +
        `Your team ${teamName} [Pass ID: ${teamId}] is confirmed for CRISPR '26!\n\n` +
        `Workshop Date: November 20, 2026\n` +
        `Reporting Time: 08:30 AM IST\n` +
        `Venue: RB Seminar Hall, SIMATS Engineering, Chennai.\n\n` +
        `MANDATORY: All students must bring their official physical college ID cards and laptops.\n\n` +
        `Live Pass Link: ${passUrl}\n\n` +
        `Department of Medical Biotechnology,\nSIMATS Engineering.`;

      const adminEmails = await resolveAdminRecipients(adminClient);
      const sendRes = await sendEmail({
        to: leaderEmail,
        subject,
        text: plainBody,
        html: htmlBody,
        replyTo: adminEmails[0] || authUser.email,
        senderName: "CRISPR '26 Organizing Committee",
      });

      if (!sendRes.ok) {
        return respond(
          {
            ok: false,
            emailSent: false,
            message: sendRes.error || 'Apps Script mailer rejected dispatch. Check COLLEGE_MAILER_URL and COLLEGE_MAILER_SECRET in Supabase Secrets.',
          },
          502
        );
      }

      return respond(
        {
          ok: true,
          emailSent: true,
          sentTo: leaderEmail,
          teamId,
          message: `Official confirmation email resent to ${leaderEmail} (${teamId}).`,
        },
        200
      );
    }

    return respond({ ok: false, message: 'Unknown action.' }, 400);
  } catch (err) {
    console.error('admin-comms error:', err);
    return respond({ ok: false, message: 'Internal messaging error.' }, 500);
  }
});
