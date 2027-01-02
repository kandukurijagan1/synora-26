/**
 * Phase 1-5 Comprehensive Hardening Regression Tests
 * Covers: Server-Signed QR & Atomic Attendance (049), Zero-XOR Session Cache,
 * Registration Exemption Removal, Apps Script POST-Only & Enumeration Prevention,
 * CRLF Sync Parity, and Header Parity.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';

const read = (p) => fs.readFileSync(p, 'utf8');

test('Migration 049 enforces server-only HMAC keys, constant-time verify, and atomic row locks', () => {
  const sql = read('supabase/migrations/049_signed_qr_and_atomic_attendance.sql');
  assert.match(sql, /create table if not exists public\.qr_signing_keys/i);
  assert.match(sql, /alter table public\.qr_signing_keys enable row level security/i);
  assert.match(sql, /revoke all on table public\.qr_signing_keys from public, anon, authenticated/i);
  assert.match(sql, /gen_random_bytes\(32\)/i);
  assert.match(sql, /qr_constant_time_eq/i);
  assert.match(sql, /revoke all on function public\.qr_compute_signature\(text, text, bigint\) from public, anon, authenticated/i);
  assert.match(sql, /for update/i);
  assert.match(sql, /is_security_lockdown_active\(\)/i);
  assert.match(sql, /deleted_at is not null/i);
  assert.match(sql, /qr_revoked_at/i);
  assert.match(sql, /security_alerts/i);
  // Guard against known PostgreSQL syntax traps (special forms prefixed with pg_catalog.)
  assert.doesNotMatch(sql, /pg_catalog\.coalesce\s*\(/i);
  assert.doesNotMatch(sql, /pg_catalog\.position\s*\(/i);
  // Every SECURITY DEFINER function pins search_path
  const definerBlocks = sql.split(/create\s+or\s+replace\s+function\s+/i).slice(1);
  for (const blk of definerBlocks) {
    if (/security\s+definer/i.test(blk.slice(0, 450))) {
      assert.match(blk.slice(0, 450), /set\s+search_path\s*=/i);
    }
  }
  assert.ok(fs.existsSync('supabase/rollbacks/049_rollback.sql'));
});

test('api.ts removes fixed-key XOR encryption, fake QR PII payloads, and hardcoded email exemptions', () => {
  const api = read('src/services/api.ts');
  assert.doesNotMatch(api, /STORAGE_CIPHER_SALT/);
  assert.doesNotMatch(api, /function encryptPayload/);
  assert.doesNotMatch(api, /function decryptPayload/);
  assert.doesNotMatch(api, /SYN_ENC_/);
  assert.doesNotMatch(api, /kandukurijagan99/i);
  assert.doesNotMatch(api, /SYNORA26_SALT/);
  assert.doesNotMatch(api, /localStorage\.setItem\(ATTENDANCE_TEAMS_KEY/);
  assert.match(api, /sessionStorage/);
  assert.match(api, /ROSTER_CACHE_TTL_MS/);
  assert.match(api, /recordAttendanceAtomicInSupabase/);
  assert.match(api, /unmarkAttendanceAtomicInSupabase/);
  // reconstructTicketFromQr must fail closed (always return null)
  assert.match(api, /export function reconstructTicketFromQr\(_rawText: string\): TeamTicket \| null \{\s*return null;/);
  // generateSelfContainedQrPayload must NOT serialize email/phone/txnId
  const qrFnStart = api.indexOf('export function generateSelfContainedQrPayload(');
  const qrFnBody = api.slice(qrFnStart, qrFnStart + 300);
  assert.doesNotMatch(qrFnBody, /leaderEmail|leaderPhone|txnId|totalFee|memberDetails/);
  // Credentials must never be sent via GET query string for syncWithGoogleSheet / getAdminStats
  const statsIdx = api.indexOf('public static async getAdminStats(');
  const statsBody = api.slice(statsIdx, statsIdx + 500);
  assert.match(statsBody, /method:\s*'POST'/);
  assert.doesNotMatch(statsBody, /method:\s*'GET'/);
  const syncIdx = api.indexOf('private static async _syncWithGoogleSheetInner(');
  const syncBody = api.slice(syncIdx, syncIdx + 1200);
  assert.match(syncBody, /method:\s*'POST'/);
  assert.doesNotMatch(syncBody, /method:\s*'GET'/);
});

test('RegistrationSection removes hardcoded testing email exemptions', () => {
  const reg = read('src/components/home/RegistrationSection.tsx');
  assert.doesNotMatch(reg, /kandukurijagan99/i);
});

test('OrganizerPortal removes reconstructTicketFromQr and checks backend attendance results', () => {
  const op = read('src/components/organizer/OrganizerPortal.tsx');
  assert.doesNotMatch(op, /reconstructTicketFromQr/);
  assert.match(op, /isSignedQrV3Payload/);
  assert.match(op, /if \(!res\.success\) \{\s*soundFX\.playWarning\(\);/);
});

test('DigitalPassView uses server-signed PII-free QR pass and masks contact details in PDF', () => {
  const dp = read('src/components/pass/DigitalPassView.tsx');
  assert.match(dp, /issueSignedQrPassInSupabase/);
  assert.match(dp, /maskEmail\(ticket\.leaderEmail/);
  assert.match(dp, /maskPhone\(ticket\.leaderPhone/);
  assert.doesNotMatch(dp, /`Email: \$\{ticket\.leaderEmail/);
  assert.doesNotMatch(dp, /`Phone: \$\{ticket\.leaderPhone/);
});

test('Apps Script Code.gs blocks state-changing/token GETs, stops enumeration, and syncs CRLF to appsScriptSource.ts', () => {
  const gs = read('google-apps-script/Code.gs');
  const mod = read('src/data/appsScriptSource.ts');
  assert.equal((gs.match(/(?<!\r)\n/g) || []).length, 0, 'Code.gs must use consistent CRLF endings');
  assert.ok(mod.includes(JSON.stringify(gs)), 'appsScriptSource.ts must match Code.gs exactly');

  // Verify credential query strings are rejected in doGet
  assert.match(gs, /CREDENTIALS_IN_URL_FORBIDDEN/);
  assert.match(gs, /var PUBLIC_GET_ACTIONS = \{/);
  assert.match(gs, /if \(!PUBLIC_GET_ACTIONS\[action\]\)/);
  assert.match(gs, /code:\s*"USE_POST"/);
  assert.match(gs, /function findTicketByExactTeamId_\(/);
  assert.match(gs, /var isUnlimitedWhitelisted = Boolean\(isVerifiedAdmin\)/);
  assert.match(gs, /setXFrameOptionsMode\(HtmlService\.XFrameOptionsMode\.DEFAULT\)/);
  assert.doesNotMatch(gs, /XFrameOptionsMode\.ALLOWALL/);
});

test('supabaseApi does not queue auth/policy denials into offline check-in queue', () => {
  const sbApi = read('src/services/supabaseApi.ts');
  assert.match(sbApi, /function isAuthOrPolicyError\(/);
  assert.match(sbApi, /if \(isAuthOrPolicyError\(error\)\) \{\s*return \{ ok: false, queued: false, message: error\.message \};\s*\}/);
});

test('public/_headers matches netlify.toml security directives', () => {
  const hdrs = read('public/_headers');
  assert.match(hdrs, /X-Permitted-Cross-Domain-Policies:\s*none/);
  assert.match(hdrs, /Cross-Origin-Resource-Policy:\s*same-origin/);
  assert.match(hdrs, /frame-ancestors 'none'/);
  assert.match(hdrs, /object-src 'none'/);
});

test('HMAC-SHA256 v3 QR format rejects single-bit tampering (reference check)', () => {
  const key = crypto.randomBytes(32);
  const teamId = 'SYN26-TEST-1234';
  const epoch = 1798876800;
  const keyId = 'k20270102_abc123';
  const sign = (tId, ep, kId) =>
    crypto.createHmac('sha256', key).update(`SYN26|v3|${tId}|${ep}|${kId}`).digest('hex').slice(0, 32);
  const validSig = sign(teamId, epoch, keyId);
  const tamperedIdSig = sign('SYN26-EVIL-1234', epoch, keyId);
  const tamperedEpochSig = sign(teamId, epoch + 1, keyId);
  assert.equal(crypto.timingSafeEqual(Buffer.from(validSig), Buffer.from(sign(teamId, epoch, keyId))), true);
  assert.equal(crypto.timingSafeEqual(Buffer.from(validSig), Buffer.from(tamperedIdSig)), false);
  assert.equal(crypto.timingSafeEqual(Buffer.from(validSig), Buffer.from(tamperedEpochSig)), false);
});
