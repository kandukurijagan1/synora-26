/**
 * SYNORA Client-Side Runtime Security Guard (`src/utils/securityGuard.ts`)
 *
 * Defense-in-depth browser utilities (NEVER a replacement for backend auth/RLS/RPC checks!):
 *   - Safe external URL sanitizer (blocks javascript:, data:, vbscript:, file:, userinfo URLs)
 *   - CSV formula injection sanitizer (prefixes = + - @ \t \r cells with ')
 *   - Safe internal redirect validator (blocks open redirects & protocol-relative URLs)
 *   - Client-side sensitive action rate-limiter (stops accidental double-clicks/floods)
 *   - Storage hygiene scrubber (clears injected bogus privilege flags)
 *   - Cross-tab session invalidation broadcast/listener
 */

const CROSS_TAB_LOGOUT_KEY = 'synora_guard_session_event_v1';

const BOGUS_PRIVILEGE_KEYS = new Set([
  'admin',
  'isadmin',
  'is_admin',
  'superadmin',
  'is_superadmin',
  'role',
  'userrole',
  'user_role',
  'organizer_bypass',
  'auth_bypass',
  'synora_role_override',
  'synora_admin_override',
  'synora_bypass_auth',
  'crispr_admin_override',
]);

const actionBuckets = new Map<string, number[]>();

export function sanitizeExternalUrl(raw: unknown): string | null {
  const value = String(raw ?? '').trim();
  if (!value || /[\x00-\x1f\x7f]/.test(value)) return null;
  try {
    const parsed = new URL(value);
    if (parsed.username || parsed.password) return null;
    if (parsed.protocol === 'https:') return parsed.toString();
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    ) {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function sanitizeCsvCell(raw: unknown): string {
  const text = String(raw ?? '');
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function isSafeInternalRedirect(raw: unknown): boolean {
  const value = String(raw ?? '').trim();
  if (!value || /[\x00-\x1f\x7f\\]/.test(value)) return false;
  if (!value.startsWith('/')) return false;
  if (value.startsWith('//')) return false;
  return true;
}

export function checkSensitiveActionRate(
  actionKey: string,
  maxHits: number,
  windowMs: number,
  nowMs = Date.now()
): { allowed: boolean; retryAfterMs: number } {
  const key = String(actionKey || 'default').trim();
  const limit = Math.max(1, Math.floor(maxHits));
  const windowSize = Math.max(100, Math.floor(windowMs));
  const cutoff = nowMs - windowSize;
  const kept = (actionBuckets.get(key) || []).filter((ts) => ts > cutoff);
  if (kept.length >= limit) {
    const retryAfterMs = Math.max(1, kept[0] + windowSize - nowMs);
    actionBuckets.set(key, kept);
    return { allowed: false, retryAfterMs };
  }
  kept.push(nowMs);
  actionBuckets.set(key, kept);
  return { allowed: true, retryAfterMs: 0 };
}

export function resetSensitiveActionRates(): void {
  actionBuckets.clear();
}

export interface StorageLike {
  length: number;
  key(index: number): string | null;
  removeItem(key: string): void;
}

export function scrubInjectedPrivilegedStorageKeys(
  storage?: StorageLike | null
): string[] {
  const target =
    storage !== undefined
      ? storage
      : typeof window !== 'undefined'
        ? window.localStorage
        : null;
  if (!target) return [];
  const removed: string[] = [];
  try {
    const keys: string[] = [];
    for (let i = 0; i < target.length; i++) {
      const k = target.key(i);
      if (k) keys.push(k);
    }
    for (const k of keys) {
      if (BOGUS_PRIVILEGE_KEYS.has(k.trim().toLowerCase())) {
        target.removeItem(k);
        removed.push(k);
      }
    }
  } catch {}
  return removed;
}

export function broadcastSessionInvalidation(reason = 'session_changed'): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(
      CROSS_TAB_LOGOUT_KEY,
      JSON.stringify({ reason: String(reason).slice(0, 64), ts: Date.now() })
    );
  } catch {}
}

export function installCrossTabSessionGuard(
  onInvalidate: (reason: string) => void
): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    return () => {};
  }
  const handler = (event: StorageEvent) => {
    if (event.key !== CROSS_TAB_LOGOUT_KEY || !event.newValue) return;
    let reason = 'session_changed';
    try {
      const parsed = JSON.parse(event.newValue) as { reason?: string };
      if (parsed.reason) reason = String(parsed.reason);
    } catch {}
    onInvalidate(reason);
  };
  window.addEventListener('storage', handler);
  return () => window.removeEventListener('storage', handler);
}
