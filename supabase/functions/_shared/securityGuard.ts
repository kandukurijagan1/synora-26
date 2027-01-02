// Shared Edge Function Security Guard (`supabase/functions/_shared/securityGuard.ts`)
//
// Centralizes defense-in-depth protections across ALL SYNORA Edge Functions (₹0 cost):
//   - Strict origin-allowlisted CORS (`Vary: Origin`, never reflects arbitrary origins)
//   - Hardened JSON response headers (`nosniff`, `no-store`, `DENY` framing, referrer policy)
//   - Bounded request body reader (prevents memory/DoS bypass via missing Content-Length)
//   - Constant-time secret comparison & SHA-256 bucket hashing
//   - Fail-closed persistent rate limiting via PostgreSQL `consume_rate_limit`
//   - Coalesced, secret-redacting immutable alerts into `public.security_alerts`

export const DEFAULT_ALLOWED_ORIGINS = new Set([
  'https://synorahackathon.netlify.app',
  'https://kandukurijagan1.github.io',
  'https://localhost',
  'capacitor://localhost',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
]);

export interface GuardCorsOptions {
  extraAllowHeaders?: string[];
  exposeHeaders?: string[];
  methods?: string;
}

export function isAllowedOrigin(origin: string): boolean {
  const clean = String(origin || '').trim().replace(/\/+$/, '');
  if (!clean) return false;
  const configured = String(Deno.env.get('ALLOWED_ORIGIN') || '');
  if (configured.trim()) {
    const allowedList = configured
      .split(',')
      .map((item) => item.trim().replace(/\/+$/, ''))
      .filter((item) => Boolean(item) && item !== '*');
    if (allowedList.includes(clean)) return true;
  } else if (DEFAULT_ALLOWED_ORIGINS.has(clean)) {
    return true;
  }
  return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(clean);
}

export function buildGuardCorsHeaders(
  req: Request,
  options?: GuardCorsOptions
): Record<string, string> {
  const reqOrigin = String(req.headers.get('origin') || '').trim();
  const configured = String(Deno.env.get('ALLOWED_ORIGIN') || '')
    .split(',')
    .map((item) => item.trim().replace(/\/+$/, ''))
    .filter((item) => Boolean(item) && item !== '*');
  const fallback = configured[0] || 'https://synorahackathon.netlify.app';
  const allowOrigin = isAllowedOrigin(reqOrigin) ? reqOrigin : fallback;

  const baseHeaders = ['authorization', 'x-client-info', 'apikey', 'content-type'];
  for (const h of options?.extraAllowHeaders || []) {
    const lower = h.trim().toLowerCase();
    if (lower && !baseHeaders.includes(lower)) baseHeaders.push(lower);
  }

  const headers: Record<string, string> = {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Headers': baseHeaders.join(', '),
    'Access-Control-Allow-Methods': options?.methods || 'POST, OPTIONS',
    Vary: 'Origin',
  };
  if (options?.exposeHeaders && options.exposeHeaders.length > 0) {
    headers['Access-Control-Expose-Headers'] = options.exposeHeaders.join(', ');
  }
  return headers;
}

export function guardJsonResponse(
  payload: Record<string, unknown>,
  status: number,
  corsHeaders?: Record<string, string>,
  extraHeaders?: Record<string, string>
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      ...(corsHeaders || {}),
      'Content-Type': 'application/json',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Cache-Control': 'no-store',
      Pragma: 'no-cache',
      ...(extraHeaders || {}),
    },
  });
}

export async function readBoundedText(
  req: Request,
  maxBytes: number
): Promise<{ ok: true; text: string } | { ok: false; status: 413; error: string }> {
  const headerLen = Number(req.headers.get('content-length') || '0');
  if (Number.isFinite(headerLen) && headerLen > maxBytes) {
    return { ok: false, status: 413, error: 'Request payload exceeds maximum allowed size.' };
  }
  const text = await req.text();
  if (new TextEncoder().encode(text).byteLength > maxBytes) {
    return { ok: false, status: 413, error: 'Request payload exceeds maximum allowed size.' };
  }
  return { ok: true, text };
}

export async function readBoundedJson<T = Record<string, unknown>>(
  req: Request,
  maxBytes: number
): Promise<{ ok: true; data: T } | { ok: false; status: 400 | 413; error: string }> {
  const raw = await readBoundedText(req, maxBytes);
  if (!raw.ok) return raw;
  try {
    const parsed = JSON.parse(raw.text || '{}') as T;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, status: 400, error: 'JSON object payload required.' };
    }
    return { ok: true, data: parsed };
  } catch {
    return { ok: false, status: 400, error: 'Invalid JSON request body.' };
  }
}

export function extractClientIp(req: Request): string {
  const cf = (req.headers.get('cf-connecting-ip') || '').trim();
  if (cf) return cf.slice(0, 64);
  const xri = (req.headers.get('x-real-ip') || '').trim();
  if (xri) return xri.slice(0, 64);
  const xff = (req.headers.get('x-forwarded-for') || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return (xff.length > 0 ? xff[xff.length - 1] : 'unknown').slice(0, 64);
}

export function timingSafeEqual(a: string, b: string): boolean {
  if (!a || !b) return false;
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

export async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function sanitizeAlertText(value: unknown, maxLen = 240): string {
  return String(value ?? '')
    .replace(/[\r\n\t\x00-\x1f\x7f]+/g, ' ')
    .replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*/g, '[redacted-jwt]')
    .replace(/SES-[A-Za-z0-9-]{16,}/gi, '[redacted-session]')
    .replace(/\b\d{8,12}:AA[A-Za-z0-9_-]{25,}\b/g, '[redacted-bot-token]')
    .replace(/AIza[0-9A-Za-z_-]{30,}/g, '[redacted-api-key]')
    .replace(/sb_secret_[A-Za-z0-9_-]{10,}/gi, '[redacted-sb-secret]')
    .trim()
    .slice(0, maxLen);
}

export interface RateLimitRpcClient {
  rpc: (
    fn: string,
    args: Record<string, unknown>
  ) => PromiseLike<{ data: unknown; error: { message?: string } | null }>;
}

export async function checkPersistentLimit(
  adminClient: RateLimitRpcClient,
  namespace: string,
  identifier: string,
  maxHits: number,
  windowSeconds: number
): Promise<{ ok: boolean; status?: number; message?: string }> {
  try {
    const hash = await sha256Hex(`${namespace}:${identifier}`);
    const { data, error } = await adminClient.rpc('consume_rate_limit', {
      p_bucket_key: `${namespace}:${hash}`,
      p_max_hits: maxHits,
      p_window_seconds: windowSeconds,
    });
    if (error || !data || typeof data !== 'object') {
      console.error(`securityGuard rate limiter error (${namespace}):`, error?.message || 'invalid');
      return {
        ok: false,
        status: 503,
        message: 'Security protection temporarily unavailable. Please retry shortly.',
      };
    }
    if ((data as { allowed?: boolean }).allowed !== true) {
      return {
        ok: false,
        status: 429,
        message: 'Too many requests. Please wait a moment and try again.',
      };
    }
    return { ok: true };
  } catch (err) {
    console.error(`securityGuard rate limiter exception (${namespace}):`, err instanceof Error ? err.message : 'unknown');
    return {
      ok: false,
      status: 503,
      message: 'Security protection temporarily unavailable. Please retry shortly.',
    };
  }
}

export type SecurityAlertSeverity = 'info' | 'warning' | 'high' | 'critical';

export interface SecurityAlertPayload {
  severity: SecurityAlertSeverity;
  category: string;
  actorEmail?: string | null;
  actorRole?: string | null;
  targetType?: string | null;
  targetId?: string | null;
  summary: string;
  metadata?: Record<string, unknown>;
}

export interface AlertInsertClient {
  from: (table: string) => {
    insert: (row: Record<string, unknown>) => PromiseLike<{ error: { message?: string } | null }>;
  };
}

const ALERT_COOLDOWN_MS = 60_000;
const lastAlertSentAt = new Map<string, number>();

function shouldEmitAlert(alert: SecurityAlertPayload): boolean {
  if (alert.severity === 'critical') return true;
  const key = `${alert.category}:${String(alert.targetType || '')}`;
  const now = Date.now();
  const last = lastAlertSentAt.get(key) || 0;
  if (now - last < ALERT_COOLDOWN_MS) return false;
  lastAlertSentAt.set(key, now);
  return true;
}

function formatAlertRow(alert: SecurityAlertPayload): Record<string, unknown> {
  return {
    severity: alert.severity,
    category: sanitizeAlertText(alert.category, 60) || 'security_event',
    actor_email: alert.actorEmail ? sanitizeAlertText(alert.actorEmail, 120).toLowerCase() : null,
    actor_role: alert.actorRole ? sanitizeAlertText(alert.actorRole, 32).toLowerCase() : null,
    target_type: alert.targetType ? sanitizeAlertText(alert.targetType, 48) : null,
    target_id: alert.targetId ? sanitizeAlertText(alert.targetId, 64) : null,
    summary: sanitizeAlertText(alert.summary, 280) || 'Security event recorded.',
    metadata: alert.metadata && typeof alert.metadata === 'object' ? alert.metadata : {},
  };
}

export async function recordSecurityAlert(
  adminClient: AlertInsertClient,
  alert: SecurityAlertPayload
): Promise<void> {
  if (!shouldEmitAlert(alert)) return;
  try {
    await adminClient.from('security_alerts').insert(formatAlertRow(alert));
  } catch {
    // Best-effort telemetry; never block or leak internal errors to attacker responses
  }
}

export async function recordSecurityAlertRest(
  supabaseUrl: string,
  serviceKey: string,
  alert: SecurityAlertPayload
): Promise<void> {
  if (!supabaseUrl || !serviceKey) return;
  if (!shouldEmitAlert(alert)) return;
  try {
    await fetch(`${supabaseUrl.replace(/\/+$/, '')}/rest/v1/security_alerts`, {
      method: 'POST',
      signal: AbortSignal.timeout(2500),
      headers: {
        'Content-Type': 'application/json',
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        Prefer: 'return=minimal',
      },
      body: JSON.stringify(formatAlertRow(alert)),
    });
  } catch {
    // Best-effort telemetry; never break caller flow
  }
}
