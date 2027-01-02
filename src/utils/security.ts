/**
 * CRISPR '26 - Organizer Security & Session Client Helpers
 *
 * IMPORTANT SECURITY ARCHITECTURE NOTE:
 * - No hardcoded master passcodes, salts, or plaintext credentials are bundled here.
 * - OTP generation, hashing, rate-limiting, expiry, and verification occur strictly
 *   on the backend (Google Apps Script `sendadminotp`/`verifyadminotp` or Supabase Auth).
 * - Client-side sessionStorage holds UI session metadata paired with a server-issued
 *   session token (or Supabase Auth JWT). Authorization for sensitive writes MUST
 *   always be enforced server-side (RLS policies / Edge Function JWT / Apps Script middleware).
 */

import { supabase, isSupabaseConfigured, activeAuthProvider } from '../services/supabaseClient';
import { recordGuardEvent } from './browserSecurityGuard';

const SESSION_STORAGE_KEY = 'synora_organizer_sec_token_v2';
const AUDIT_LOG_KEY = 'synora_organizer_audit_log_v2';
const LOCKOUT_KEY = 'synora_organizer_lockout_v2';
const CUSTOM_ORGANIZERS_KEY = 'synora_custom_authorized_organizers_v1';
const REMOVED_ORGANIZERS_KEY = 'synora_removed_authorized_organizers_v1';
const OTP_GUARD_STORAGE_KEY = 'synora_otp_guard_state_v1';
const OTP_MAX_PER_MINUTE = 2;
const OTP_MAX_PER_WINDOW = 5;
const OTP_MINUTE_WINDOW_MS = 60 * 1000;
const OTP_SPAM_WINDOW_MS = 15 * 60 * 1000;
const OTP_HIDE_DURATION_MS = 15 * 60 * 1000;

export interface OtpGuardStatus {
  allowed: boolean;
  hidden: boolean;
  reason: 'ok' | 'per_minute' | 'locked';
  remainingSeconds: number;
  sentLastMinute: number;
  sentLast15m: number;
  lockedUntilMs: number;
}

interface OtpGuardState {
  timestamps: number[];
  lockedUntilMs: number;
}

function readOtpGuardState(): OtpGuardState {
  try {
    if (typeof localStorage === 'undefined') return { timestamps: [], lockedUntilMs: 0 };
    const raw = localStorage.getItem(OTP_GUARD_STORAGE_KEY);
    if (!raw) return { timestamps: [], lockedUntilMs: 0 };
    const parsed = JSON.parse(raw) as Partial<OtpGuardState>;
    const timestamps = Array.isArray(parsed.timestamps)
      ? parsed.timestamps.filter((t) => typeof t === 'number' && Number.isFinite(t))
      : [];
    const lockedUntilMs =
      typeof parsed.lockedUntilMs === 'number' && Number.isFinite(parsed.lockedUntilMs)
        ? parsed.lockedUntilMs
        : 0;
    return { timestamps, lockedUntilMs };
  } catch {
    return { timestamps: [], lockedUntilMs: 0 };
  }
}

function writeOtpGuardState(state: OtpGuardState): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(OTP_GUARD_STORAGE_KEY, JSON.stringify(state));
  } catch {}
}

export function getOtpGuardStatus(nowMs = Date.now()): OtpGuardStatus {
  const state = readOtpGuardState();
  const recent15m = state.timestamps.filter((ts) => ts >= nowMs - OTP_SPAM_WINDOW_MS).sort((a, b) => a - b);
  const recent1m = recent15m.filter((ts) => ts >= nowMs - OTP_MINUTE_WINDOW_MS);
  const activeLockUntil = state.lockedUntilMs > nowMs ? state.lockedUntilMs : 0;

  if (activeLockUntil > nowMs) {
    return {
      allowed: false,
      hidden: true,
      reason: 'locked',
      remainingSeconds: Math.max(1, Math.ceil((activeLockUntil - nowMs) / 1000)),
      sentLastMinute: recent1m.length,
      sentLast15m: recent15m.length,
      lockedUntilMs: activeLockUntil,
    };
  }

  if (recent1m.length >= OTP_MAX_PER_MINUTE) {
    const waitMs = Math.max(1000, recent1m[0] + OTP_MINUTE_WINDOW_MS - nowMs);
    return {
      allowed: false,
      hidden: false,
      reason: 'per_minute',
      remainingSeconds: Math.max(1, Math.ceil(waitMs / 1000)),
      sentLastMinute: recent1m.length,
      sentLast15m: recent15m.length,
      lockedUntilMs: 0,
    };
  }

  return {
    allowed: true,
    hidden: false,
    reason: 'ok',
    remainingSeconds: 0,
    sentLastMinute: recent1m.length,
    sentLast15m: recent15m.length,
    lockedUntilMs: 0,
  };
}

export function lockOtpGuardTemporarily(durationMs = OTP_HIDE_DURATION_MS, nowMs = Date.now()): OtpGuardStatus {
  const state = readOtpGuardState();
  const recent15m = state.timestamps.filter((ts) => ts >= nowMs - OTP_SPAM_WINDOW_MS).sort((a, b) => a - b);
  const nextLockUntil = Math.max(state.lockedUntilMs, nowMs + Math.max(60_000, durationMs));
  writeOtpGuardState({ timestamps: recent15m, lockedUntilMs: nextLockUntil });
  return getOtpGuardStatus(nowMs);
}

export function recordOtpRequestAttempt(nowMs = Date.now()): OtpGuardStatus {
  const status = getOtpGuardStatus(nowMs);
  if (status.hidden) return status;

  const state = readOtpGuardState();
  const recent15m = state.timestamps.filter((ts) => ts >= nowMs - OTP_SPAM_WINDOW_MS).sort((a, b) => a - b);
  const recent1m = recent15m.filter((ts) => ts >= nowMs - OTP_MINUTE_WINDOW_MS);

  // Attempting MORE than 5 OTPs in 15m (6th request) instantly hides Mail OTP for 15 minutes
  if (recent15m.length >= OTP_MAX_PER_WINDOW) {
    const locked = lockOtpGuardTemporarily(OTP_HIDE_DURATION_MS, nowMs);
    recordGuardEvent({
      severity: 'high',
      type: 'LOGIN_DENIED',
      source: 'otp-guard',
      detail: 'More than 5 OTPs requested in 15m — temporarily hid Mail OTP sending for 15 minutes.',
    });
    return locked;
  }

  if (recent1m.length >= OTP_MAX_PER_MINUTE) {
    return getOtpGuardStatus(nowMs);
  }

  recent15m.push(nowMs);
  writeOtpGuardState({ timestamps: recent15m, lockedUntilMs: 0 });
  return getOtpGuardStatus(nowMs);
}

export function resetOtpGuardForTests(): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(OTP_GUARD_STORAGE_KEY);
  } catch {}
}

const PRIMARY_ADMIN_EMAIL_DEFAULT = 'kandukurijagan99@gmail.com';
const PRIMARY_ADMIN_EMAIL =
  (typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_PRIMARY_ADMIN_EMAIL
    ? String((import.meta as any).env.VITE_PRIMARY_ADMIN_EMAIL)
    : PRIMARY_ADMIN_EMAIL_DEFAULT
  )
    .trim()
    .toLowerCase();

export interface AuthorizedOrganizer {
  email: string;
  name: string;
  role: 'superadmin' | 'coordinator' | 'reception' | 'verifier' | 'judge';
  roleTitle: string;
  department?: string;
  badgeColor?: 'cyan' | 'emerald' | 'purple' | 'amber' | 'blue' | 'indigo';
  isSuperAdmin?: boolean;
}

export interface OrganizerSession {
  token: string;
  name: string;
  email?: string;
  role: 'superadmin' | 'coordinator' | 'reception' | 'verifier' | 'judge';
  roleTitle: string;
  createdAt: number;
  expiresAt: number;
  deviceFingerprint: string;
  serverVerified?: boolean;
  authProvider?: 'supabase' | 'apps_script' | 'oauth_ui';
}

export interface AuditLogEntry {
  id: string;
  timestamp: string;
  operator: string;
  role: string;
  action:
    | 'LOGIN'
    | 'FAILED_LOGIN'
    | 'QR_SCAN'
    | 'CHECKIN'
    | 'UNCHECK'
    | 'EXPORT_CSV'
    | 'COPY_EMAILS'
    | 'VIEW_APPS_SCRIPT'
    | 'LOCK_SCREEN'
    | 'LOGOUT'
    | 'SYNC_SHEET'
    | 'CONFIG_UPDATE'
    | 'OTP_REQUEST'
    | 'PING_TEST'
    | 'BULK_CHECKIN'
    | 'BULK_UNMARK'
    | 'TEAM_DELETED';
  details: string;
  status: 'SUCCESS' | 'WARN' | 'ALERT';
}

export const AUTHORIZED_ORGANIZERS: Record<string, AuthorizedOrganizer> = {
  [PRIMARY_ADMIN_EMAIL]: {
    email: PRIMARY_ADMIN_EMAIL,
    name: 'Chief Organizer & SuperAdmin',
    role: 'superadmin',
    roleTitle: 'Chief Organizer & SuperAdmin',
    department: 'SIMATS Engineering / Biotech Lead',
    badgeColor: 'cyan',
    isSuperAdmin: true,
  },
};

export async function computeSha256(message: string): Promise<string> {
  const msgUint8 = new TextEncoder().encode(message);
  const hashBuffer = await crypto.subtle.digest('SHA-256', msgUint8);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Interactive Human Verification Check (UI friction against trivial bots; NOT a server security boundary).
 */
export interface AntiAgentVerification {
  challengeId: string;
  question: string;
  expectedHash: string;
  salt: string;
  expiresAt: number;
}

export async function generateAntiAgentChallenge(): Promise<AntiAgentVerification> {
  const numA = Math.floor(Math.random() * 8) + 2;
  const numB = Math.floor(Math.random() * 8) + 2;
  const sum = String(numA + numB);
  const randBytes = new Uint8Array(8);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(randBytes);
  }
  const salt = Array.from(randBytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  const expectedHash = await computeSha256(`${salt}:${sum}`);

  return {
    challengeId: `CHALLENGE_${Date.now().toString(36)}`,
    question: `Human Verification Check: What is ${numA} + ${numB}?`,
    expectedHash,
    salt,
    expiresAt: Date.now() + 180000,
  };
}

export async function verifyAntiAgentChallenge(
  userAnswer: string,
  challenge: AntiAgentVerification
): Promise<boolean> {
  if (!challenge || !userAnswer) return false;
  if (Date.now() > challenge.expiresAt) return false;
  const computed = await computeSha256(`${challenge.salt}:${userAnswer.trim()}`);
  return computed === challenge.expectedHash;
}

function getDeviceFingerprint(): string {
  const nav =
    typeof navigator !== 'undefined'
      ? navigator.userAgent + (navigator.language || '')
      : 'node-env';
  let hash = 0;
  for (let i = 0; i < nav.length; i++) {
    hash = (hash << 5) - hash + nav.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash).toString(16).toUpperCase();
}

function getRemovedOrganizersSet(): Set<string> {
  try {
    const raw = localStorage.getItem(REMOVED_ORGANIZERS_KEY);
    if (raw) {
      const arr: string[] = JSON.parse(raw);
      return new Set(arr.map((e) => e.toLowerCase().trim()));
    }
  } catch {}
  return new Set();
}

function saveRemovedOrganizersSet(set: Set<string>): void {
  try {
    localStorage.setItem(REMOVED_ORGANIZERS_KEY, JSON.stringify(Array.from(set)));
  } catch {}
}

/**
 * Looks up organizer in UI allowlist (exact email match only).
 * Server-side authorization always re-validates against `organizer_access` table / Script Properties.
 */
export function checkEmailAuthorization(email: string): AuthorizedOrganizer | null {
  const clean = email.trim().toLowerCase();
  if (!clean) return null;

  const removedSet = getRemovedOrganizersSet();
  if (removedSet.has(clean) && clean !== PRIMARY_ADMIN_EMAIL) {
    return null;
  }

  try {
    const raw = localStorage.getItem(CUSTOM_ORGANIZERS_KEY);
    if (raw) {
      const customMap: Record<string, AuthorizedOrganizer> = JSON.parse(raw);
      if (customMap[clean]) return customMap[clean];
    }
  } catch {}

  if (AUTHORIZED_ORGANIZERS[clean]) {
    return AUTHORIZED_ORGANIZERS[clean];
  }

  return null;
}

export function getAllAuthorizedOrganizers(): AuthorizedOrganizer[] {
  const removedSet = getRemovedOrganizersSet();
  const map: Record<string, AuthorizedOrganizer> = {};

  Object.entries(AUTHORIZED_ORGANIZERS).forEach(([email, org]) => {
    const cleanEmail = email.toLowerCase().trim();
    map[cleanEmail] = org;
  });

  try {
    const raw = localStorage.getItem(CUSTOM_ORGANIZERS_KEY);
    if (raw) {
      const customMap: Record<string, AuthorizedOrganizer> = JSON.parse(raw);
      Object.entries(customMap).forEach(([email, org]) => {
        const cleanEmail = email.toLowerCase().trim();
        if (!removedSet.has(cleanEmail)) {
          map[cleanEmail] = org;
        }
      });
    }
  } catch {}

  return Object.values(map);
}

export function addAuthorizedOrganizer(organizer: AuthorizedOrganizer): void {
  try {
    const cleanEmail = organizer.email.trim().toLowerCase();
    const removedSet = getRemovedOrganizersSet();
    if (removedSet.has(cleanEmail)) {
      removedSet.delete(cleanEmail);
      saveRemovedOrganizersSet(removedSet);
    }

    const raw = localStorage.getItem(CUSTOM_ORGANIZERS_KEY);
    const customMap: Record<string, AuthorizedOrganizer> = raw ? JSON.parse(raw) : {};
    customMap[cleanEmail] = { ...organizer, email: cleanEmail };
    localStorage.setItem(CUSTOM_ORGANIZERS_KEY, JSON.stringify(customMap));
    logAuditEvent(
      'CONFIG_UPDATE',
      `Synced authorized organizer UI entry: ${cleanEmail} (${organizer.role})`,
      'SUCCESS'
    );
  } catch {}
}

export function removeAuthorizedOrganizer(email: string): void {
  try {
    const cleanEmail = email.trim().toLowerCase();
    if (cleanEmail === PRIMARY_ADMIN_EMAIL) return;

    const removedSet = getRemovedOrganizersSet();
    removedSet.add(cleanEmail);
    saveRemovedOrganizersSet(removedSet);

    const raw = localStorage.getItem(CUSTOM_ORGANIZERS_KEY);
    if (raw) {
      const customMap: Record<string, AuthorizedOrganizer> = JSON.parse(raw);
      delete customMap[cleanEmail];
      localStorage.setItem(CUSTOM_ORGANIZERS_KEY, JSON.stringify(customMap));
    }

    logAuditEvent('CONFIG_UPDATE', `Removed authorized organizer: ${cleanEmail}`, 'SUCCESS');
  } catch {}
}

function storeUiSession(
  match: AuthorizedOrganizer,
  token: string,
  expiresAt: number,
  serverVerified: boolean,
  authProvider: OrganizerSession['authProvider']
): OrganizerSession {
  const now = Date.now();
  const session: OrganizerSession = {
    token,
    name: match.name,
    email: match.email,
    role: match.role,
    roleTitle: match.roleTitle,
    createdAt: now,
    expiresAt,
    deviceFingerprint: getDeviceFingerprint(),
    serverVerified,
    authProvider,
  };
  sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
  logAuditEvent(
    'LOGIN',
    `Session started [${match.roleTitle}] (${match.email}) via ${authProvider}`,
    'SUCCESS',
    match.name,
    match.roleTitle
  );
  return session;
}

/**
 * Checks if a live Supabase Auth session exists and matches an authorized row in `organizer_access`.
 * This is the primary server-verified identity path.
 */
export async function restoreSupabaseOrganizerSession(): Promise<OrganizerSession | null> {
  if (!isSupabaseConfigured || !supabase) return null;
  try {
    const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
    if (sessionError) return null;
    const authSession = sessionData?.session;
    const email = authSession?.user?.email?.trim().toLowerCase();
    const emailVerified =
      Boolean(authSession?.user?.email_confirmed_at) ||
      authSession?.user?.user_metadata?.email_verified === true;
    if (!authSession || !authSession.access_token || !email || !emailVerified) return null;

    const { data: accessRow, error: accessError } = await supabase
      .from('organizer_access')
      .select('email, role')
      .eq('email', email)
      .maybeSingle();

    if (accessError || !accessRow) return null;
    if (String(accessRow.email || '').trim().toLowerCase() !== email) return null;

    const mappedRole: OrganizerSession['role'] | null =
      accessRow.role === 'admin'
        ? 'superadmin'
        : accessRow.role === 'reception'
          ? 'reception'
          : accessRow.role === 'verifier'
            ? 'verifier'
            : accessRow.role === 'judge'
              ? 'judge'
              : accessRow.role === 'coordinator' || accessRow.role === 'organizer'
                ? 'coordinator'
                : null;
    if (!mappedRole) return null;

    const match: AuthorizedOrganizer = {
      email,
      name:
        (authSession.user.user_metadata?.full_name as string) ||
        checkEmailAuthorization(email)?.name ||
        email,
      role: mappedRole,
      roleTitle:
        mappedRole === 'superadmin'
          ? 'Chief Organizer & Admin'
          : mappedRole === 'judge'
            ? 'Faculty Judge'
            : mappedRole === 'reception'
              ? 'Reception & QR Desk'
              : mappedRole === 'verifier'
                ? 'Certificate Verifier'
                : 'Student Event Coordinator',
      isSuperAdmin: email === PRIMARY_ADMIN_EMAIL,
    };

    const expiresAt = authSession.expires_at
      ? authSession.expires_at * 1000
      : Date.now() + 4 * 60 * 60 * 1000;

    return storeUiSession(match, authSession.access_token, expiresAt, true, 'supabase');
  } catch {
    return null;
  }
}

/**
 * UI session initializer after a Google-verified email check.
 * Does NOT generate a forged cryptographic signature or grant backend authority —
 * Supabase Auth JWT / Apps Script server token is required for protected backend writes.
 */
export async function authenticateAuthorizedEmail(
  email: string,
  serverToken?: string,
  serverExpiresAt?: number,
  authProvider: OrganizerSession['authProvider'] = 'oauth_ui'
): Promise<{ success: boolean; session?: OrganizerSession; error?: string }> {
  const clean = email.trim().toLowerCase();
  if (!clean) {
    return { success: false, error: 'Email address is required.' };
  }

  const match = checkEmailAuthorization(clean);
  if (!match) {
    const nextFailed = recordFailedAttempt();
    const remaining = Math.max(0, 5 - nextFailed);
    let errorMsg = `Unauthorized Access: "${clean}" is not in the Authorized Organizer Directory. (${remaining} attempts remaining)`;
    if (nextFailed >= 5) {
      setLockoutDuration(60);
      errorMsg = 'Security alert: 5 failed authorization attempts. System locked for 60 seconds.';
    }
    logAuditEvent(
      'FAILED_LOGIN',
      `Unauthorized email access attempt: "${clean}"`,
      'ALERT',
      clean,
      'Unverified'
    );
    recordGuardEvent({
      severity: 'high',
      type: 'LOGIN_DENIED',
      actor: clean,
      source: 'organizer-auth',
      detail: 'Email not in Authorized Organizer Directory.',
    });
    return { success: false, error: errorMsg };
  }

  resetFailedAttempts();
  const expiresAt = serverExpiresAt || Date.now() + 4 * 60 * 60 * 1000;
  const session = storeUiSession(
    match,
    serverToken || '',
    expiresAt,
    Boolean(serverToken),
    authProvider
  );
  return { success: true, session };
}

/**
 * Server-side OTP Request (SEC-005 Fix):
 * Never generates OTP in browser, never stores OTP in sessionStorage, never returns `otpTestHint`.
 */
export async function sendOtpToAuthorizedEmail(
  email: string,
  scriptUrl: string
): Promise<{
  success: boolean;
  message: string;
  locked?: boolean;
  rateLimited?: boolean;
  retryAfterSec?: number;
}> {
  const clean = email.trim().toLowerCase();
  if (!clean || !clean.includes('@')) {
    return {
      success: false,
      message: 'Please enter a valid organizer email address.',
    };
  }
  if (!scriptUrl) {
    return {
      success: false,
      message: 'Email verification server URL is not configured.',
    };
  }

  // Client OTP spam guard: max 2/min; >5 in 15m hides Mail OTP instantly for 15m.
  const preStatus = recordOtpRequestAttempt();
  if (preStatus.hidden) {
    return {
      success: false,
      locked: true,
      retryAfterSec: preStatus.remainingSeconds,
      message: 'Email OTP is temporarily hidden due to repeated requests (>5). Please use Google Sign-In.',
    };
  }
  if (!preStatus.allowed && preStatus.reason === 'per_minute') {
    return {
      success: false,
      rateLimited: true,
      retryAfterSec: preStatus.remainingSeconds,
      message: `OTP limit reached (max 2 per minute). Please wait ${preStatus.remainingSeconds}s.`,
    };
  }

  // Always delegate authorization check strictly to the backend Apps Script endpoint.
  // Never pre-block non-primary organizers against an empty signed-out localStorage cache
  // (which previously broke OTP for ALL coordinators, judges, reception, and verifiers!).
  logAuditEvent('OTP_REQUEST', `Requested server-side OTP for ${clean}`, 'SUCCESS', clean, 'Pending Verification');
  recordGuardEvent({
    severity: 'info',
    type: 'OTP_REQUEST',
    actor: clean,
    source: 'organizer-otp',
    detail: 'Requested server-side 6-digit organizer OTP.',
  });

  try {
    const res = await fetch(scriptUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        action: 'sendadminotp',
        email: clean,
        name: clean.split('@')[0],
      }),
    });
    const data = await res.json();
    if (data && data.status === 'success') {
      return {
        success: true,
        message:
          data.message ||
          'If this email is authorized, a 6-digit security code has been sent to your Gmail inbox.',
      };
    }
    if (data && data.status === 'otp_locked') {
      const lockSec = Math.max(60, Number(data.retryAfterSec) || 900);
      lockOtpGuardTemporarily(lockSec * 1000);
      recordGuardEvent({
        severity: 'high',
        type: 'LOGIN_DENIED',
        actor: clean,
        source: 'otp-guard',
        detail: 'Server paused Mail OTP after repeated requests (>5).',
      });
      return {
        success: false,
        locked: true,
        retryAfterSec: lockSec,
        message: data.message || 'Email OTP temporarily hidden due to repeated requests. Please use Google Sign-In.',
      };
    }
    if (data && data.status === 'rate_limited') {
      return {
        success: false,
        rateLimited: true,
        retryAfterSec: Math.max(1, Number(data.retryAfterSec) || 60),
        message: data.message || 'OTP limit reached (max 2 per minute). Please wait before retrying.',
      };
    }
    return {
      success: false,
      message: data?.message || 'Failed to dispatch Security Code via Apps Script.',
    };
  } catch {
    return {
      success: false,
      message: 'Network error contacting Apps Script verification server. Please try again.',
    };
  }
}

/**
 * Server-side OTP Verification (Apps Script `verifyadminotp` + real JWT exchange):
 * 1. Verifies the 6-digit code strictly against Apps Script's hashed OTP store.
 * 2. In Firebase mode, exchanges the Apps Script `SES-...` token via `organizer-otp-exchange`
 *    for a real Firebase Custom Token verified against live `public.organizer_access` — so ALL
 *    Supabase RLS reads/writes work identically to Google Sign-In (never falls back to a fake
 *    client session!).
 */
export async function verifyEmailOtp(
  email: string,
  enteredOtp: string,
  scriptUrl?: string
): Promise<{ success: boolean; session?: OrganizerSession; error?: string }> {
  const clean = email.trim().toLowerCase();
  const cleanOtp = enteredOtp.trim().replace(/\D/g, '');

  if (!clean || cleanOtp.length !== 6) {
    return { success: false, error: 'Please enter the 6-digit Security Code sent to your email.' };
  }

  if (!scriptUrl) {
    return { success: false, error: 'Verification server URL is not configured.' };
  }

  try {
    const res = await fetch(scriptUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        action: 'verifyadminotp',
        email: clean,
        otp: cleanOtp,
      }),
    });
    const data = await res.json();
    if (data && data.status === 'success' && data.token) {
      // Firebase Third-Party Auth mode: exchange Apps Script session for a REAL Firebase JWT
      // verified server-side against live `public.organizer_access` (fail closed!).
      if (isSupabaseConfigured && activeAuthProvider === 'firebase') {
        const supabaseUrl = String(import.meta.env?.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '');
        const supabaseKey = String(import.meta.env?.VITE_SUPABASE_PUBLISHABLE_KEY || '').trim();
        if (!supabaseUrl || !supabaseKey) {
          return { success: false, error: 'Supabase endpoint is not configured for OTP session exchange.' };
        }
        const exRes = await fetch(`${supabaseUrl}/functions/v1/organizer-otp-exchange`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: supabaseKey },
          body: JSON.stringify({ sessionToken: data.token }),
        });
        const exData = (await exRes.json().catch(() => ({}))) as {
          ok?: boolean;
          customToken?: string;
          error?: string;
        };
        if (!exRes.ok || !exData.ok || !exData.customToken) {
          logAuditEvent('FAILED_LOGIN', `OTP session exchange rejected for ${clean}`, 'ALERT', clean, 'Unverified');
          return {
            success: false,
            error:
              exData.error ||
              'OTP verified by Apps Script, but could not establish your database session. Contact the Chief Organizer.',
          };
        }
        const { signInWithFirebaseCustomToken } = await import('../services/firebaseAuth');
        const fbRes = await signInWithFirebaseCustomToken(exData.customToken);
        if (!fbRes.ok) {
          return { success: false, error: fbRes.message || 'Could not establish Firebase session after OTP.' };
        }
        const sbSession = await restoreSupabaseOrganizerSession();
        if (!sbSession) {
          return {
            success: false,
            error: 'Access denied: your account is not active in Organizer Access Control.',
          };
        }
        resetFailedAttempts();
        return { success: true, session: sbSession };
      }

      resetFailedAttempts();
      return authenticateAuthorizedEmail(
        data.session?.email || clean,
        data.token,
        data.expiresAt,
        'apps_script'
      );
    }

    const nextFailed = recordFailedAttempt();
    if (nextFailed >= 5) {
      setLockoutDuration(60);
    }
    logAuditEvent('FAILED_LOGIN', `Invalid OTP attempt for ${clean}`, 'ALERT', clean, 'Unverified');
    recordGuardEvent({
      severity: 'high',
      type: 'LOGIN_DENIED',
      actor: clean,
      source: 'organizer-otp',
      detail: 'Incorrect or expired 6-digit organizer OTP.',
    });
    return { success: false, error: data?.message || 'Incorrect or expired 6-digit Security Code.' };
  } catch {
    return { success: false, error: 'Unable to reach verification server. Please try again.' };
  }
}

/**
 * Passcode authentication via backend `adminlogin` endpoint only (SEC-001 Fix).
 * Zero hardcoded passcodes or pre-computed hash directories exist in client source.
 */
export async function authenticatePasscode(
  enteredPass: string,
  enteredUser?: string,
  scriptUrl?: string
): Promise<{ success: boolean; session?: OrganizerSession; error?: string }> {
  const cleanPass = enteredPass.trim();
  if (!cleanPass || !scriptUrl) {
    return {
      success: false,
      error: 'Passcode verification requires the backend server endpoint.',
    };
  }

  try {
    const res = await fetch(scriptUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        action: 'adminlogin',
        userId: enteredUser?.trim() || 'admin',
        password: cleanPass,
      }),
    });
    const data = await res.json();
    if (data && data.status === 'success' && data.token) {
      resetFailedAttempts();
      const email = String(data.admin?.email || PRIMARY_ADMIN_EMAIL).toLowerCase();
      const match: AuthorizedOrganizer = {
        email,
        name: String(data.admin?.name || enteredUser || 'Chief Organizer'),
        role: 'superadmin',
        roleTitle: 'Chief Organizer & Admin',
        isSuperAdmin: email === PRIMARY_ADMIN_EMAIL,
      };
      return {
        success: true,
        session: storeUiSession(match, data.token, data.expiresAt || Date.now() + 4 * 3600 * 1000, true, 'apps_script'),
      };
    }

    const nextFailed = recordFailedAttempt();
    if (nextFailed >= 5) setLockoutDuration(60);
    logAuditEvent('FAILED_LOGIN', 'Failed server passcode authentication attempt', 'ALERT', enteredUser || 'Unknown', 'Unverified');
    return { success: false, error: data?.message || 'Invalid credentials.' };
  } catch {
    return { success: false, error: 'Unable to reach authentication server.' };
  }
}

/**
 * Validates active session metadata and prefers a real Supabase Auth session when present.
 */
export async function validateActiveSession(): Promise<OrganizerSession | null> {
  const sbSession = await restoreSupabaseOrganizerSession();
  if (sbSession) return sbSession;

  try {
    const raw = sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;

    const session: OrganizerSession = JSON.parse(raw);
    // Fail closed if NO live Supabase/Firebase JWT backs this session when Supabase is configured.
    // Closes the DevTools sessionStorage spoofing vector completely (cannot even open empty UI shell!).
    if (
      isSupabaseConfigured &&
      (session.authProvider === 'supabase' ||
        session.authProvider === 'oauth_ui' ||
        session.authProvider === 'apps_script' ||
        !session.token)
    ) {
      terminateSession('Server-verified session expired or revoked.');
      return null;
    }
    if (session.expiresAt && Date.now() > session.expiresAt) {
      terminateSession('Session expired.');
      return null;
    }

    const currentFp = getDeviceFingerprint();
    if (session.deviceFingerprint && session.deviceFingerprint !== currentFp) {
      terminateSession('Session device context changed.');
      return null;
    }

    return session;
  } catch {
    terminateSession('Session validation error.');
    return null;
  }
}

export function getOrganizerSessionSync(): OrganizerSession | null {
  try {
    const raw = sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const session = JSON.parse(raw) as OrganizerSession;
    if (session.expiresAt && Date.now() > session.expiresAt) {
      return null;
    }
    return session;
  } catch {
    return null;
  }
}

export function terminateSession(reason = 'Organizer logged out'): void {
  try {
    const raw = sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (raw) {
      const session: OrganizerSession = JSON.parse(raw);
      logAuditEvent('LOGOUT', `Session terminated: ${reason}`, 'SUCCESS', session.name, session.roleTitle);
    }
  } catch {}
  try {
    sessionStorage.removeItem(SESSION_STORAGE_KEY);
    sessionStorage.removeItem('synora_tickets_cache_v2');
    sessionStorage.removeItem('synora_last_registered_team_v2');
    sessionStorage.removeItem('synora_attendance_teams_v6');
    const ssKeys: string[] = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      if (k && (k.startsWith('synora_eval_draft_v1:') || k.startsWith('synora_tg_once:'))) {
        ssKeys.push(k);
      }
    }
    ssKeys.forEach((k) => sessionStorage.removeItem(k));
  } catch {}
  try {
    localStorage.removeItem('synora_last_activity_at');
    localStorage.removeItem('synora_attendance_teams_v5');
    localStorage.removeItem('synora_tickets_cache');
    localStorage.removeItem('synora_last_registered_team');
    localStorage.removeItem('synora_team_passwords_v1');
    localStorage.removeItem('synora_score_lock_overrides_v1');
  } catch {}
  if (isSupabaseConfigured && supabase) {
    void supabase.auth.signOut({ scope: 'local' }).catch(() => {});
  }
}

export function getLockoutStatus(): { isLocked: boolean; remainingSeconds: number } {
  try {
    const raw = localStorage.getItem(LOCKOUT_KEY);
    if (!raw) return { isLocked: false, remainingSeconds: 0 };
    const lockUntil = Number(raw);
    const now = Date.now();
    if (lockUntil > now) {
      return { isLocked: true, remainingSeconds: Math.ceil((lockUntil - now) / 1000) };
    }
    localStorage.removeItem(LOCKOUT_KEY);
  } catch {}
  return { isLocked: false, remainingSeconds: 0 };
}

export function setLockoutDuration(seconds: number): void {
  localStorage.setItem(LOCKOUT_KEY, String(Date.now() + seconds * 1000));
}

function getFailedAttemptsCount(): number {
  try {
    return Number(sessionStorage.getItem('synora_sec_failed_attempts') || '0');
  } catch {
    return 0;
  }
}

function recordFailedAttempt(): number {
  const current = getFailedAttemptsCount() + 1;
  sessionStorage.setItem('synora_sec_failed_attempts', String(current));
  return current;
}

function resetFailedAttempts(): void {
  sessionStorage.removeItem('synora_sec_failed_attempts');
  localStorage.removeItem(LOCKOUT_KEY);
}

export function logAuditEvent(
  action: AuditLogEntry['action'],
  details: string,
  status: AuditLogEntry['status'] = 'SUCCESS',
  operator = 'Desk Coordinator',
  role = 'Organizer'
): void {
  try {
    const raw = localStorage.getItem(AUDIT_LOG_KEY);
    const logs: AuditLogEntry[] = raw ? JSON.parse(raw) : [];

    const newEntry: AuditLogEntry = {
      id: `AUDIT-${Date.now().toString(36).toUpperCase()}`,
      timestamp:
        new Date().toLocaleTimeString('en-IN', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hour12: true,
        }) +
        ', ' +
        new Date().toLocaleDateString('en-GB'),
      operator,
      role,
      action,
      details,
      status,
    };

    logs.unshift(newEntry);
    if (logs.length > 100) logs.pop();

    localStorage.setItem(AUDIT_LOG_KEY, JSON.stringify(logs));
  } catch (e) {
    console.warn('Audit log write error:', e);
  }
}

export function getAuditLogs(): AuditLogEntry[] {
  try {
    const raw = localStorage.getItem(AUDIT_LOG_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}
