import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const read = (rel) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

test('Migration 047 derives attacker email strictly from verified JWT, protects staff, and auto-blocks spam at 3/10m', () => {
  const sql = read('supabase/migrations/047_organizer_intrusion_tracking_and_email_blocks.sql');

  // Strict RLS + service_role-only tables & lookup helper
  assert.match(sql, /create table if not exists public\.blocked_emails/i);
  assert.match(sql, /create table if not exists public\.organizer_login_attempts/i);
  assert.match(sql, /revoke all on table public\.blocked_emails from public, anon, authenticated;/i);
  assert.match(sql, /revoke all on function public\.is_email_blocked\(text\) from public, anon, authenticated;/i);

  // Never takes spoofable email parameter on public-callable report RPC
  assert.match(sql, /create or replace function public\.report_unauthorized_organizer_attempt\(\s*p_source text default 'organizer_google'/i);
  assert.match(sql, /auth\.jwt\(\) ->> 'email'/i);
  assert.match(sql, /public\.auth_email_is_verified\(\)/i);

  // Protects active staff from auto-block and manual block
  assert.match(sql, /from public\.organizer_access oa/i);
  assert.match(sql, /Cannot block an active authorized organizer/i);

  // 3 attempts in 10 minutes -> 24h auto-block + critical alert + full email shared
  assert.match(sql, /v_threshold integer := 3;/);
  assert.match(sql, /interval '10 minutes'/);
  assert.match(sql, /interval '24 hours'/);
  assert.match(sql, /'email_auto_blocked'/);
  assert.match(sql, /'unknown_organizer_login'/);
  assert.match(sql, /'critical'/);
});

test('Edge Functions enforce blocked_emails and Telegram shares exact email strictly for unknown Organizer attempts', () => {
  const claimFn = read('supabase/functions/firebase-claim-role/index.ts');
  assert.match(claimFn, /isEmailBlockedOnServer/);
  assert.match(claimFn, /EMAIL_BLOCKED/);

  const otpFn = read('supabase/functions/organizer-otp-exchange/index.ts');
  assert.match(otpFn, /rpc\('is_email_blocked'/);
  assert.match(otpFn, /EMAIL_BLOCKED/);
  assert.match(otpFn, /'unknown_organizer_login'/);

  const tgFn = read('supabase/functions/telegram-security-guard/index.ts');
  assert.match(tgFn, /shareFullEmailCategories = new Set\(\['unknown_organizer_login', 'email_auto_blocked'\]\)/);
  assert.match(tgFn, /redactEmail\(record\.actor_email\)/);
});

test('OrganizerPortal reports unauthorized attempts BEFORE terminating the verified session', () => {
  const portal = read('src/components/organizer/OrganizerPortal.tsx');
  const reportIdx = portal.indexOf("reportUnauthorizedOrganizerAttempt('organizer_google')");
  const terminateIdx = portal.indexOf("terminateSession('Unauthorized account attempted Organizer Desk login.')");
  assert.ok(reportIdx > 0, 'Must call reportUnauthorizedOrganizerAttempt');
  assert.ok(terminateIdx > 0, 'Must terminate unauthorized session');
  assert.ok(reportIdx < terminateIdx, 'Must report with verified JWT BEFORE terminating session');
});
