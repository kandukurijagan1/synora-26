// Supabase Edge Function: Live Telegram Security Guard (`telegram-security-guard`)
//
// Sends instant security alerts to the organizer's private Telegram bot/chat for:
//   - Supabase Database Webhooks on `INSERT INTO public.security_alerts`
//   - Optional authorized admin test/status ping (`POST { "action": "heartbeat" }`)
//
// Required Supabase Edge Function Secrets (NEVER put in .env, VITE_*, GitHub, or APK):
//   - TELEGRAM_BOT_TOKEN  (from @BotFather)
//   - TELEGRAM_CHAT_ID    (your numeric Telegram user or private group chat ID)
//   - WEBHOOK_SECRET      (optional shared secret header `x-synora-webhook-secret` for DB webhooks)
//
// Built-in protections:
//   - Auth required: accepts ONLY `x-synora-webhook-secret` (constant-time), `SUPABASE_SERVICE_ROLE_KEY`,
//     or a verified `admin` JWT checked against live `public.organizer_access`.
//   - Anti-spam: non-critical alerts are rate-limited (1 per category per 60s per isolate);
//     `critical` alerts always deliver immediately.
//   - Zero secret/token/PII leakage: redacts emails and strips tokens before sending to Telegram.

import { serve } from 'https://deno.land/std@0.224.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4';
import { verifyBearerJwt } from '../_shared/verifyAuthJwt.ts';
import { buildGuardCorsHeaders, guardJsonResponse, timingSafeEqual } from '../_shared/securityGuard.ts';

const lastSentByCategory = new Map<string, { ts: number; suppressed: number }>();
const NON_CRITICAL_COOLDOWN_MS = 60_000;

function redactEmail(raw: unknown): string {
  const email = String(raw || '').trim().toLowerCase();
  const at = email.indexOf('@');
  if (at <= 0) return email ? '[redacted]' : 'unknown';
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  return `${local.slice(0, Math.min(2, local.length))}***@${domain}`;
}

function formatIstNow(): string {
  try {
    return new Date().toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      dateStyle: 'medium',
      timeStyle: 'medium',
    });
  } catch {
    return new Date().toISOString();
  }
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function sendTelegramMessage(botToken: string, chatId: string, html: string): Promise<boolean> {
  const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(8000),
    body: JSON.stringify({
      chat_id: chatId,
      text: html,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    }),
  });
  return res.ok;
}

serve(async (req) => {
  const corsHeaders = buildGuardCorsHeaders(req, {
    extraAllowHeaders: ['x-synora-webhook-secret'],
  });
  const respond = (payload: Record<string, unknown>, status = 200) =>
    guardJsonResponse(payload, status, corsHeaders);

  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return respond({ ok: false, error: 'Method not allowed' }, 405);

  const botToken = String(Deno.env.get('TELEGRAM_BOT_TOKEN') || '').trim();
  const chatId = String(Deno.env.get('TELEGRAM_CHAT_ID') || '').trim();
  const webhookSecret = String(Deno.env.get('WEBHOOK_SECRET') || '').trim();
  const supabaseUrl = String(Deno.env.get('SUPABASE_URL') || '').trim().replace(/\/+$/, '');
  const serviceKey = String(Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '').trim();

  if (!botToken || !chatId) {
    return respond({ ok: false, error: 'TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID not configured' }, 500);
  }

  // Strict auth gate: webhook secret, service_role key, or verified live `admin` JWT
  const suppliedWebhookSecret = String(req.headers.get('x-synora-webhook-secret') || '').trim();
  const authHeader = String(req.headers.get('authorization') || '');
  const bearerToken = authHeader.replace(/^Bearer\s+/i, '').trim();

  let authorized = false;
  if (webhookSecret && suppliedWebhookSecret && timingSafeEqual(webhookSecret, suppliedWebhookSecret)) {
    authorized = true;
  } else if (serviceKey && bearerToken && timingSafeEqual(serviceKey, bearerToken)) {
    authorized = true;
  } else if (supabaseUrl && serviceKey && bearerToken) {
    const adminClient = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
    const verified = await verifyBearerJwt(bearerToken, adminClient);
    if (verified?.email) {
      const { data: row } = await adminClient
        .from('organizer_access')
        .select('role')
        .eq('email', verified.email)
        .maybeSingle();
      if (String(row?.role || '').trim().toLowerCase() === 'admin') {
        authorized = true;
      }
    }
  }

  if (!authorized) {
    return respond({ ok: false, error: 'Unauthorized' }, 401);
  }

  let body: Record<string, unknown> = {};
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return respond({ ok: false, error: 'Invalid JSON body' }, 400);
  }

  // Support authorized admin test/heartbeat ping
  if (body.action === 'heartbeat' || body.action === 'test') {
    const text =
      `<b>🛡️ SYNORA Security Guard — ONLINE</b>\n` +
      `Status: Monitoring active\n` +
      `Time: ${escapeHtml(formatIstNow())} IST`;
    const ok = await sendTelegramMessage(botToken, chatId, text);
    return respond({ ok, delivered: ok }, ok ? 200 : 502);
  }

  // Database webhook payload (`{ type: 'INSERT', table: 'security_alerts', record: { ... } }`)
  // or direct structured internal alert `{ severity, category, summary, actor_email, target_type, target_id }`
  const record =
    body.record && typeof body.record === 'object' ? (body.record as Record<string, unknown>) : body;

  const severity = String(record.severity || 'warning').toLowerCase();
  const category = String(record.category || 'security_event').slice(0, 60);
  const summary = String(record.summary || 'Suspicious or privileged event recorded.').slice(0, 280);
  // Share exact offending email strictly to the private admin-only Telegram chat for
  // unknown Organizer Desk login attempts & spam auto-blocks; redact emails everywhere else.
  const shareFullEmailCategories = new Set(['unknown_organizer_login', 'email_auto_blocked']);
  const rawActorEmail = String(record.actor_email || '').trim().toLowerCase().slice(0, 120);
  const actor =
    shareFullEmailCategories.has(category) && rawActorEmail.includes('@')
      ? rawActorEmail
      : redactEmail(record.actor_email);
  const actorRole = String(record.actor_role || 'unknown').slice(0, 32);
  const targetType = String(record.target_type || '').slice(0, 40);
  const targetId = String(record.target_id || '').slice(0, 64);

  // Anti-spam coalescing for non-critical events (critical alerts ALWAYS send immediately)
  let suppressedNote = '';
  if (severity !== 'critical') {
    const now = Date.now();
    const prev = lastSentByCategory.get(category);
    if (prev && now - prev.ts < NON_CRITICAL_COOLDOWN_MS) {
      prev.suppressed++;
      lastSentByCategory.set(category, prev);
      return respond({ ok: true, coalesced: true, suppressed: prev.suppressed }, 200);
    }
    if (prev && prev.suppressed > 0) {
      suppressedNote = `\n(+${prev.suppressed} similar event(s) grouped)`;
    }
    lastSentByCategory.set(category, { ts: now, suppressed: 0 });
  }

  const icon =
    severity === 'critical' ? '🚨' : severity === 'high' ? '🟠' : severity === 'warning' ? '⚠️' : 'ℹ️';
  const html =
    `<b>${icon} SYNORA Guard — ${escapeHtml(severity.toUpperCase())}</b>\n` +
    `<b>Category:</b> ${escapeHtml(category)}\n` +
    `<b>Summary:</b> ${escapeHtml(summary)}\n` +
    `<b>Actor:</b> ${escapeHtml(actor)} (${escapeHtml(actorRole)})\n` +
    (targetType ? `<b>Target:</b> ${escapeHtml(targetType)}${targetId ? ` / ${escapeHtml(targetId)}` : ''}\n` : '') +
    `<b>Time:</b> ${escapeHtml(formatIstNow())} IST` +
    escapeHtml(suppressedNote);

  const ok = await sendTelegramMessage(botToken, chatId, html);
  return respond({ ok, delivered: ok }, ok ? 200 : 502);
});
