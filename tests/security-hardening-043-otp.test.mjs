import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Code.gs exposes verifyadminsession on POST only and restricts to STAFF_ROLES', () => {
  const code = read('google-apps-script/Code.gs');
  const postIdx = code.indexOf('function doPost(e)');
  assert.ok(postIdx > 0, 'doPost must exist');
  const getSection = code.slice(code.indexOf('function doGet(e)'), postIdx);
  const postSection = code.slice(postIdx);

  assert.equal(getSection.includes('verifyadminsession'), false, 'verifyadminsession must NOT be allowed on GET');
  assert.ok(postSection.includes('action === "verifyadminsession"'), 'verifyadminsession must exist on POST');
  assert.ok(
    postSection.includes('getAuthenticatedSession(mergedParams)') &&
      postSection.includes('STAFF_ROLES.indexOf('),
    'verifyadminsession must validate session token and STAFF_ROLES'
  );
});

test('organizer-otp-exchange prevents SSRF, checks live organizer_access, enforces emailVerified, and grants only authenticated claim', () => {
  const fn = read('supabase/functions/organizer-otp-exchange/index.ts');

  // Must pin Apps Script URL (no client-supplied URL)
  assert.ok(fn.includes('DEFAULT_APPS_SCRIPT_URL'), 'must pin default Apps Script URL');
  assert.ok(
    !/body\.scriptUrl|body\.appsScriptUrl|body\.url/i.test(fn),
    'must never accept script URL from client request'
  );
  assert.ok(
    fn.includes("https:\\/\\/script\\.google\\.com\\/macros\\/s\\/"),
    'must validate configured Apps Script URL pattern'
  );

  // Must validate SES token format and call POST verifyadminsession
  assert.ok(fn.includes("/^SES-[A-Za-z0-9-]{20,100}$/.test(sessionToken)"));
  assert.ok(fn.includes("action: 'verifyadminsession'"));

  // Must check live public.organizer_access with service role and audit denials + successes
  assert.ok(fn.includes(".from('organizer_access')"));
  assert.ok(fn.includes("OTP_EXCHANGE_DENIED"));
  assert.ok(fn.includes("OTP_EXCHANGE_SUCCESS"));
  assert.ok(fn.includes("disabled === true"), 'must reject disabled Firebase users');

  // Must never embed admin/superadmin/organizer claims inside Firebase token
  assert.ok(fn.includes("claims: { role: 'authenticated' }"));
  assert.ok(
    !/claims:\s*\{\s*role:\s*['"](?:admin|superadmin|organizer|coordinator|judge)['"]/.test(fn),
    'must never mint privileged claims'
  );
  assert.ok(fn.includes('forbiddenClaimKeys'), 'must strip stray privileged custom claims');
  assert.ok(fn.includes('needsEmailVerified'), 'must repair emailVerified:false on existing Firebase users');
  assert.ok(
    !/details:\s*\{[^}]*(?:sessionToken|customToken)/.test(fn),
    'audit log must never record raw tokens'
  );
});

test('security.ts delegates OTP check to backend, exchanges via organizer-otp-exchange, and fails closed on spoofed sessionStorage', () => {
  const sec = read('src/utils/security.ts');
  const sendFnStart = sec.indexOf('export async function sendOtpToAuthorizedEmail');
  const verifyFnStart = sec.indexOf('export async function verifyEmailOtp');
  const sendFn = sec.slice(sendFnStart, verifyFnStart);
  assert.equal(
    sendFn.includes('checkEmailAuthorization('),
    false,
    'sendOtpToAuthorizedEmail must not pre-block signed-out staff against empty localStorage'
  );

  const passFnStart = sec.indexOf('export async function authenticatePasscode');
  const verifyFn = sec.slice(verifyFnStart, passFnStart);
  assert.ok(verifyFn.includes('/functions/v1/organizer-otp-exchange'));
  assert.ok(verifyFn.includes('signInWithFirebaseCustomToken'));
  assert.ok(verifyFn.includes('restoreSupabaseOrganizerSession'));

  const valStart = sec.indexOf('export async function validateActiveSession');
  const syncStart = sec.indexOf('export function getOrganizerSessionSync');
  const valFn = sec.slice(valStart, syncStart);
  assert.ok(valFn.includes("session.authProvider === 'supabase'"));
  assert.ok(valFn.includes("session.authProvider === 'oauth_ui'"));
  assert.ok(valFn.includes("session.authProvider === 'apps_script'"));
  assert.ok(valFn.includes('terminateSession('));
});

test('OrganizerPortal handleSendOtp keeps OTP prompt on resend failure and uses submit button', () => {
  const ui = read('src/components/organizer/OrganizerPortal.tsx');
  const handlerStart = ui.indexOf('const handleSendOtp = async');
  const handlerEnd = ui.indexOf('const handleVerifyOtp = async');
  const handler = ui.slice(handlerStart, handlerEnd);
  assert.equal(
    handler.includes('checkEmailAuthorization('),
    false,
    'handleSendOtp must not pre-block staff via localStorage cache'
  );
  assert.ok(handler.includes('keepExistingPrompt'), 'resend must preserve active OTP prompt');
  assert.ok(
    ui.includes('type="submit"') && ui.includes('Send 6-Digit Login Code'),
    'OTP send button must submit the form cleanly'
  );
});

test('Migration 043 hardens all 6 RLS + 2 storage policies with auth_email_is_verified() and pins search_path on 5 RPCs', () => {
  const sql = read('supabase/migrations/043_security_hardening_email_verified.sql');
  const rollback = read('supabase/rollbacks/043_rollback.sql');

  const expectedPolicies = [
    'Users read own access row',
    'Leader reads own or staff reads all feedback',
    'Judge reads own or staff reads all scores',
    'Admin or unlocked owner updates score',
    'Users read own support tickets',
    'Authorized staff or verified leader insert team',
    'Authenticated upload submissions',
    'Leader read own submissions',
  ];
  for (const name of expectedPolicies) {
    assert.ok(sql.includes(`"${name}"`), `043 must harden policy: ${name}`);
    assert.ok(rollback.includes(`"${name}"`), `043 rollback must restore policy: ${name}`);
  }
  const verifiedMatches = sql.match(/\(select public\.auth_email_is_verified\(\)\)/g) || [];
  assert.ok(verifiedMatches.length >= 8, `expected >=8 auth_email_is_verified() checks, found ${verifiedMatches.length}`);

  const expectedRpcs = [
    'delete_team_registration(text)',
    'get_active_sessions(integer)',
    'send_user_ping(text, text, text, text, integer, text)',
    'set_registration_edit_access(text, boolean)',
    'set_team_payment_status(text, text, text)',
  ];
  for (const rpc of expectedRpcs) {
    assert.ok(
      sql.includes(`alter function public.${rpc} set search_path = pg_catalog, public, pg_temp;`),
      `043 must pin search_path for ${rpc}`
    );
    assert.ok(
      rollback.includes(`alter function public.${rpc} set search_path = public;`),
      `043 rollback must restore search_path for ${rpc}`
    );
  }
});

test('firebase-claim-role assigns exclusively role:authenticated and ignores spoofed client role bodies', () => {
  const fn = read('supabase/functions/firebase-claim-role/index.ts');
  assert.ok(fn.includes('const uid = verified.id;'), 'target UID must come exclusively from verified JWT');
  assert.ok(fn.includes("const nextClaims: Record<string, unknown> = { ...existingClaims, role: 'authenticated' };"));
  assert.ok(!/req\.json\(\)/.test(fn), 'firebase-claim-role must never read role/uid from request body');
});
