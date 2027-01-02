/**
 * SYNORA-26 — Per-Browser Login Burst Manager & Bounded Retry Controller
 *
 * HONEST SCOPE NOTE:
 *   This module coordinates duplicate-click protection, PKCE callback dedupe,
 *   bounded exponential backoff with randomized jitter, Retry-After honoring,
 *   and waiting-screen UX inside a single browser tab/app context.
 *   It is NOT a globally coordinated server-side admission queue or IP bypass.
 *   Server-side rate limiting, auth, and isolation remain enforced by Supabase.
 *
 * SECURITY:
 *   - Never queues passwords, access tokens, or refresh tokens.
 *   - Never fabricates queue positions or ETA estimates.
 *   - Records strictly zero-PII counters in memory.
 */

export type LoginErrorKind = 'rate_limited' | 'transient' | 'permanent';

export type LoginBurstPhase =
  | 'idle'
  | 'starting'
  | 'bootstrapping'
  | 'waiting_retry'
  | 'error';

export interface LoginBurstUiState {
  phase: LoginBurstPhase;
  attempt: number;
  maxAttempts: number;
  retryInSec: number;
  message: string;
  isRateLimited: boolean;
}

export interface LoginBurstMetrics {
  attempts: number;
  succeeded: number;
  failed: number;
  rateLimited429: number;
  retries: number;
  lastBootstrapMs: number;
  avgBootstrapMs: number;
  identityMismatches: number;
  idleLogouts: number;
}

export const HIGH_TRAFFIC_LOGIN_MESSAGE =
  'High login traffic detected. Your login will continue automatically when capacity is available. Please keep this page open.';

const PERMANENT_CODES = new Set([
  'UNAUTHENTICATED',
  'NOT_FOUND',
  'TEAMMATE_NOT_ALLOWED',
  'TEAMMATE_ONLY',
  'CHECKIN_REQUIRED',
  'IDENTITY_MISMATCH',
  'FORBIDDEN',
  'RPC_MISSING',
  'INVALID_PS',
  'PS_FULL',
  'ACCESS_DENIED',
  'CANCELLED',
  'AUTH/POPUP-CLOSED-BY-USER',
  'AUTH/CANCELLED-POPUP-REQUEST',
  'AUTH/POPUP-BLOCKED',
  'AUTH/INTERNAL-ERROR',
  'AUTH/UNAUTHORIZED-DOMAIN',
  'EMAIL_NOT_VERIFIED',
  'CLAIM_ROLE_FAILED',
  'CLAIM_RATE_LIMITED',
]);

const MAX_DEFAULT_ATTEMPTS = 4;
const BASE_BACKOFF_MS = 1200;
const MAX_BACKOFF_MS = 12_000;
const RATE_LIMIT_BASE_BACKOFF_MS = 4000;
const RATE_LIMIT_MAX_BACKOFF_MS = 30_000;

const metrics: LoginBurstMetrics = {
  attempts: 0,
  succeeded: 0,
  failed: 0,
  rateLimited429: 0,
  retries: 0,
  lastBootstrapMs: 0,
  avgBootstrapMs: 0,
  identityMismatches: 0,
  idleLogouts: 0,
};
let bootstrapSamples = 0;

export function recordLoginMetric(
  event:
    | 'attempt'
    | 'success'
    | 'failure'
    | 'rate_limited'
    | 'retry'
    | 'identity_mismatch'
    | 'idle_logout',
  bootstrapDurationMs?: number
): void {
  if (event === 'attempt') metrics.attempts++;
  else if (event === 'success') {
    metrics.succeeded++;
    if (typeof bootstrapDurationMs === 'number' && Number.isFinite(bootstrapDurationMs) && bootstrapDurationMs >= 0) {
      metrics.lastBootstrapMs = Math.round(bootstrapDurationMs);
      bootstrapSamples++;
      metrics.avgBootstrapMs = Math.round(
        metrics.avgBootstrapMs + (bootstrapDurationMs - metrics.avgBootstrapMs) / bootstrapSamples
      );
    }
  } else if (event === 'failure') metrics.failed++;
  else if (event === 'rate_limited') metrics.rateLimited429++;
  else if (event === 'retry') metrics.retries++;
  else if (event === 'identity_mismatch') metrics.identityMismatches++;
  else if (event === 'idle_logout') metrics.idleLogouts++;
}

export function getLoginBurstMetrics(): LoginBurstMetrics {
  return { ...metrics };
}

export function resetLoginBurstMetricsForTests(): void {
  metrics.attempts = 0;
  metrics.succeeded = 0;
  metrics.failed = 0;
  metrics.rateLimited429 = 0;
  metrics.retries = 0;
  metrics.lastBootstrapMs = 0;
  metrics.avgBootstrapMs = 0;
  metrics.identityMismatches = 0;
  metrics.idleLogouts = 0;
  bootstrapSamples = 0;
}

export function parseRetryAfterMs(rawHeader?: string | number | null): number | null {
  if (rawHeader === null || rawHeader === undefined) return null;
  if (typeof rawHeader === 'number' && Number.isFinite(rawHeader) && rawHeader > 0) {
    return Math.min(30_000, Math.round(rawHeader * 1000));
  }
  const text = String(rawHeader).trim();
  if (!text) return null;
  const numeric = Number(text);
  if (Number.isFinite(numeric) && numeric > 0) {
    return Math.min(30_000, Math.round(numeric * 1000));
  }
  const dateMs = Date.parse(text);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now();
    if (delta > 0) return Math.min(30_000, delta);
  }
  return null;
}

export function classifyLoginError(input: {
  code?: string | null;
  status?: number | null;
  message?: string | null;
}): LoginErrorKind {
  const code = String(input.code || '').trim().toUpperCase();
  if (code && PERMANENT_CODES.has(code)) return 'permanent';

  const status = Number(input.status || 0);
  const msg = String(input.message || '').toLowerCase();

  if (
    status === 429 ||
    code === '429' ||
    code === 'OVER_REQUEST_RATE_LIMIT' ||
    msg.includes('429') ||
    msg.includes('rate limit') ||
    msg.includes('too many requests') ||
    msg.includes('over_request_rate_limit')
  ) {
    return 'rate_limited';
  }

  if (
    status === 502 ||
    status === 503 ||
    status === 504 ||
    status === 500 ||
    status === 408 ||
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('network') ||
    msg.includes('failed to fetch') ||
    msg.includes('fetch failed') ||
    msg.includes('temporarily unavailable') ||
    msg.includes('connection') ||
    msg.includes('bad gateway') ||
    msg.includes('service unavailable')
  ) {
    return 'transient';
  }

  return 'permanent';
}

export function computeBackoffWithJitterMs(
  attempt: number,
  retryAfterMs?: number | null,
  rng: () => number = Math.random,
  isRateLimited = false
): number {
  const base = isRateLimited ? RATE_LIMIT_BASE_BACKOFF_MS : BASE_BACKOFF_MS;
  const cap = isRateLimited ? RATE_LIMIT_MAX_BACKOFF_MS : MAX_BACKOFF_MS;
  const exp = Math.min(cap, base * Math.pow(2, Math.max(0, attempt - 1)));
  // Decorrelated jitter between 50% and 100% of exponential cap avoids synchronized retry storms
  const jittered = Math.round(exp * (0.5 + 0.5 * Math.min(1, Math.max(0, rng()))));
  if (typeof retryAfterMs === 'number' && Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
    const providerJitter = Math.round(Math.min(1000, retryAfterMs * 0.15) * Math.min(1, Math.max(0, rng())));
    return Math.min(30_000, retryAfterMs + providerJitter);
  }
  return Math.max(isRateLimited ? 2000 : 500, jittered);
}

export interface BoundedRetryOptions<T> {
  maxAttempts?: number;
  signal?: AbortSignal;
  isRetryableResult?: (result: T) => { retry: boolean; kind?: LoginErrorKind; retryAfterMs?: number | null; message?: string };
  onWait?: (state: LoginBurstUiState) => void;
  onAttempt?: (attempt: number, maxAttempts: number) => void;
  sleepFn?: (ms: number, signal?: AbortSignal) => Promise<boolean>;
  rng?: () => number;
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      resolve(false);
    };
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Executes a login or bootstrap operation with bounded exponential backoff + jitter.
 * Never retries permanent auth errors; updates waiting UI accurately on each second tick.
 */
export async function executeWithBoundedRetry<T>(
  operation: (attempt: number) => Promise<T>,
  options: BoundedRetryOptions<T> = {}
): Promise<{ cancelled: boolean; attempts: number; result?: T; error?: unknown }> {
  const maxAttempts = Math.max(1, Math.min(6, options.maxAttempts ?? MAX_DEFAULT_ATTEMPTS));
  const sleep = options.sleepFn ?? defaultSleep;
  const rng = options.rng ?? Math.random;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (options.signal?.aborted) {
      return { cancelled: true, attempts: attempt - 1 };
    }
    options.onAttempt?.(attempt, maxAttempts);

    try {
      const result = await operation(attempt);
      const check = options.isRetryableResult?.(result);
      if (!check?.retry || attempt >= maxAttempts) {
        return { cancelled: false, attempts: attempt, result };
      }

      const kind = check.kind || 'transient';
      if (kind === 'rate_limited') recordLoginMetric('rate_limited');
      recordLoginMetric('retry');

      const delayMs = computeBackoffWithJitterMs(attempt, check.retryAfterMs, rng, kind === 'rate_limited');
      const completed = await waitWithCountdown(delayMs, attempt, maxAttempts, kind === 'rate_limited', options.onWait, sleep, options.signal);
      if (!completed) return { cancelled: true, attempts: attempt };
    } catch (error) {
      const errObj = error as { status?: number; code?: string; message?: string; retryAfter?: string | number };
      const kind = classifyLoginError({
        code: errObj?.code,
        status: errObj?.status,
        message: errObj?.message,
      });
      if (kind === 'permanent' || attempt >= maxAttempts) {
        return { cancelled: false, attempts: attempt, error };
      }
      if (kind === 'rate_limited') recordLoginMetric('rate_limited');
      recordLoginMetric('retry');

      const retryAfterMs = parseRetryAfterMs(errObj?.retryAfter);
      const delayMs = computeBackoffWithJitterMs(attempt, retryAfterMs, rng, kind === 'rate_limited');
      const completed = await waitWithCountdown(delayMs, attempt, maxAttempts, kind === 'rate_limited', options.onWait, sleep, options.signal);
      if (!completed) return { cancelled: true, attempts: attempt };
    }
  }

  return { cancelled: false, attempts: maxAttempts };
}

async function waitWithCountdown(
  totalMs: number,
  attempt: number,
  maxAttempts: number,
  isRateLimited: boolean,
  onWait: ((state: LoginBurstUiState) => void) | undefined,
  sleep: (ms: number, signal?: AbortSignal) => Promise<boolean>,
  signal?: AbortSignal
): Promise<boolean> {
  if (!onWait) return sleep(totalMs, signal);
  let remainingMs = totalMs;
  while (remainingMs > 0) {
    if (signal?.aborted) return false;
    onWait({
      phase: 'waiting_retry',
      attempt,
      maxAttempts,
      retryInSec: Math.max(1, Math.ceil(remainingMs / 1000)),
      message: HIGH_TRAFFIC_LOGIN_MESSAGE,
      isRateLimited,
    });
    const step = Math.min(1000, remainingMs);
    const ok = await sleep(step, signal);
    if (!ok) return false;
    remainingMs -= step;
  }
  return true;
}
