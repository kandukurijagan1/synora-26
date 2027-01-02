/**
 * SYNORA Main Browser Security Guard (`src/utils/browserSecurityGuard.ts`)
 *
 * Always-on, client-side security monitor & watchdog (works with or without Telegram):
 *   - Logs every login attempt, success, denial, OTP event, logout, idle lock, and cross-tab logout
 *   - Passively monitors `/functions/v1/` and `/rest/v1/` HTTP 401 / 403 / 429 responses (pathname only)
 *   - Detects and scrubs injected DevTools privilege flags (`isAdmin`, `role`, `superadmin`, etc.)
 *   - Detects unsafe URL redirect parameters (`javascript:`, `data:`, `//evil.com`)
 *   - Captures native browser Content-Security-Policy (`securitypolicyviolation`) events
 *   - Detects rapid repeated auth denials (rolling 60s brute-force warning)
 *
 * Security note: Browser telemetry & hygiene NEVER replace backend enforcement
 * (Firebase/Supabase JWT verification, `organizer_access`, RLS, and Migrations 044–046).
 */

import {
  isSafeInternalRedirect,
  sanitizeCsvCell,
  scrubInjectedPrivilegedStorageKeys,
} from './securityGuard';

export type GuardSeverity = 'info' | 'warning' | 'high' | 'critical';

export type GuardEventType =
  | 'GUARD_STARTED'
  | 'LOGIN_ATTEMPT'
  | 'LOGIN_SUCCESS'
  | 'LOGIN_DENIED'
  | 'OTP_REQUEST'
  | 'OTP_VERIFIED'
  | 'LOGOUT'
  | 'IDLE_LOCK'
  | 'CROSS_TAB_LOGOUT'
  | 'IDENTITY_MISMATCH'
  | 'STORAGE_TAMPER_BLOCKED'
  | 'UNSAFE_REDIRECT_BLOCKED'
  | 'CSP_VIOLATION'
  | 'HTTP_UNAUTHORIZED'
  | 'HTTP_FORBIDDEN'
  | 'HTTP_RATE_LIMITED'
  | 'BRUTE_FORCE_WARNING'
  | 'INSECURE_CONTEXT';

export interface GuardEventEntry {
  id: string;
  ts: number;
  severity: GuardSeverity;
  type: GuardEventType;
  actor: string;
  source: string;
  detail: string;
}

export interface BrowserGuardStats {
  total: number;
  loginsOk: number;
  loginsDenied: number;
  httpAuthErrors: number;
  httpRateLimited: number;
  tamperOrCsp: number;
  bruteForceActive: boolean;
}

const GUARD_LOG_STORAGE_KEY = 'synora_browser_guard_log_v1';
const MAX_GUARD_EVENTS = 150;
const BRUTE_FORCE_WINDOW_MS = 60_000;
const BRUTE_FORCE_THRESHOLD = 5;
const REDIRECT_PARAM_NAMES = ['redirect', 'next', 'returnTo', 'return_to', 'url', 'callback'];

let memoryEvents: GuardEventEntry[] = [];
let hydrated = false;
let guardStarted = false;
let cleanupFns: Array<() => void> = [];
let lastBruteForceAlertMs = 0;
let lastHttpEventByKey = new Map<string, number>();
const listeners = new Set<() => void>();

function redactEmail(raw: unknown): string {
  const value = String(raw ?? '').trim().toLowerCase();
  if (!value) return 'anonymous';
  const at = value.indexOf('@');
  if (at <= 0) return sanitizeDetail(value, 40);
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  return `${local.slice(0, Math.min(2, local.length))}***@${domain}`;
}

function sanitizeDetail(raw: unknown, maxLen = 180): string {
  return String(raw ?? '')
    .replace(/[\r\n\t\x00-\x1f\x7f]+/g, ' ')
    .replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*/g, '[redacted-jwt]')
    .replace(/SES-[A-Za-z0-9-]{16,}/gi, '[redacted-session]')
    .replace(/AIza[0-9A-Za-z_-]{30,}/g, '[redacted-key]')
    .replace(/\b\d{6}\b/g, '[code]')
    .trim()
    .slice(0, maxLen);
}

function safePathnameOnly(rawUrl: string): string {
  try {
    const base = typeof window !== 'undefined' ? window.location.origin : 'https://localhost';
    const parsed = new URL(rawUrl, base);
    return sanitizeDetail(parsed.pathname, 96);
  } catch {
    return '/unknown';
  }
}

function hydrateIfNeeded(): void {
  if (hydrated) return;
  hydrated = true;
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const raw = window.localStorage.getItem(GUARD_LOG_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      memoryEvents = parsed
        .filter((e) => e && typeof e === 'object' && typeof e.ts === 'number' && typeof e.type === 'string')
        .slice(0, MAX_GUARD_EVENTS);
    }
  } catch {
    memoryEvents = [];
  }
}

function persistAndNotify(): void {
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(GUARD_LOG_STORAGE_KEY, JSON.stringify(memoryEvents));
    } catch {}
  }
  listeners.forEach((cb) => {
    try {
      cb();
    } catch {}
  });
}

function checkBruteForceWindow(nowMs: number): void {
  const cutoff = nowMs - BRUTE_FORCE_WINDOW_MS;
  const recentDenials = memoryEvents.filter(
    (e) =>
      e.ts >= cutoff &&
      (e.type === 'LOGIN_DENIED' ||
        e.type === 'HTTP_UNAUTHORIZED' ||
        e.type === 'HTTP_FORBIDDEN')
  ).length;

  if (recentDenials >= BRUTE_FORCE_THRESHOLD && nowMs - lastBruteForceAlertMs >= BRUTE_FORCE_WINDOW_MS) {
    lastBruteForceAlertMs = nowMs;
    const warning: GuardEventEntry = {
      id: `BG-${nowMs.toString(36).toUpperCase()}-BF`,
      ts: nowMs,
      severity: 'high',
      type: 'BRUTE_FORCE_WARNING',
      actor: 'browser-watchdog',
      source: 'rate-monitor',
      detail: `${recentDenials} denied/unauthorized events detected within 60s.`,
    };
    memoryEvents = [warning, ...memoryEvents].slice(0, MAX_GUARD_EVENTS);
  }
}

export function recordGuardEvent(input: {
  severity?: GuardSeverity;
  type: GuardEventType;
  actor?: string | null;
  source?: string;
  detail: string;
}): GuardEventEntry {
  hydrateIfNeeded();
  const nowMs = Date.now();
  const entry: GuardEventEntry = {
    id: `BG-${nowMs.toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
    ts: nowMs,
    severity: input.severity || 'info',
    type: input.type,
    actor: redactEmail(input.actor),
    source: sanitizeDetail(input.source || 'app', 32),
    detail: sanitizeDetail(input.detail, 180),
  };

  memoryEvents = [entry, ...memoryEvents].slice(0, MAX_GUARD_EVENTS);
  if (
    entry.type === 'LOGIN_DENIED' ||
    entry.type === 'HTTP_UNAUTHORIZED' ||
    entry.type === 'HTTP_FORBIDDEN'
  ) {
    checkBruteForceWindow(nowMs);
  }
  persistAndNotify();
  return entry;
}

export function getBrowserGuardEvents(): GuardEventEntry[] {
  hydrateIfNeeded();
  return [...memoryEvents];
}

export function getBrowserGuardStats(windowMs = 10 * 60 * 1000, nowMs = Date.now()): BrowserGuardStats {
  hydrateIfNeeded();
  const cutoff = nowMs - windowMs;
  const recent = memoryEvents.filter((e) => e.ts >= cutoff);
  const bfCutoff = nowMs - BRUTE_FORCE_WINDOW_MS;
  const bfCount = memoryEvents.filter(
    (e) =>
      e.ts >= bfCutoff &&
      (e.type === 'LOGIN_DENIED' || e.type === 'HTTP_UNAUTHORIZED' || e.type === 'HTTP_FORBIDDEN')
  ).length;
  return {
    total: recent.length,
    loginsOk: recent.filter((e) => e.type === 'LOGIN_SUCCESS' || e.type === 'OTP_VERIFIED').length,
    loginsDenied: recent.filter((e) => e.type === 'LOGIN_DENIED').length,
    httpAuthErrors: recent.filter((e) => e.type === 'HTTP_UNAUTHORIZED' || e.type === 'HTTP_FORBIDDEN').length,
    httpRateLimited: recent.filter((e) => e.type === 'HTTP_RATE_LIMITED').length,
    tamperOrCsp: recent.filter(
      (e) =>
        e.type === 'STORAGE_TAMPER_BLOCKED' ||
        e.type === 'UNSAFE_REDIRECT_BLOCKED' ||
        e.type === 'CSP_VIOLATION' ||
        e.type === 'IDENTITY_MISMATCH' ||
        e.type === 'BRUTE_FORCE_WARNING'
    ).length,
    bruteForceActive: bfCount >= BRUTE_FORCE_THRESHOLD,
  };
}

export function clearBrowserGuardEvents(): void {
  hydrated = true;
  memoryEvents = [];
  lastHttpEventByKey.clear();
  persistAndNotify();
}

export function subscribeBrowserGuard(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function exportBrowserGuardCsv(): string {
  const headers = ['Time (ISO)', 'Severity', 'Type', 'Actor (Redacted)', 'Source', 'Detail'];
  const rows = getBrowserGuardEvents().map((e) =>
    [new Date(e.ts).toISOString(), e.severity, e.type, e.actor, e.source, e.detail]
      .map(sanitizeCsvCell)
      .join(',')
  );
  return [headers.map(sanitizeCsvCell).join(','), ...rows].join('\r\n');
}

function inspectBootUrlForUnsafeRedirects(): void {
  if (typeof window === 'undefined' || !window.location?.search) return;
  try {
    const params = new URLSearchParams(window.location.search);
    for (const key of REDIRECT_PARAM_NAMES) {
      const val = params.get(key);
      if (val && !isSafeInternalRedirect(val)) {
        recordGuardEvent({
          severity: 'high',
          type: 'UNSAFE_REDIRECT_BLOCKED',
          source: 'url-guard',
          detail: `Suspicious "${key}" query parameter detected on load.`,
        });
      }
    }
  } catch {}
}

export function startBrowserSecurityGuard(): void {
  if (guardStarted || typeof window === 'undefined') return;
  guardStarted = true;
  cleanupFns = [];

  // 1. Scrub bogus injected privilege keys on boot
  const scrubbed = scrubInjectedPrivilegedStorageKeys();
  if (scrubbed.length > 0) {
    recordGuardEvent({
      severity: 'high',
      type: 'STORAGE_TAMPER_BLOCKED',
      source: 'storage-watch',
      detail: `Removed unexpected privilege key(s): ${scrubbed.join(', ')}`,
    });
  }

  // 2. Check secure context & suspicious redirect params
  if (window.isSecureContext === false && window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1') {
    recordGuardEvent({
      severity: 'warning',
      type: 'INSECURE_CONTEXT',
      source: 'boot',
      detail: 'Application loaded outside HTTPS secure context.',
    });
  }
  inspectBootUrlForUnsafeRedirects();

  // 3. Watch storage events for live DevTools / cross-tab privilege injection
  const onStorage = (event: StorageEvent) => {
    if (!event.key) return;
    const removed = scrubInjectedPrivilegedStorageKeys();
    if (removed.length > 0) {
      recordGuardEvent({
        severity: 'high',
        type: 'STORAGE_TAMPER_BLOCKED',
        source: 'storage-watch',
        detail: `Blocked injected privilege key(s): ${removed.join(', ')}`,
      });
    }
  };
  window.addEventListener('storage', onStorage);
  cleanupFns.push(() => window.removeEventListener('storage', onStorage));

  // 4. Native Content-Security-Policy violation watcher
  if (typeof document !== 'undefined') {
    const onCspViolation = (event: Event) => {
      const e = event as SecurityPolicyViolationEvent;
      const blockedOrigin = safePathnameOnly(String(e.blockedURI || 'inline'));
      recordGuardEvent({
        severity: 'high',
        type: 'CSP_VIOLATION',
        source: 'csp',
        detail: `Blocked ${sanitizeDetail(e.violatedDirective || 'directive', 48)} (${blockedOrigin})`,
      });
    };
    document.addEventListener('securitypolicyviolation', onCspViolation);
    cleanupFns.push(() => document.removeEventListener('securitypolicyviolation', onCspViolation));
  }

  // 5. Lightweight passive fetch observer (logs 401/403/429 on Supabase REST & Edge endpoints ONLY)
  if (typeof window.fetch === 'function') {
    const originalFetch = window.fetch.bind(window);
    const guardedFetch: typeof window.fetch = async (input, init) => {
      const response = await originalFetch(input, init);
      try {
        if (response.status === 401 || response.status === 403 || response.status === 429) {
          const rawUrl =
            typeof input === 'string'
              ? input
              : input instanceof URL
                ? input.href
                : input.url;
          if (rawUrl.includes('/functions/v1/') || rawUrl.includes('/rest/v1/')) {
            const pathOnly = safePathnameOnly(rawUrl);
            const dedupeKey = `${response.status}:${pathOnly}`;
            const now = Date.now();
            if (now - (lastHttpEventByKey.get(dedupeKey) || 0) >= 5_000) {
              lastHttpEventByKey.set(dedupeKey, now);
              recordGuardEvent({
                severity: response.status === 429 ? 'warning' : 'high',
                type:
                  response.status === 401
                    ? 'HTTP_UNAUTHORIZED'
                    : response.status === 403
                      ? 'HTTP_FORBIDDEN'
                      : 'HTTP_RATE_LIMITED',
                source: 'fetch-watch',
                detail: `HTTP ${response.status} on ${pathOnly}`,
              });
            }
          }
        }
      } catch {}
      return response;
    };
    window.fetch = guardedFetch;
    cleanupFns.push(() => {
      if (window.fetch === guardedFetch) window.fetch = originalFetch;
    });
  }

  recordGuardEvent({
    severity: 'info',
    type: 'GUARD_STARTED',
    source: 'boot',
    detail: 'Main Browser Security Guard active (auth, fetch 401/403/429, CSP, storage, redirects).',
  });
}

export function stopBrowserSecurityGuard(): void {
  cleanupFns.forEach((fn) => {
    try {
      fn();
    } catch {}
  });
  cleanupFns = [];
  guardStarted = false;
}
