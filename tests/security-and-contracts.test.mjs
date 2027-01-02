import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';

const ROOT = process.cwd();

function readText(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function listFilesRecursive(dir) {
  const full = path.join(ROOT, dir);
  if (!fs.existsSync(full)) return [];
  const results = [];
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    const entryPath = path.join(full, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesRecursive(path.relative(ROOT, entryPath)));
    } else {
      results.push(path.relative(ROOT, entryPath));
    }
  }
  return results;
}

// ---------------------------------------------------------------------------
// 1. Secret Hygiene Tests (SEC-001)
// ---------------------------------------------------------------------------
test('No hardcoded credentials, bot tokens, or fallback passcodes remain in source', () => {
  const forbiddenPatterns = [
    /192472374@jagan/,
    /8766828763:/,
    /ORGANIZER_CRISPR26/,
    /SYNORA-ADMIN-2026/,
    /DR_IESHITA#/,
    /IET#VERIFIER/,
    /JAGAN#CHIEF/,
    /sb_secret_[A-Za-z0-9_-]+/,
    /otpTestHint/,
    /CRISPR26_SIMATS_ENGINEERING_SECURE_SALT_v2/,
  ];

  const files = [
    ...listFilesRecursive('src'),
    ...listFilesRecursive('google-apps-script'),
    ...listFilesRecursive('supabase/functions'),
    'test_sync.js',
    'test_checkin.js',
    '.env.example',
  ].filter((f) => fs.existsSync(path.join(ROOT, f)));

  const stripComments = (src) =>
    src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

  const violations = [];
  for (const file of files) {
    const content = file.endsWith('.ts') || file.endsWith('.tsx') || file.endsWith('.js') || file.endsWith('.gs')
      ? stripComments(readText(file))
      : readText(file);
    for (const pat of forbiddenPatterns) {
      if (pat.test(content)) {
        violations.push(`${file} matched ${pat}`);
      }
    }
  }
  assert.deepEqual(violations, [], `Found forbidden secrets: ${violations.join('; ')}`);
});

test('.gitignore excludes .env and sensitive env files', () => {
  const gitignore = readText('.gitignore');
  assert.match(gitignore, /^\.env$/m);
  assert.match(gitignore, /^\.env\.\*$/m);
  assert.match(gitignore, /^!\.env\.example$/m);
});

// ---------------------------------------------------------------------------
// 2. Google Apps Script Security & Syntax Tests (SEC-002, SEC-005, SEC-008, SEC-017)
// ---------------------------------------------------------------------------
test('google-apps-script/Code.gs parses cleanly as valid JavaScript', () => {
  const code = readText('google-apps-script/Code.gs');
  assert.doesNotThrow(() => new Function(code));
});

test('Apps Script enforces centralized auth middleware, exact email match, and no PIN leaks', () => {
  const code = readText('google-apps-script/Code.gs');
  assert.match(code, /function requireAuthorizedRequest\(/);
  assert.match(code, /function verifyEvaluatorPinHash\(/);
  assert.match(code, /function handleVerifyAdminOtp\(/);
  assert.doesNotMatch(code, /clean\.startsWith\(AUTHORIZED_ADMIN_EMAILS/);
  assert.doesNotMatch(code, /pin:\s*String\(row\[5\]/);
  assert.match(code, /\^\[a-zA-Z_\$\]\[a-zA-Z0-9_\$\.\]/);
  assert.doesNotMatch(code, /telegram|TELEGRAM_/i);
});

test('src/data/appsScriptSource.ts exports GOOGLE_APPS_SCRIPT_SOURCE matching Code.gs', () => {
  const code = readText('google-apps-script/Code.gs');
  const tsSource = readText('src/data/appsScriptSource.ts');
  assert.match(tsSource, /export const GOOGLE_APPS_SCRIPT_SOURCE = /);
  assert.ok(tsSource.includes(JSON.stringify(code)), 'appsScriptSource.ts is out of sync with Code.gs');
});

// ---------------------------------------------------------------------------
// 3. Edge Function Security Contract Tests (SEC-010)
// ---------------------------------------------------------------------------
test('send-certificate-email Edge Function enforces JWT auth, DB lookup, escaping, and MIME checks', () => {
  const fnCode = readText('supabase/functions/send-certificate-email/index.ts');
  assert.doesNotMatch(fnCode, /--no-verify-jwt/);
  assert.match(fnCode, /verifyBearerJwt\(jwt, adminClient/);
  assert.match(readText('supabase/functions/_shared/verifyAuthJwt.ts'), /adminClient\.auth\.getUser\(jwt\)/);
  assert.match(fnCode, /from\('organizer_access'\)/);
  assert.match(fnCode, /escapeHtml\(/);
  assert.match(fnCode, /ALLOWED_MIME_TYPES/);
  assert.match(fnCode, /MAX_SINGLE_BYTES/);
  assert.match(fnCode, /DUPLICATE_DISPATCH/);
  assert.match(fnCode, /teamRow\.leader_email/);
});

// ---------------------------------------------------------------------------
// 4. Migration 002 Security Hardening Tests (SEC-003, SEC-006, SEC-011, SEC-012, SEC-013, SEC-014)
// ---------------------------------------------------------------------------
test('002_security_hardening.sql removes public FOR ALL policies and adds concurrency/auth RPCs', () => {
  const sql = readText('supabase/migrations/002_security_hardening.sql');
  assert.doesNotMatch(sql, /for all to anon/i);
  assert.match(sql, /drop policy if exists "Public access announcements"/i);
  assert.match(sql, /drop policy if exists "Public access multi_judge_scores"/i);
  assert.match(sql, /pg_advisory_xact_lock/);
  assert.match(sql, /lock_team_problem_statement_verified/);
  assert.match(sql, /submit_team_project/);
  assert.match(sql, /create_mentor_request_verified/);
  assert.match(sql, /new\.team_password := null/i);
  assert.match(sql, /'receipts'/);
  assert.match(sql, /revoke execute on function public\.auth_has_role\(text\[\]\) from public, anon/i);
  assert.match(sql, /Staff read judge_scores/);
  assert.match(sql, /Public register pending team/);
  assert.match(sql, /get_public_pass/);
  assert.match(sql, /idx_teams_team_id_upper/);
  assert.match(sql, /idx_teams_leader_phone_last10/);
  assert.match(sql, /v_authenticated boolean := false/);
  assert.doesNotMatch(sql, /v_matched\.team_id is null/i);
  assert.match(sql, /verify_team_upload_secret/);

  // Every CREATE POLICY must have a preceding DROP POLICY IF EXISTS for idempotent re-runs
  const createdPolicies = [...sql.matchAll(/create policy "([^"]+)"/gi)].map((m) => m[1]);
  const droppedPolicies = new Set([...sql.matchAll(/drop policy if exists "([^"]+)"/gi)].map((m) => m[1]));
  const missingDrops = createdPolicies.filter((p) => !droppedPolicies.has(p));
  assert.deepEqual(missingDrops, [], `Policies missing DROP IF EXISTS: ${missingDrops.join(', ')}`);
});

test('Staging seed, verification SQL, and upload-registration-doc Edge Function exist with guards', () => {
  const seed = readText('supabase/seeds/staging_test_data.sql');
  assert.match(seed, /Safety abort/);
  const verify = readText('supabase/tests/verify_security_and_rls.sql');
  assert.match(verify, /RLS enabled on all 15 public tables/);
  assert.match(verify, /get_public_pass/);
  const uploadFn = readText('supabase/functions/upload-registration-doc/index.ts');
  assert.match(uploadFn, /upsert:\s*false/);
  assert.match(uploadFn, /ALLOWED_MIME_TYPES/);
  assert.match(uploadFn, /teamRow\.checked_in/);
  assert.match(uploadFn, /verify_team_upload_secret/);
  assert.match(uploadFn, /matchesMagicBytes/);
  assert.match(uploadFn, /MAX_REQUEST_BYTES/);
  assert.match(uploadFn, /TEAM_ID_PATTERN/);
  assert.match(uploadFn, /\.remove\(\[path\]\)/);
  const sbApi = readText('src/services/supabaseApi.ts');
  assert.match(sbApi, /teamPassword:\s*generatedPwd/);
});

test('Migration 003 implements passwordless Team Leader Google OAuth RPCs with strict ownership checks', () => {
  const sql = readText('supabase/migrations/003_leader_google_auth.sql');
  assert.match(sql, /get_my_leader_team/);
  assert.match(sql, /lock_team_problem_statement_google/);
  assert.match(sql, /submit_team_project_google/);
  assert.match(sql, /create_mentor_request_google/);
  assert.match(sql, /revoke execute on function public\.get_my_leader_team\(\) from public, anon/i);
  assert.match(sql, /revoke execute on function public\.submit_team_project_google/i);
  assert.match(sql, /lower\(trim\(coalesce\(v_team\.leader_email, ''\)\)\) <> v_email/i);
  const teamView = readText('src/components/team/TeamPortalView.tsx');
  assert.match(teamView, /signInTeamLeaderWithGoogleOAuth/);
  assert.match(teamView, /Continue with Google \(Team Leader\)/);
  // Password / Entry Ref / Pass ID login clutter must stay removed
  assert.doesNotMatch(teamView, /loginTeamWithPassword|loginTeamPortal|Entry Ref|showTeamPwd|showPassId/);
  const accessMgr = readText('src/components/organizer/AccessManager.tsx');
  assert.doesNotMatch(accessMgr, /Entry Ref|Passwords Vault|resetTeamPassword|generateMissingTeamPasswords/);
  const orgPortal = readText('src/components/organizer/OrganizerPortal.tsx');
  assert.doesNotMatch(orgPortal, /Entry Ref|Team Portal Password|resetTeamPassword|getLocalTeamPasswordsMap/);
  assert.match(orgPortal, /signInWithSupabaseGoogleOAuth/);
  assert.match(orgPortal, /restoreSupabaseOrganizerSession/);
  // Prevent double-hash OAuth redirects (?team=1#team#access_token=...)
  const platformSvc = readText('src/services/platformService.ts');
  assert.doesNotMatch(platformSvc, /redirectTo:.*\?team=1#team/);
  assert.doesNotMatch(platformSvc, /redirectTo:.*\?organizer=1#organizer/);
  // PKCE prevents access tokens from appearing in browser URLs
  const sbClient = readText('src/services/supabaseClient.ts');
  assert.match(sbClient, /flowType:\s*'pkce'/);
  // Migration 004 provides safe public RPCs + full RLS lockdown including storage & organizer_access
  const mig004 = readText('supabase/migrations/004_public_rpcs_and_lockdown.sql');
  assert.match(mig004, /get_problem_statement_usage/);
  assert.match(mig004, /get_public_leaderboard/);
  assert.match(mig004, /get_my_leader_team_status/);
  assert.match(mig004, /drop policy if exists "Allow public select on organizer_access"/i);
  assert.match(mig004, /revoke all on[\s\S]*public\.teams[\s\S]*from anon/i);
  assert.match(mig004, /update storage\.buckets set public = false where id in \('receipts', 'submissions'\)/i);
  // No exposed Google OAuth Client ID, legacy GIS button, sample team pass, or Unmask button in UI
  assert.doesNotMatch(orgPortal, /Google OAuth Settings|googleBtnContainerRef|902168382803-/);
  const hackathonData = readText('src/data/hackathonData.ts');
  assert.doesNotMatch(hackathonData, /902168382803-|googleClientId/);
  const appTsx = readText('src/App.tsx');
  assert.doesNotMatch(appTsx, /SYN26-XC9Y-P362/);
  const passView = readText('src/components/pass/DigitalPassView.tsx');
  assert.doesNotMatch(passView, /sampleTicket|Unmask Details|SYN26-XC9Y-P362/);
  // Registration requires verified Google login and locks leader_email at UI and DB RLS level
  assert.match(platformSvc, /signInForRegistrationWithGoogleOAuth/);
  assert.doesNotMatch(platformSvc, /redirectTo:.*\?register=1#/);
  const regView = readText('src/components/home/RegistrationSection.tsx');
  assert.match(regView, /signInForRegistrationWithGoogleOAuth/);
  assert.match(regView, /Verified &amp; Locked/);
  assert.match(regView, /readOnly/);
  const mig005 = readText('supabase/migrations/005_verified_registration_rls.sql');
  assert.match(mig005, /revoke insert on public\.teams from anon/i);
  assert.match(mig005, /lower\(trim\(coalesce\(leader_email, ''\)\)\) = lower\(trim\(coalesce\(auth\.jwt\(\) ->> 'email', ''\)\)\)/i);
  // Migration 006 enforces read-only post-registration lock with admin-only one-time edit unlock
  const mig006 = readText('supabase/migrations/006_registration_edit_lock.sql');
  assert.match(mig006, /registration_edit_unlocked/);
  assert.match(mig006, /get_my_registered_team/);
  assert.match(mig006, /update_my_registered_team/);
  assert.match(mig006, /set_registration_edit_access/);
  assert.match(mig006, /registration_edit_unlocked = false/);
  assert.match(mig006, /revoke execute on function public\.set_registration_edit_access/i);
  assert.match(orgPortal, /Allow Reg Edit/);
  assert.match(regView, /fetchMyRegisteredTeamFromSupabase/);
  assert.match(regView, /updateMyRegisteredTeamInSupabase/);
  // Migration 007 strictly blocks teammates from Team Portal login and flags them immediately on registration
  const mig007 = readText('supabase/migrations/007_teammate_access_rules.sql');
  assert.match(mig007, /TEAMMATE_NOT_ALLOWED/);
  assert.match(mig007, /TEAMMATE_ONLY/);
  assert.match(mig007, /revoke execute on function public\.get_my_leader_team\(\) from public, anon/i);
  assert.match(regView, /TEAMMATE_ONLY/);
  assert.match(regView, /Already Registered as Team Member/);
  assert.doesNotMatch(teamView, /loadSavedTeamSession/);
  // Migration 008 + complete admin team registration deletion (Supabase, cache, Apps Script)
  const mig008 = readText('supabase/migrations/008_delete_team_registration.sql');
  assert.match(mig008, /delete_team_registration/);
  assert.match(mig008, /auth_has_role\(array\['admin'\]\)/);
  assert.match(mig008, /revoke execute on function public\.delete_team_registration\(text\) from public, anon/i);
  const codeGs = readText('google-apps-script/Code.gs');
  assert.match(codeGs, /function handleDeleteTeam\(/);
  assert.match(codeGs, /action === "deleteteam"/);
  const sbApi = readText('src/services/supabaseApi.ts');
  assert.match(sbApi, /deleteTeamRegistrationInSupabase/);
  const apiTs = readText('src/services/api.ts');
  assert.match(apiTs, /removeTicketFromCache/);
  assert.match(orgPortal, /Delete Registration\?/);
  // Private receipts/ID cards must use signed URLs (never raw relative hrefs) + internal ₹0 display
  const mig009 = readText('supabase/migrations/009_staff_read_receipts.sql');
  assert.match(mig009, /Staff read private receipts/);
  assert.match(orgPortal, /getSignedStorageUrl/);
  assert.match(orgPortal, /handleOpenPrivateDoc/);
  assert.doesNotMatch(orgPortal, /href=\{selectedTeam\.collegeIdCardUrl\}/);
  assert.doesNotMatch(orgPortal, /href=\{selectedTeam\.paymentScreenshotUrl\}/);
  // Mentor Help Queue removed & Project Submission Hub gated behind Admin toggle (default OFF / Face-to-Face)
  assert.doesNotMatch(teamView, /Request Mentor Help|createMentorRequest|Live Mentor/);
  const analyticsHub = readText('src/components/organizer/OrganizerAnalyticsHub.tsx');
  assert.doesNotMatch(analyticsHub, /Live Mentor Help Queue|fetchMentorRequests|subscribeToMentorRequestsRealtime/);
  assert.doesNotMatch(platformSvc, /export async function createMentorRequest|export async function fetchMentorRequests/);
  const mig010 = readText('supabase/migrations/010_project_submission_toggle.sql');
  assert.match(mig010, /add column if not exists project_submission_enabled boolean not null default false/i);
  assert.match(mig010, /SUBMISSION_DISABLED/);
  assert.match(mig010, /revoke execute on function public\.submit_team_project_google[\s\S]*from public, anon/i);
  assert.match(mig010, /revoke execute on function public\.submit_team_project\([\s\S]*from public, anon/i);
  assert.doesNotMatch(teamView, /Face-to-Face Project Evaluation/);
  assert.match(teamView, /ticket\.problemStatementLocked && projectSubmissionEnabled/);
  const eventCfgMgr = readText('src/components/organizer/EventConfigManager.tsx');
  assert.match(eventCfgMgr, /Project Submission Hub Form/);
  assert.match(eventCfgMgr, /projectSubmissionEnabled/);
  const subHub = readText('src/components/organizer/SubmissionsHub.tsx');
  assert.match(subHub, /projectSubmissionEnabled/);
  // Migration 011: Admin hide/release toggle for Team Portal button & /#team access
  const mig011 = readText('supabase/migrations/011_team_portal_toggle.sql');
  assert.match(mig011, /add column if not exists team_portal_enabled boolean not null default false/i);
  assert.match(mig011, /TEAM_PORTAL_CLOSED/);
  assert.match(mig011, /TEAMMATE_NOT_ALLOWED/);
  assert.match(mig011, /revoke execute on function public\.get_my_leader_team\(\) from public, anon/i);
  assert.match(appTsx, /onOpenTeam=\{teamPortalEnabled \? \(\) => navigateToView\('team'\) : undefined\}/);
  assert.match(teamView, /Team Portal Not Open Yet/);
  assert.match(eventCfgMgr, /Release Team Portal/);
  assert.match(eventCfgMgr, /Hide Team Portal/);
  // College Mailer Apps Script + ZIP relay via send-certificate-email Edge Function
  const mailerGs = readText('google-apps-script/CollegeMailer.gs');
  assert.doesNotThrow(() => new Function(mailerGs));
  assert.match(mailerGs, /function safeEqual\(/);
  assert.match(mailerGs, /MAILER_SECRET/);
  assert.match(mailerGs, /isZipBytes/);
  assert.match(mailerGs, /MailApp\.getRemainingDailyQuota/);
  const edgeMail = readText('supabase/functions/send-certificate-email/index.ts');
  assert.match(edgeMail, /application\/zip/);
  assert.match(edgeMail, /COLLEGE_MAILER_URL/);
  assert.match(edgeMail, /COLLEGE_MAILER_SECRET/);
  assert.match(edgeMail, /hasZipMagicPrefix/);
  assert.match(edgeMail, /const allowIneligible = Boolean\(body\?\.allowIneligible\) && isAdmin;/);
  assert.match(edgeMail, /const forceResend = Boolean\(body\?\.forceResend\) && isAdmin;/);
  assert.match(edgeMail, /Official Certificate Archive/);
  assert.match(edgeMail, /Certified Team Members/);
  assert.match(edgeMail, /#090514 0%, #1e1035 50%, #064e3b 100%/);
  const certGen = readText('src/utils/certificateGenerator.ts');
  assert.match(certGen, /export async function buildTeamCertificatesZipAttachment\(/);
  const certHub = readText('src/components/organizer/CertificateHub.tsx');
  assert.match(certHub, /buildTeamCertificatesZipAttachment/);
  assert.match(certHub, /Send All Eligible/);
  assert.match(certHub, /Allow Non-Eligible:/);
  assert.match(certHub, /Resend Sent \(/);
  assert.match(certHub, /runParallelBatch/);
  assert.match(certHub, /Mail Status/);
  assert.match(certHub, /Mail Sent \(/);
  assert.match(certHub, /Mail Pending \(/);
  assert.doesNotMatch(certHub, /SynoraApi\.sendTeamCertificatesEmail/);
});

test('src/services/api.ts forwards server sessionToken on protected Apps Script routes', () => {
  const src = readText('src/services/api.ts');
  assert.match(src, /sessionToken:\s*authToken/);
  assert.match(src, /sessionToken:\s*adminKey/);
  assert.match(src, /sessionToken:\s*payload\.adminKey/);
});

// ---------------------------------------------------------------------------
// 5. Pure Logic Security Unit Tests (JSONP, Email Exact Match, Escaping, URL, Storage, Offline Queue)
// ---------------------------------------------------------------------------
test('JSONP callback validator rejects injection payloads and accepts safe identifiers', () => {
  const isValidCallback = (cb) => /^[a-zA-Z_$][a-zA-Z0-9_$.]{0,60}$/.test(String(cb || '').trim());
  assert.equal(isValidCallback('handleResponse'), true);
  assert.equal(isValidCallback('jsonp_cb_123'), true);
  assert.equal(isValidCallback('app.callbacks.cb1'), true);
  assert.equal(isValidCallback('alert(1)//'), false);
  assert.equal(isValidCallback('cb;evil()'), false);
  assert.equal(isValidCallback('<script>'), false);
  assert.equal(isValidCallback(''), false);
});

test('Exact email allowlist rejects prefix spoofing attacks', () => {
  const allowlist = new Set(['admin@example.com']);
  const isAllowed = (email) => allowlist.has(String(email || '').trim().toLowerCase());
  assert.equal(isAllowed('admin@example.com'), true);
  assert.equal(isAllowed('  ADMIN@EXAMPLE.COM  '), true);
  assert.equal(isAllowed('admin@example.com.attacker.org'), false);
  assert.equal(isAllowed('admin@example.company'), false);
  assert.equal(isAllowed(''), false);
});

test('URL validation allows http/https and blocks dangerous schemes', () => {
  const isValidHttpUrl = (raw) => {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return true;
    try {
      const parsed = new URL(trimmed);
      return parsed.protocol === 'https:' || parsed.protocol === 'http:';
    } catch {
      return false;
    }
  };
  assert.equal(isValidHttpUrl('https://github.com/org/repo'), true);
  assert.equal(isValidHttpUrl('http://localhost:3000/demo'), true);
  assert.equal(isValidHttpUrl(''), true);
  assert.equal(isValidHttpUrl('javascript:alert(1)'), false);
  assert.equal(isValidHttpUrl('data:text/html,<script>alert(1)</script>'), false);
  assert.equal(isValidHttpUrl('vbscript:msgbox(1)'), false);
});

test('HTML escaper neutralizes script injection payloads', () => {
  const escapeHtml = (input) =>
    String(input || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  assert.equal(
    escapeHtml('<script>alert("xss")</script>'),
    '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'
  );
  assert.equal(escapeHtml("Team 'A' & B"), 'Team &#39;A&#39; &amp; B');
});

test('Offline check-in queue conflict check preserves newer server state', () => {
  const shouldDropStaleOp = (serverIso, queuedIso) => {
    const serverMs = new Date(serverIso).getTime();
    const queuedMs = new Date(queuedIso).getTime();
    return !Number.isNaN(serverMs) && !Number.isNaN(queuedMs) && serverMs > queuedMs;
  };
  assert.equal(shouldDropStaleOp('2026-12-20T10:05:00Z', '2026-12-20T10:00:00Z'), true);
  assert.equal(shouldDropStaleOp('2026-12-20T09:55:00Z', '2026-12-20T10:00:00Z'), false);
});

test('storageService.ts enforces upload validation and upsert: false', () => {
  const src = readText('src/services/storageService.ts');
  assert.match(src, /upsert:\s*false/);
  assert.match(src, /validateStorageUpload/);
  assert.match(src, /getSignedStorageUrl/);
  assert.match(src, /'receipts'/);
});

test('supabaseApi.ts does not persist plaintext team passwords in localStorage', () => {
  const src = readText('src/services/supabaseApi.ts');
  assert.doesNotMatch(src, /localStorage\.setItem\(TEAM_PASSWORDS_STORAGE_KEY/);
  assert.match(src, /localStorage\.removeItem\(LEGACY_TEAM_PASSWORDS_STORAGE_KEY\)/);
  assert.match(src, /operationId:/);
});

test('platformService.ts removes client-controlled bypassDeadline and editUnlocked options', () => {
  const src = readText('src/services/platformService.ts')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
  assert.doesNotMatch(src, /bypassDeadline/);
  assert.doesNotMatch(src, /options\?\.editUnlocked/);
  assert.match(src, /supabase\.rpc\('submit_team_project'/);
  assert.match(src, /isValidHttpUrl/);
});

test('Migration 012 enforces registration_open server-side and locks down live presence RPCs', () => {
  const sql = readText('supabase/migrations/012_registration_lock_and_presence.sql');
  assert.match(sql, /trg_enforce_registration_open/);
  assert.match(sql, /REGISTRATIONS_CLOSED/);
  assert.match(sql, /revoke all on table public\.active_sessions from public, anon, authenticated/i);
  assert.match(sql, /heartbeat_active_session/);
  assert.match(sql, /get_active_sessions/);
  assert.match(sql, /public\.auth_has_role\(array\['admin'\]\)/);

  const apiSrc = readText('src/services/api.ts');
  const regMethodSrc = apiSrc.slice(apiSrc.indexOf('public static async registerTeam('));
  const gateIdx = regMethodSrc.indexOf('fetchRegistrationGateStatus(true)');
  const sbInsertIdx = regMethodSrc.indexOf('registerTeamInSupabase(');
  const appsScriptPostIdx = regMethodSrc.indexOf('fetch(this.getScriptUrl()');
  assert.ok(
    gateIdx > 0 && sbInsertIdx > gateIdx && appsScriptPostIdx > sbInsertIdx,
    'registerTeam must enforce live gate -> Supabase-first commit -> Apps Script mirror'
  );
});

test('Migration 013 enforces duplicate-UTR lock, payment verify RBAC, and piggybacked live pings', () => {
  const sql = readText('supabase/migrations/013_payments_pings_and_speed.sql');
  assert.match(sql, /trg_prevent_duplicate_utr/);
  assert.match(sql, /DUPLICATE_UTR/);
  assert.match(sql, /set_team_payment_status/);
  assert.match(sql, /revoke all on table public\.user_pings from public, anon, authenticated/i);
  assert.match(sql, /send_user_ping/);
  assert.match(sql, /'pings', v_pings/);
  assert.match(sql, /idx_teams_norm_txn_id/);
  assert.match(sql, /idx_teams_registered_at_desc/);
});

test('Migration 014 enforces audience-targeted messaging for individual and unregistered users', () => {
  const sql = readText('supabase/migrations/014_audience_pings.sql');
  assert.match(sql, /target_audience/);
  assert.match(sql, /'unregistered'/);
  assert.match(sql, /'payment_step'/);
  assert.match(sql, /'email'/);
  assert.match(sql, /not v_is_registered and not v_is_staff/);
});

test('Migration 015 implements privacy-safe live stage inspector with dwell tracking and size cap', () => {
  const sql = readText('supabase/migrations/015_live_stage_inspector.sql');
  assert.match(sql, /active_section/);
  assert.match(sql, /stage_meta/);
  assert.match(sql, /stage_entered_at/);
  assert.match(sql, /octet_length\(p_stage_meta::text\) <= 1024/);
  assert.match(sql, /latest_teams/);
});

test('Migration 016 hardens grants, removes plaintext passwords, fixes InitPlan, and adds GIN/B-tree speed indexes', () => {
  const sql = readText('supabase/migrations/016_db_speed_and_security_hardening.sql');
  assert.match(sql, /set search_path = pg_catalog/i);
  assert.match(sql, /idx_teams_leader_email_norm/);
  assert.match(sql, /idx_teams_member_emails_gin/);
  assert.match(sql, /idx_user_ping_dismissals_user_id/);
  assert.match(sql, /\(select auth\.jwt\(\)\)/i);
  assert.match(sql, /new\.team_password := null/i);
  assert.match(sql, /revoke execute on function public\.check_utr_available\(text\) from public, anon/i);
  assert.match(sql, /revoke execute on function public\.verify_team_login\(text, text, text\) from public, anon, authenticated/i);
  assert.match(sql, /revoke execute on function public\.enforce_registration_open\(\) from public, anon, authenticated/i);
  assert.match(sql, /revoke truncate, trigger, references on all tables in schema public from anon, authenticated/i);
});

test('Code.gs enforces private Drive storage, rejects plaintext evaluator PINs, removes OTP Math.random, and sanitizes Sheet cells', () => {
  const gs = readText('google-apps-script/Code.gs');
  const gsCode = gs.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  assert.doesNotMatch(gsCode, /ANYONE_WITH_LINK/);
  assert.doesNotMatch(gsCode, /DriveApp\.getRootFolder\(\)/);
  assert.match(gs, /DriveApp\.Access\.PRIVATE,\s*DriveApp\.Permission\.NONE/);
  assert.match(gs, /function lockDownExistingReceiptsFolder/);
  assert.match(gs, /function detectAllowedFileMime/);
  assert.match(gsCode, /function pbkdf2HmacSha256Hex/);
  assert.match(gsCode, /if \(raw\.indexOf\("pbkdf2-sha256\$"\) !== 0\) return false;/);
  assert.doesNotMatch(gsCode, /rawLeaderEmail\.indexOf\("kandukurijagan99"\)/);
  assert.doesNotMatch(gs, /return constantTimeEquals\(raw, candidate\);/);
  assert.doesNotMatch(gs, /\(adminPasscode && constantTimeEquals\(pin, adminPasscode\)\)/);
  assert.match(gs, /function migrateLegacyEvaluatorPins/);
  assert.match(gs, /function bumpEvaluatorSessionVersion/);
  assert.match(gs, /function sanitizeSheetCell/);
  assert.match(gs, /adm_fail_global/);
  assert.match(gsCode, /removeViewer/);
  assert.match(gsCode, /walkFolder/);
  const otpFn = gsCode.slice(gsCode.indexOf('function generateSecureNumericOtp'), gsCode.indexOf('function issueServerSession'));
  assert.doesNotMatch(otpFn, /Math\.random\(/);
  const sendOtpFn = gsCode.slice(gsCode.indexOf('function handleSendAdminOtp'), gsCode.indexOf('function handleVerifyAdminOtp'));
  assert.match(sendOtpFn, /If this email is authorized/);
  assert.match(sendOtpFn, /otp_global_rl/);
});

test('CollegeMailer.gs enforces magic bytes for all MIME types, CRLF stripping, and body size caps', () => {
  const cm = readText('google-apps-script/CollegeMailer.gs');
  assert.match(cm, /MAX_RAW_BODY_BYTES/);
  assert.match(cm, /MAX_TOTAL_BYTES/);
  assert.match(cm, /hasExpectedMagicBytes/);
  assert.match(cm, /replace\(\/\[\\r\\n\]\+\/g/);
});

test('Edge Functions enforce null-safe RBAC, magic bytes, chunked-body size cap, CORS allowlist, and rate limit', () => {
  const emailFn = readText('supabase/functions/send-certificate-email/index.ts');
  assert.match(emailFn, /if \(accessErr \|\| !accessRow\)/);
  assert.match(emailFn, /hasExpectedMagicPrefix/);
  assert.match(emailFn, /const rawBody = await req\.text\(\)/);
  assert.match(emailFn, /buildCorsHeaders/);
  assert.doesNotMatch(emailFn, /Email dispatch failed \(\$\{provider\}\): \$\{errorMsg/);

  const uploadFn = readText('supabase/functions/upload-registration-doc/index.ts');
  assert.match(uploadFn, /const rawBody = await req\.text\(\)/);
  assert.match(uploadFn, /consume_rate_limit/);
  assert.match(uploadFn, /checkPersistentRateLimit/);
  assert.doesNotMatch(uploadFn, /uploadRateMap/);
  assert.match(uploadFn, /status:\s*503/);
  assert.match(uploadFn, /buildCorsHeaders/);
});

test('Client helpers enforce CSPRNG IDs, restricted Apps Script URLs, and upload magic-byte checks', () => {
  const api = readText('src/services/api.ts');
  assert.match(api, /script\\\.google\\\.com\\\/macros\\\/s\\\//);
  const genIdFn = api.slice(api.indexOf('export function generateSecureTeamId'), api.indexOf('export function maskEmail'));
  assert.doesNotMatch(genIdFn, /Math\.random\(/);

  const storage = readText('src/services/storageService.ts');
  assert.match(storage, /hasMatchingMagicBytes/);
  assert.doesNotMatch(storage, /Math\.random\(/);

  const sbApi = readText('src/services/supabaseApi.ts');
  const genPwdFn = sbApi.slice(sbApi.indexOf('export function generateTeamPassword'), sbApi.indexOf('export function mapRowToTeamTicket'));
  assert.doesNotMatch(genPwdFn, /Math\.random\(/);
});

test('Security headers, Netlify config, CSP meta tag, Dependabot, and staging migration 017 exist', () => {
  const headers = readText('public/_headers');
  assert.match(headers, /Content-Security-Policy:/);
  assert.match(headers, /Strict-Transport-Security:/);
  assert.match(headers, /X-Content-Type-Options: nosniff/);
  assert.match(headers, /X-Frame-Options: DENY/);
  assert.match(headers, /Referrer-Policy:/);
  assert.match(headers, /Permissions-Policy:/);

  assert.match(readText('netlify.toml'), /Content-Security-Policy/);
  assert.match(readText('index.html'), /http-equiv="Content-Security-Policy"/);
  assert.match(readText('.github/dependabot.yml'), /package-ecosystem: "npm"/);

  const m17 = readText('supabase/migrations/017_security_remediation_hardening.sql');
  assert.match(m17, /trg_immutable_audit_logs/);
  assert.match(m17, /trg_immutable_audit_logs_truncate/);
  assert.match(m17, /before truncate on public\.audit_logs/i);
  assert.match(m17, /security_rate_limits/);
  assert.match(m17, /consume_rate_limit/);
  assert.match(m17, /pg_catalog\.sha256/);
  assert.match(m17, /limit 500/i);
  assert.match(m17, /set search_path = pg_catalog, public, pg_temp/i);
  assert.match(m17, /check \(total_score >= 0 and total_score <= 100\) not valid/i);
  assert.match(m17, /validate constraint chk_multi_judge_total_score_bounds/i);
  assert.match(m17, /validate constraint chk_judge_scores_total_bounds/i);
  assert.match(m17, /volatile\s+security definer/i);
  assert.match(m17, /'members', '\[?\]?'::jsonb/);
  assert.match(m17, /'leader_email', ''/);
  assert.match(m17, /'leader_phone', ''/);
  assert.match(m17, /'member_count', v_member_count/);
  assert.match(m17, /does NOT modify storage\.buckets/i);
  assert.doesNotMatch(m17, /coalesce\(v_team\.members/);
  assert.doesNotMatch(m17, /total_score <= 400/);
  assert.doesNotMatch(m17, /length\(v_raw\) < 6/);
  assert.doesNotMatch(
    m17,
    /pg_catalog\.(coalesce|nullif|greatest|least|cast|extract|substring|position|trim|overlay)\s*\(/i
  );

  const verifySql = readText('supabase/tests/verify_security_and_rls.sql');
  assert.match(verifySql, /truncate table public\.audit_logs/i);
  assert.match(verifySql, /RATE_LIMITED/);
  assert.match(verifySql, /total_score = 101/);
  assert.match(verifySql, /values \('SYN26-STG1-0001', 0, 0, 0, 0, -1\)/);
  assert.match(verifySql, /search_path=pg_catalog, public, pg_temp/);
});

test('Migration 018, admin-comms Edge Function, CollegeMailer, and UI enforce Telegram removal and two-way admin communication', () => {
  assert.doesNotMatch(readText('DEPLOYMENT.md'), /TELEGRAM_BOT_TOKEN/i);

  const m18 = readText('supabase/migrations/018_admin_support_and_alerts.sql');
  assert.match(m18, /create table if not exists public\.support_tickets/i);
  assert.match(m18, /alter table public\.support_tickets enable row level security/i);
  assert.match(m18, /revoke all on public\.support_tickets from public, anon, authenticated/i);
  assert.match(m18, /revoke execute on function public\.get_my_support_tickets\(\) from public, anon/i);
  assert.match(m18, /revoke execute on function public\.list_support_tickets\(text, integer\) from public, anon/i);
  assert.match(m18, /revoke execute on function public\.get_support_ticket_badge\(\) from public, anon/i);
  assert.match(m18, /set search_path = pg_catalog, public, pg_temp/i);
  assert.doesNotMatch(
    m18,
    /pg_catalog\.(coalesce|nullif|greatest|least|cast|extract|substring|position|trim|overlay)\s*\(/i
  );

  const adminComms = readText('supabase/functions/admin-comms/index.ts');
  const adminCommsCode = adminComms.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  assert.match(adminComms, /consume_rate_limit/);
  assert.match(adminComms, /status:\s*503/);
  assert.match(adminComms, /escapeHtml\(/);
  assert.match(adminComms, /stripHeaderBreaks\(/);
  assert.match(adminComms, /resolveAdminRecipients/);
  assert.match(adminComms, /if \(accessErr \|\| !accessRow \|\| !STAFF_ROLES\.has/);
  assert.doesNotMatch(adminCommsCode, /COLLEGE_MAILER_URL|COLLEGE_MAILER_SECRET/);
  assert.match(adminComms, /Deno\.env\.get\('TELEGRAM_BOT_TOKEN'\)/);
  assert.match(adminComms, /Deno\.env\.get\('TELEGRAM_CHAT_ID'\)/);
  assert.doesNotMatch(adminCommsCode, /notified via Telegram|sent to Telegram|Telegram not configured|^\s*telegramSent\s*,/im);
  assert.doesNotMatch(adminCommsCode, /\d{8,12}:AA[A-Za-z0-9_-]{20,}/);
  assert.doesNotMatch(adminCommsCode, /from\('user_pings'\)\.insert\(\{[\s\S]{0,400}?\}\)\s*\.catch\(/);
  assert.doesNotMatch(adminCommsCode, /kandukurijagan99/i);

  const cm = readText('google-apps-script/CollegeMailer.gs');
  assert.doesNotThrow(() => new Function(cm));
  assert.match(cm, /allowNoAttachments/);
  assert.match(cm, /replyTo/);

  const appSrc = readText('src/App.tsx');
  assert.match(appSrc, /ContactAdminModal/);
  assert.match(appSrc, /OPEN_CONTACT_ADMIN_EVENT/);

  const orgSrc = readText('src/components/organizer/OrganizerPortal.tsx');
  assert.match(orgSrc, /SupportInboxPanel/);
  assert.match(orgSrc, /getSupportTicketBadge/);

  const passSrc = readText('src/components/pass/DigitalPassView.tsx');
  assert.match(passSrc, /Exact Pass \/ Team ID \(Required\)/);
  assert.match(passSrc, /openContactAdminModal/);
  assert.doesNotMatch(passSrc, /Organizer Attendance Portal & Scanner|Html5QrcodeScanner|onOpenOrganizer/);
});

test('Migration 019 and edit-mode upload enforce server-side fee recomputation, add-on UTR uniqueness, and private receipt proofs', () => {
  const m19 = readText('supabase/migrations/019_edit_addon_payment_proof.sql');
  assert.match(m19, /add column if not exists addon_fee_amount integer/i);
  assert.match(m19, /add column if not exists addon_txn_id text/i);
  assert.match(m19, /add column if not exists addon_payment_screenshot_url text/i);
  assert.match(m19, /add column if not exists payment_history jsonb/i);
  assert.match(m19, /set search_path = pg_catalog, public, pg_temp/i);
  assert.match(m19, /from public\.event_config ec/i);
  assert.match(m19, /DUPLICATE_UTR/);
  assert.match(m19, /\^addons\//);
  assert.match(m19, /v_next_payment_status := 'pending'/);
  assert.match(m19, /TEAM_REGISTRATION_ADDON_PAYMENT/);
  assert.match(m19, /revoke execute on function public\.update_my_registered_team/i);
  assert.doesNotMatch(
    m19,
    /pg_catalog\.(coalesce|nullif|greatest|least|cast|extract|substring|position|trim|overlay)\s*\(/i
  );

  const uploadFn = readText('supabase/functions/upload-registration-doc/index.ts');
  assert.match(uploadFn, /'addon_receipt'/);
  assert.match(uploadFn, /'id_card_update'/);
  assert.match(uploadFn, /teamRow\.registration_edit_unlocked !== true/);
  assert.match(uploadFn, /verifyBearerJwt\(jwt, adminClient/);

  const regSrc = readText('src/components/home/RegistrationSection.tsx');
  assert.match(regSrc, /uploadEditModeDocViaEdge/);
  assert.match(regSrc, /team_addon_payment/);
  assert.match(regSrc, /Additional Due: \+₹/);

  const orgSrc = readText('src/components/organizer/OrganizerPortal.tsx');
  assert.match(orgSrc, /addonPaymentScreenshotUrl/);
  assert.match(orgSrc, /Add-on Payment History/);
  assert.match(orgSrc, /lastScannedTeam/);
  assert.match(orgSrc, /Full Details &amp; Proofs/);
  assert.match(orgSrc, /Your team attendance is already marked!/);
  assert.match(orgSrc, /if \(!wasAlreadyCheckedIn \|\| isSignedV3\) \{[\s\S]{0,200}SynoraApi\.markAttendance/);
  assert.match(orgSrc, /fetchTeamStatusFromSupabase/);
  assert.match(readText('src/utils/audio.ts'), /public playWarning\(\)/);
  assert.match(readText('src/components/pass/DigitalPassView.tsx'), /Your team attendance is marked!/);
  assert.match(readText('src/components/team/TeamPortalView.tsx'), /Your team attendance is marked!/);

  const hubSrc = readText('src/components/organizer/RegistrationsHub.tsx');
  assert.match(hubSrc, /Add-on/);

  const adminCommsLive = readText('supabase/functions/admin-comms/index.ts');
  assert.match(adminCommsLive, /lookupLeaderContact/);
  assert.match(adminCommsLive, /Leader Mobile/);
  assert.match(adminCommsLive, /TELEGRAM_ONLY_EVENTS/);
  assert.match(adminCommsLive, /tel_act_uid/);
  assert.match(adminCommsLive, /user_logged_in/);
  assert.match(adminCommsLive, /reg_step_completed/);
  assert.match(adminCommsLive, /user_left/);
  assert.match(adminCommsLive, /duplicate_scan/);
  assert.match(readText('src/App.tsx'), /sendAdminExitBeacon/);
  assert.match(readText('src/services/platformService.ts'), /notifyAdminEventOnce/);

  const gs = readText('google-apps-script/Code.gs');
  assert.match(gs, /function escapePassHtml_\(/);
  assert.match(gs, /Complete Team Roster/);
  assert.match(gs, /Member 1 · Team Leader/);
  assert.match(gs, /PASS NOT FOUND/);
  assert.match(gs, /status: computedStatus/);
  assert.match(gs, /Your team attendance is marked!/);
});

test('Mobile viewport, safe-area, overflow-x clip, iOS zoom guard, and responsive views are configured', () => {
  const html = readText('index.html');
  assert.match(html, /viewport-fit=cover/);
  assert.match(html, /overflow-x-clip/);

  const css = readText('src/index.css');
  assert.match(css, /overflow-x:\s*clip/);
  assert.match(css, /background-attachment:\s*scroll/);
  assert.match(css, /font-size:\s*16px\s*!important/);
  assert.match(css, /touch-action:\s*manipulation/);
  assert.match(css, /\.mobile-scroll-x/);

  const stageSrc = readText('src/components/stage/StageLeaderboardView.tsx');
  assert.match(stageSrc, /overflow-x-auto mobile-scroll-x/);

  const pingSrc = readText('src/components/common/LivePingOverlay.tsx');
  assert.match(pingSrc, /env\(safe-area-inset-bottom\)/);

  const orgSrc = readText('src/components/organizer/OrganizerPortal.tsx');
  assert.match(orgSrc, /flex-nowrap mobile-scroll-x sm:flex-wrap/);
  assert.match(orgSrc, /max-h-\[92dvh\]/);
});

test('Digital Pass and Contact Admin clearly separate Support Ref SUP- from Pass ID SYN26- and support Google self-lookup', () => {
  const passSrc = readText('src/components/pass/DigitalPassView.tsx');
  assert.match(passSrc, /\^SUP-\/i/);
  assert.match(passSrc, /fetchMyRegisteredTeamFromSupabase/);
  assert.match(passSrc, /signInForPassLookupWithGoogleOAuth/);
  assert.match(passSrc, /Find My Pass ID with Google/);

  const modalSrc = readText('src/components/common/ContactAdminModal.tsx');
  assert.match(modalSrc, /Support Ref #\{t\.ticketCode\}/);
  assert.match(modalSrc, /not.*Entry Pass ID/);
  assert.match(modalSrc, /fetchMyRegisteredTeamFromSupabase/);

  const appSrc = readText('src/App.tsx');
  assert.match(appSrc, /if \(oauthReturn === 'pass'\)/);
});

test('Organizer Desk supports authenticated resend of exact registration confirmation email via Code.gs only', () => {
  const adminComms = readText('supabase/functions/admin-comms/index.ts');
  const adminCommsCode = adminComms.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  assert.match(adminComms, /action === 'resend_registration_email'/);
  assert.match(adminComms, /resend_mail_actor/);
  assert.match(adminComms, /resend_mail_team/);
  assert.match(adminComms, /APPS_SCRIPT_URL/);
  assert.match(adminComms, /APPS_SCRIPT_ADMIN_KEY/);
  assert.match(adminComms, /action:\s*'resendconfirmation'/);
  assert.doesNotMatch(adminCommsCode, /COLLEGE_MAILER_URL|COLLEGE_MAILER_SECRET/);

  const gs = readText('google-apps-script/Code.gs');
  assert.match(gs, /action === "resendconfirmation"/);
  assert.match(gs, /function handleResendConfirmation\(/);
  assert.match(gs, /sendRegistrationConfirmationEmail\(details\)/);

  const hub = readText('src/components/organizer/RegistrationsHub.tsx');
  assert.match(hub, /Resend Mail/);
  assert.match(hub, /onResendEmail/);

  const org = readText('src/components/organizer/OrganizerPortal.tsx');
  assert.match(org, /handleResendRegistrationEmail/);
});

test('Database communication uses preconnect, PK lookups, parallel checks, blob-free selects, and Migration 020 indexes', () => {
  const html = readText('index.html');
  assert.match(html, /rel="preconnect"\s+href="https:\/\/kkxhnsqtigeqgcbljniu\.supabase\.co"/);

  const apiSrc = readText('src/services/supabaseApi.ts');
  assert.match(apiSrc, /\.eq\('team_id',\s*normalizedId\)/);
  assert.match(apiSrc, /\.eq\('team_id',\s*cleanPassId\)/);
  assert.match(apiSrc, /checkTeamEvaluated[\s\S]{0,220}Promise\.all/);
  assert.doesNotMatch(apiSrc, /\.from\('teams'\)[\s\S]{0,120}\.select\('\*'\)/);

  const m20 = readText('supabase/migrations/020_speed_indexes_and_latency.sql');
  assert.match(m20, /idx_teams_checked_in_reg_desc/);
  assert.match(m20, /idx_teams_college_type_reg_desc/);
  assert.match(m20, /idx_teams_pay_pending_ext_reg_desc/);
  assert.match(m20, /idx_support_tickets_open_urgency/);
  assert.match(m20, /idx_multi_judge_team_email_lower/);
  assert.match(m20, /notify pgrst, 'reload schema'/);
  assert.doesNotMatch(
    m20,
    /pg_catalog\.(coalesce|nullif|greatest|least|cast|extract|substring|position|trim|overlay)\s*\(/i
  );
});

test('Migration 021, Edge Function, Team Portal, Certificate Hub, and Analytics enforce Event & Website feedback gate for certificates', () => {
  const m21 = readText('supabase/migrations/021_feedback_certificate_gate.sql');
  assert.match(m21, /feedback_required_for_certificates/);
  assert.match(m21, /create table if not exists public\.event_feedback/i);
  assert.match(m21, /team_id text not null unique references public\.teams/i);
  assert.match(m21, /revoke all on public\.event_feedback from public, anon, authenticated/i);
  assert.match(m21, /NOT_CHECKED_IN/);
  assert.match(m21, /submit_team_feedback/);
  assert.match(m21, /get_my_feedback_status/);
  assert.match(m21, /get_feedback_submitted_team_ids/);
  assert.match(m21, /list_event_feedback_analytics/);
  assert.match(m21, /insert into public\.audit_logs \(actor_email, actor_role, action, target_type, target_id, details\)/i);
  assert.doesNotMatch(m21, /audit_logs \(action, actor,/i);
  assert.match(m21, /set search_path = pg_catalog, public, pg_temp/i);
  assert.doesNotMatch(
    m21,
    /pg_catalog\.(coalesce|nullif|greatest|least|cast|extract|substring|position|trim|overlay)\s*\(/i
  );

  const certEdge = readText('supabase/functions/send-certificate-email/index.ts');
  assert.match(certEdge, /feedback_required_for_certificates/);
  assert.match(certEdge, /FEEDBACK_REQUIRED/);
  assert.match(certEdge, /from\('event_feedback'\)/);

  const teamSrc = readText('src/components/team/TeamPortalView.tsx');
  assert.match(teamSrc, /TeamFeedbackCard/);
  assert.match(teamSrc, /fetchMyFeedbackStatus/);
  assert.match(teamSrc, /4\. Feedback/);
  assert.match(teamSrc, /loading=\{feedbackLoading\}/);

  const cardSrc = readText('src/components/team/TeamFeedbackCard.tsx');
  assert.match(cardSrc, /buildFormFromFeedback/);
  assert.match(cardSrc, /useEffect\(\(\) => \{\s*if \(existingFeedback\)/s);
  assert.match(cardSrc, /if \(existingFeedback\) \{\s*return null;/s);
  assert.match(teamSrc, /\{!feedbackSubmitted && \(\s*<TeamFeedbackCard/s);

  const m24 = readText('supabase/migrations/024_one_time_feedback_lock.sql');
  assert.match(m24, /ALREADY_SUBMITTED/);
  assert.match(m24, /on conflict \(team_id\) do nothing/i);
  assert.match(m24, /insert into public\.audit_logs \(actor_email, actor_role, action, target_type, target_id, details\)/i);
  assert.doesNotMatch(
    m24,
    /pg_catalog\.(coalesce|nullif|greatest|least|cast|extract|substring|position|trim|overlay)\s*\(/i
  );

  const platSrc = readText('src/services/platformService.ts');
  assert.match(platSrc, /leaderboardCache = createTtlCache/);
  assert.match(platSrc, /feedbackIdsCache = createTtlCache/);
  assert.match(platSrc, /feedbackAnalyticsCache = createTtlCache/);
  assert.match(platSrc, /feedbackIdsCache\.clear\(\)/);
  assert.match(teamSrc, /fetchMyLeaderTeamFromSupabase\(\),\s*fetchMyFeedbackStatus\(\)/s);

  const hubSrc = readText('src/components/organizer/CertificateHub.tsx');
  assert.match(hubSrc, /fetchFeedbackSubmittedTeamIds/);
  assert.match(hubSrc, /feedback_pending/);

  const orgSrc = readText('src/components/organizer/OrganizerPortal.tsx');
  assert.match(orgSrc, /FeedbackAnalyticsPanel/);
  assert.match(orgSrc, /activeTab === 'feedback'/);

  const cfgSrc = readText('src/components/organizer/EventConfigManager.tsx');
  assert.match(cfgSrc, /feedbackRequiredForCertificates/);
});

test('Migration 022 & frontend enforce fail-closed multi-layer registration gate', () => {
  const m22 = readText('supabase/migrations/022_advanced_registration_gate.sql');
  assert.match(m22, /get_registration_gate_status/);
  assert.match(m22, /is_registration_currently_open/);
  assert.match(m22, /for no key update/i);
  assert.match(m22, /EMERGENCY_LOCK/);
  assert.match(m22, /DEADLINE_PASSED/);
  assert.match(m22, /TEAM_CAP_REACHED/);
  assert.match(m22, /SEAT_CAP_REACHED/);
  assert.match(m22, /DUPLICATE_LEADER/);
  assert.match(m22, /RATE_LIMITED/);
  assert.match(m22, /INVALID_FEE/);
  assert.match(m22, /new\.payment_status := 'pending'/i);
  assert.match(m22, /new\.registration_edit_unlocked := false/i);
  assert.match(m22, /new\.addon_fee_amount := 0/i);
  assert.match(m22, /revoke insert on public\.teams from anon/i);
  assert.match(m22, /audit_logs \(actor_email, actor_role, action, target_type, target_id, details\)/i);
  assert.match(m22, /set search_path = pg_catalog, public, pg_temp/i);
  assert.doesNotMatch(m22, /or auth\.uid\(\) is null/i);
  assert.doesNotMatch(
    m22,
    /pg_catalog\.(coalesce|nullif|greatest|least|cast|extract|substring|position|trim|overlay)\s*\(/i
  );

  // RegistrationSection must never flash form open before server RPC returns
  const regSrc = readText('src/components/home/RegistrationSection.tsx');
  assert.match(regSrc, /const \[registrationOpen, setRegistrationOpen\] = useState\(false\)/);
  assert.match(regSrc, /fetchRegistrationGateStatus/);
  assert.doesNotMatch(regSrc, /setRegistrationOpen\(cfg\.registrationOpen !== false\)/);

  // platformService must fail closed (NETWORK_ERROR) rather than trusting localStorage
  const platSrc = readText('src/services/platformService.ts');
  assert.match(platSrc, /fetchRegistrationGateStatus/);
  assert.match(platSrc, /'NETWORK_ERROR'/);
  assert.match(platSrc, /registration_lock_mode/);

  // Code.gs synced to appsScriptSource.ts and free of Math.random() in ID generators
  const gs = readText('google-apps-script/Code.gs');
  assert.match(gs, /checkRegistrationGateFromSupabase_/);
  assert.match(gs, /REGISTRATIONS_FORCE_CLOSED/);
  assert.match(gs, /LockService\.getScriptLock\(\)/);
  const entryFn = gs.slice(gs.indexOf('function generateEntryRefCode()'), gs.indexOf('function repairSheetColumnsAndTimestamps'));
  assert.doesNotMatch(entryFn, /Math\.random/);
  const teamIdFn = gs.slice(gs.indexOf('function generateUniqueTeamId('), gs.indexOf('var candidate = generateCandidate()'));
  assert.doesNotMatch(teamIdFn, /Math\.random/);
});

test('Code.gs handleRegistration VM tests: blocks direct POSTs when closed, force-locked, unconfigured, or unreachable', () => {
  const gs = readText('google-apps-script/Code.gs');

  function runHandleRegistrationScenario({ props = {}, httpHandler, params = {} }) {
    const appendedRows = [];
    let fetchCalls = 0;
    const cacheStore = new Map();
    const fakeSheet = {
      getName: () => 'Sheet1',
      getLastRow: () => appendedRows.length + 1,
      getLastColumn: () => 26,
      getDataRange: () => ({
        getValues: () => [
          [
            'Team ID', 'Timestamp', 'Team Name', 'College', 'Team Leader Name',
            'Team Leader Mail', 'Team Leader Mobile', 'Member 1 Name', 'Member 1 Mail',
            'Member 1 Mobile', 'Member 2 Name', 'Member 2 Mail', 'Member 2 Mobile',
            'Member 3 Name', 'Member 3 Mail', 'Member 3 Mobile', 'Registration Type',
            'Total Fee Paid (INR)', 'Transaction ID', 'Attachment Link',
            'ScheduledEmailTime', 'ConfirmationEmailStatus', 'Status', 'CheckInTime',
            'EmailSentTime', 'Entry Ref',
          ],
          ...appendedRows,
        ],
      }),
      getRange: () => ({
        getValues: () => [[
          'Team ID', 'Timestamp', 'Team Name', 'College', 'Team Leader Name',
          'Team Leader Mail', 'Team Leader Mobile', 'Member 1 Name', 'Member 1 Mail',
          'Member 1 Mobile', 'Member 2 Name', 'Member 2 Mail', 'Member 2 Mobile',
          'Member 3 Name', 'Member 3 Mail', 'Member 3 Mobile', 'Registration Type',
          'Total Fee Paid (INR)', 'Transaction ID', 'Attachment Link',
          'ScheduledEmailTime', 'ConfirmationEmailStatus', 'Status', 'CheckInTime',
          'EmailSentTime', 'Entry Ref',
        ]],
        setValue: () => ({ setFontWeight: () => {} }),
        setFontWeight: () => ({ setBackground: () => ({ setFontColor: () => {} }) }),
      }),
      setFrozenRows: () => {},
      appendRow: (row) => appendedRows.push(row),
    };
    const fakeSs = {
      getSheets: () => [fakeSheet],
      getSheetByName: () => fakeSheet,
      getSpreadsheetTimeZone: () => 'Asia/Kolkata',
    };
    const sandbox = {
      console,
      Logger: { log: () => {} },
      Date,
      Math,
      JSON,
      Object,
      Array,
      String,
      Number,
      Boolean,
      RegExp,
      Error,
      parseInt,
      isNaN,
      PropertiesService: {
        getScriptProperties: () => ({
          getProperty: (k) => (Object.prototype.hasOwnProperty.call(props, k) ? props[k] : null),
          setProperty: () => {},
        }),
      },
      CacheService: {
        getScriptCache: () => ({
          get: (k) => (cacheStore.has(k) ? cacheStore.get(k) : null),
          put: (k, v) => cacheStore.set(k, v),
        }),
      },
      LockService: {
        getScriptLock: () => ({
          tryLock: () => true,
          releaseLock: () => {},
        }),
      },
      UrlFetchApp: {
        fetch: (url, opts) => {
          fetchCalls += 1;
          return httpHandler(url, opts);
        },
      },
      Utilities: {
        DigestAlgorithm: { SHA_256: 'SHA_256' },
        Charset: { UTF_8: 'UTF_8' },
        getUuid: () => crypto.randomUUID(),
        formatDate: () => '23/12/2026, 09:00:00 AM',
        computeDigest: (_alg, str) => Array.from(crypto.createHash('sha256').update(String(str)).digest()),
        computeHmacSha256Signature: (d, k) => Array.from(crypto.createHmac('sha256', String(k)).update(String(d)).digest()),
      },
      ContentService: {
        MimeType: { JSON: 'application/json', JAVASCRIPT: 'application/javascript' },
        createTextOutput: (txt) => ({
          _txt: txt,
          setMimeType: function () { return this; },
          getContent: function () { return this._txt; },
        }),
      },
      DriveApp: { Access: { PRIVATE: 'PRIVATE' }, Permission: { NONE: 'NONE' } },
      MailApp: { sendEmail: () => {} },
      SpreadsheetApp: { getActiveSpreadsheet: () => fakeSs },
    };
    vm.createContext(sandbox);
    vm.runInContext(gs, sandbox);
    const out = sandbox.handleRegistration(
      fakeSs,
      {
        teamName: 'SyntheticBypassTeam',
        leaderName: 'Test Leader',
        leaderEmail: 'bypass@example.com',
        leaderPhone: '9876543210',
        collegeType: 'external',
        txnId: 'UTR123456789',
        totalFee: '400',
        ...params,
      },
      { parameter: {} },
      null
    );
    return { body: JSON.parse(out.getContent()), appendedRows, fetchCalls };
  }

  // A. Closed in Supabase -> blocked, 0 rows written
  const closedRes = runHandleRegistrationScenario({
    props: { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_ANON_KEY: 'anon-test' },
    httpHandler: () => ({
      getResponseCode: () => 200,
      getContentText: () => JSON.stringify({ open: false, reason: 'MANUALLY_CLOSED', message: 'Closed!' }),
    }),
  });
  assert.equal(closedRes.body.status, 'closed');
  assert.equal(closedRes.body.code, 'MANUALLY_CLOSED');
  assert.equal(closedRes.appendedRows.length, 0);

  // B. Emergency kill-switch -> blocked at 0ms without calling Supabase
  const killRes = runHandleRegistrationScenario({
    props: { REGISTRATIONS_FORCE_CLOSED: 'true', SUPABASE_URL: 'https://example.supabase.co', SUPABASE_ANON_KEY: 'anon-test' },
    httpHandler: () => { throw new Error('Should not be called'); },
  });
  assert.equal(killRes.body.status, 'closed');
  assert.equal(killRes.body.code, 'EMERGENCY_LOCK');
  assert.equal(killRes.fetchCalls, 0);
  assert.equal(killRes.appendedRows.length, 0);

  // C. Supabase error/outage -> FAIL CLOSED
  const errRes = runHandleRegistrationScenario({
    props: { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_ANON_KEY: 'anon-test' },
    httpHandler: () => ({ getResponseCode: () => 500, getContentText: () => 'boom' }),
  });
  assert.equal(errRes.body.status, 'closed');
  assert.equal(errRes.body.code, 'GATE_UNAVAILABLE');
  assert.equal(errRes.appendedRows.length, 0);

  // D. Unconfigured Script Properties -> FAIL CLOSED
  const uncfgRes = runHandleRegistrationScenario({
    props: {},
    httpHandler: () => { throw new Error('Should not be called'); },
  });
  assert.equal(uncfgRes.body.status, 'closed');
  assert.equal(uncfgRes.body.code, 'GATE_UNCONFIGURED');
  assert.equal(uncfgRes.appendedRows.length, 0);

  // E. Require JWT mode blocks unauthenticated curl even while OPEN
  const noJwtRes = runHandleRegistrationScenario({
    props: {
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_ANON_KEY: 'anon-test',
      REQUIRE_SUPABASE_JWT_ON_REGISTER: 'true',
    },
    httpHandler: () => ({
      getResponseCode: () => 200,
      getContentText: () => JSON.stringify({ open: true, reason: 'OPEN' }),
    }),
  });
  assert.equal(noJwtRes.body.status, 'unauthorized');
  assert.equal(noJwtRes.body.code, 'INVALID_SESSION');
  assert.equal(noJwtRes.appendedRows.length, 0);

  // F. When OPEN without JWT, spoofed caller teamId is ignored and replaced with server CSPRNG ID
  const openRes = runHandleRegistrationScenario({
    props: { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_ANON_KEY: 'anon-test' },
    params: { teamId: 'SYN26-FAKE-9999' },
    httpHandler: () => ({
      getResponseCode: () => 200,
      getContentText: () => JSON.stringify({ open: true, reason: 'OPEN' }),
    }),
  });
  assert.equal(openRes.body.status, 'success');
  assert.notEqual(openRes.body.teamId, 'SYN26-FAKE-9999');
  assert.match(openRes.body.teamId, /^SYN26-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}$/);
  assert.equal(openRes.appendedRows.length, 1);
});

test('Migration 023, compact public assets, zero-blob teams insert, and campus-Wi-Fi rate limits minimize data usage', () => {
  const m23 = readText('supabase/migrations/023_ultra_low_data_and_campus_wifi.sql');
  assert.match(m23, /set payment_screenshot_base64 = null/i);
  assert.match(m23, /set college_id_card_base64 = null/i);
  assert.match(m23, /'pass_global:all',\s*3000,\s*60/);
  assert.match(m23, /'pass_ip:' \|\| v_ip,\s*600,\s*60/);
  assert.match(m23, /'pass_q:' \|\| v_upper,\s*15,\s*60/);
  assert.match(m23, /get_teams_compact_summary/);
  assert.match(m23, /set search_path = pg_catalog, public, pg_temp/i);
  assert.doesNotMatch(
    m23,
    /pg_catalog\.(coalesce|nullif|greatest|least|cast|extract|substring|position|trim|overlay)\s*\(/i
  );

  const edge = readText('supabase/functions/upload-registration-doc/index.ts');
  assert.match(edge, /const RATE_MAX_PER_IP = 120;/);
  assert.match(edge, /const RATE_MAX_PER_TEAM = 10;/);

  const sbApi = readText('src/services/supabaseApi.ts');
  assert.match(sbApi, /payment_screenshot_base64:\s*null/);
  assert.match(sbApi, /college_id_card_base64:\s*null/);
  assert.match(sbApi, /const TEAMS_CACHE_TTL_MS = 60_000;/);
  const listWithAddonBlock = sbApi.slice(
    sbApi.indexOf('const TEAM_LIST_COLUMNS_WITH_ADDON ='),
    sbApi.indexOf('const TEAM_DETAIL_COLUMNS_NO_BLOBS =')
  );
  assert.doesNotMatch(listWithAddonBlock, /payment_history/);

  const regSrc = readText('src/components/home/RegistrationSection.tsx');
  assert.match(regSrc, /const pollDelay = 60000 \+/);

  // Optimized static assets stay ultra-compact while keeping crisp dimensions
  assert.ok(fs.statSync(path.join(ROOT, 'public/certificate-template.png')).size < 800 * 1024);
  assert.ok(fs.statSync(path.join(ROOT, 'public/logo.jpg')).size < 60 * 1024);
  assert.ok(fs.statSync(path.join(ROOT, 'public/favicon.ico')).size < 25 * 1024);
  assert.ok(fs.statSync(path.join(ROOT, 'public/indusind_qr.png')).size < 20 * 1024);
});

test('Global 10-minute cross-tab inactivity auto-logout protects Supabase and Organizer sessions', () => {
  const appSrc = readText('src/App.tsx');
  assert.match(appSrc, /const ORGANIZER_IDLE_MS = 10 \* 60 \* 1000;/);
  assert.match(appSrc, /const PARTICIPANT_IDLE_MS = 60 \* 60 \* 1000;/);
  assert.match(appSrc, /synora_last_activity_at/);
  assert.match(appSrc, /synora-idle-logout/);
  assert.match(appSrc, /await signOutSupabaseAuth\('local'\)/);
  assert.match(appSrc, /visibilitychange/);

  const orgSrc = readText('src/components/organizer/OrganizerPortal.tsx');
  assert.match(orgSrc, /const IDLE_LIMIT = 10 \* 60 \* 1000;/);
  assert.match(orgSrc, /synora-idle-logout/);
  assert.match(orgSrc, /void signOutSupabaseAuth\(\)/);

  const teamSrc = readText('src/components/team/TeamPortalView.tsx');
  assert.match(teamSrc, /event === 'SIGNED_OUT'/);
  assert.match(teamSrc, /synora-idle-logout/);
});

test('Evaluation suite enforces safe URLs, formula-safe CSV, Z-score fairness, calibration, spread flags, and mobile scoring UX', () => {
  const deskSrc = readText('src/components/organizer/JudgeEvaluationDesk.tsx');
  assert.match(deskSrc, /safeExternalUrl/);
  assert.match(deskSrc, /synora_eval_draft_v1/);
  assert.match(deskSrc, /Save & Next Pending/);
  assert.match(deskSrc, /confirmOutlier/);
  assert.match(deskSrc, /type="range"/);
  assert.match(deskSrc, /mobile-scroll-x/);

  const boardSrc = readText('src/components/organizer/LeaderboardDashboard.tsx');
  assert.match(boardSrc, /function csvSafeCell/);
  assert.match(boardSrc, /Fairness Z-Score/);
  assert.match(boardSrc, /Judge Calibration/);
  assert.match(boardSrc, /HIGH_SPREAD_THRESHOLD = 20/);
  assert.match(boardSrc, /Best Innovation/);
  assert.match(boardSrc, /if \(a\.avgExec !== b\.avgExec\)/);

  const wrapSrc = readText('src/components/organizer/JudgingLeaderboard.tsx');
  assert.match(wrapSrc, /120_000/);
});

test('Dynamic Multi-Judge Panel Matrix auto-generates N judge sections, columns, blind mode, proxy entry, and CSV export', () => {
  const matrixSrc = readText('src/components/organizer/MultiJudgePanelMatrix.tsx');
  assert.match(matrixSrc, /function csvSafeCell/);
  assert.match(matrixSrc, /Blind Mode On/);
  assert.match(matrixSrc, /Judge \{slot\.index\} Section/);
  assert.match(matrixSrc, /Enter Marks \(Admin Proxy\)/);
  assert.match(matrixSrc, /Recorded by Admin/);
  assert.match(matrixSrc, /missingJudgeEmail/);
  assert.match(matrixSrc, /accessEntries\s*\.filter\(\(a\) => a\.role === 'judge'\)/);
  assert.match(matrixSrc, /Z-Score Fair/);

  const wrapSrc = readText('src/components/organizer/JudgingLeaderboard.tsx');
  assert.match(wrapSrc, /MultiJudgePanelMatrix/);
  assert.match(wrapSrc, /fetchAccessList/);
  assert.match(wrapSrc, /Panel Matrix/);
});

test('Customizable N-round evaluation system supports 1-10 dynamic rounds (2/3/4+), weights, shortlists, and zero-downtime fallbacks', async () => {
  const m25 = readText('supabase/migrations/025_three_round_evaluation.sql');
  assert.match(m25, /multi_judge_scores_team_judge_round_key/);
  assert.match(m25, /unique \(team_id, judge_email, round\)/i);
  assert.match(m25, /chk_multi_judge_round/);
  assert.match(m25, /\^round\[1-9\]\[0-9\]\*\$/);
  assert.match(m25, /evaluation_rounds_json/);
  assert.match(m25, /idx_multi_judge_round_team_email/);
  assert.match(m25, /roundAverages/);
  assert.match(m25, /set search_path = pg_catalog, public, pg_temp/i);
  assert.doesNotMatch(
    m25,
    /pg_catalog\.(coalesce|nullif|greatest|least|cast|extract|substring|position|trim|overlay)\s*\(/i
  );

  const helperSrc = readText('src/utils/evaluationRounds.ts');
  assert.match(helperSrc, /MAX_EVALUATION_ROUNDS = 10/);
  assert.match(helperSrc, /createNextRound/);
  assert.match(helperSrc, /rebalanceRoundWeights/);
  assert.match(helperSrc, /computeMultiRoundCumulative/);
  assert.match(helperSrc, /getRoundEligibleTeams/);
  assert.match(helperSrc, /normalizeEvaluationRound/);

  // Verify dynamic math invariants using real TypeScript transpilation (2-round & 4-round)
  const tsMod = await import('typescript');
  const transpiled = tsMod.default.transpileModule(
    helperSrc.replace(/^import[\s\S]*?;\s*/gm, '').replace(/\bexport\s+/g, ''),
    { compilerOptions: { module: tsMod.default.ModuleKind.None, target: tsMod.default.ScriptTarget.ES2020 } }
  ).outputText;
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(
    `${transpiled}\nthis.__out = { createNextRound, rebalanceRoundWeights, normalizeEvaluationRounds, computeMultiRoundCumulative, getRoundEligibleTeams };`,
    ctx
  );
  const {
    createNextRound,
    rebalanceRoundWeights,
    normalizeEvaluationRounds,
    computeMultiRoundCumulative,
    getRoundEligibleTeams,
  } = ctx.__out;

  // 2-round custom event -> auto-balance 50 / 50
  const twoRounds = rebalanceRoundWeights(normalizeEvaluationRounds([
    { id: 'round1', label: 'Screening', subtitle: 'Ideas', weight: 10 },
    { id: 'round2', label: 'Finale', subtitle: 'Pitch', weight: 90 },
  ]));
  assert.equal(twoRounds.length, 2);
  assert.equal(JSON.stringify(twoRounds.map((r) => r.weight)), JSON.stringify([50, 50]));
  const twoCum = computeMultiRoundCumulative(
    [
      { round: 'round1', totalScore: 80 },
      { round: 'round2', totalScore: 100 },
    ],
    twoRounds
  );
  assert.equal(twoCum.weightedNormalized, 90);
  assert.equal(twoCum.weightedStrict, 90);

  // 4-round custom event -> add round4 -> auto-balance 25/25/25/25
  const three = normalizeEvaluationRounds([]);
  assert.equal(three.length, 3);
  const four = rebalanceRoundWeights([...three, createNextRound(three)]);
  assert.equal(four.length, 4);
  assert.equal(four[3].id, 'round4');
  assert.equal(JSON.stringify(four.map((r) => r.weight)), JSON.stringify([25, 25, 25, 25]));
  const fourCum = computeMultiRoundCumulative(
    [
      { round: 'round1', totalScore: 60 },
      { round: 'round2', totalScore: 80 },
      { round: 'round3', totalScore: 90 },
      { round: 'round4', totalScore: 90 },
    ],
    four
  );
  assert.equal(fourCum.weightedNormalized, 80);
  assert.equal(fourCum.scoredRoundCount, 4);

  // Shortlist filtering works on dynamic Round 4
  const fourWithShortlist = four.map((r) =>
    r.id === 'round4' ? { ...r, shortlistedTeamIds: ['SYN26-AAA1-BBB2'] } : r
  );
  const sampleTeams = [
    { teamId: 'SYN26-AAA1-BBB2', checkedIn: true, problemStatementLocked: true },
    { teamId: 'SYN26-CCC3-DDD4', checkedIn: true, problemStatementLocked: true },
  ];
  assert.equal(getRoundEligibleTeams(sampleTeams, 'round1', fourWithShortlist).length, 2);
  assert.equal(
    JSON.stringify(getRoundEligibleTeams(sampleTeams, 'round4', fourWithShortlist).map((t) => t.teamId)),
    JSON.stringify(['SYN26-AAA1-BBB2'])
  );

  const sbApi = readText('src/services/supabaseApi.ts');
  assert.match(sbApi, /onConflict: 'team_id,judge_email,round'/);
  assert.match(sbApi, /Migration 025/);

  const platSrc = readText('src/services/platformService.ts');
  assert.match(platSrc, /evaluation_rounds_json/);
  assert.match(platSrc, /roundAverages/);

  const deskSrc = readText('src/components/organizer/JudgeEvaluationDesk.tsx');
  assert.match(deskSrc, /synora_eval_draft_v1:\$\{cleanJudgeEmail\}:\$\{roundId\}:\$\{teamId\}/);
  assert.match(deskSrc, /round: roundId/);

  const matrixSrc = readText('src/components/organizer/MultiJudgePanelMatrix.tsx');
  assert.match(matrixSrc, /onToggleNextShortlist/);
  assert.match(matrixSrc, /\{roundLabel\} · Judge \{slot\.index\} Section/);

  const wrapSrc = readText('src/components/organizer/JudgingLeaderboard.tsx');
  assert.match(wrapSrc, /Customize Rounds/);
  assert.match(wrapSrc, /Add Round/);
  assert.match(wrapSrc, /Auto-Balance 100%/);
  assert.match(wrapSrc, /Final \{rounds\.length\}-Round Total/);
  assert.match(wrapSrc, /handlePromoteTopN/);

  const boardSrc = readText('src/components/organizer/LeaderboardDashboard.tsx');
  assert.match(boardSrc, /Final \$\{activeRounds\.length\}-Round Weighted Leaderboard/);
  assert.match(boardSrc, /Weighted Strict \(All \$\{activeRounds\.length\} Rounds\)/);
  assert.match(boardSrc, /FINALIST/);

  const stageSrc = readText('src/components/stage/StageLeaderboardView.tsx');
  assert.match(stageSrc, /getRoundShortLabel/);
  assert.match(stageSrc, /getRoundDisplayName/);

  const cfgSrc = readText('src/components/organizer/EventConfigManager.tsx');
  assert.match(cfgSrc, /normalizeEvaluationRounds\(config\.evaluationRounds\)/);
});

test('FeedbackAnalyticsPanel and SubmissionsHub expose Submitted vs Pending visibility, All-Stages Tracker, contact links, and safe CSV', () => {
  const fbSrc = readText('src/components/organizer/FeedbackAnalyticsPanel.tsx');
  assert.match(fbSrc, /Pending Feedback \(/);
  assert.match(fbSrc, /All Checked-In \(/);
  assert.match(fbSrc, /Copy Pending Emails/);
  assert.match(fbSrc, /Copy Reminder Msg/);
  assert.match(fbSrc, /tel:\$\{t\.leaderPhone\.replace\(\/\[\^\\?\+\\d\]\/g|tel:\$\{t\.leaderPhone\.replace/);
  assert.match(fbSrc, /Export Pending CSV/);
  assert.match(fbSrc, /function csvSafeCell/);

  const subSrc = readText('src/components/organizer/SubmissionsHub.tsx');
  assert.match(subSrc, /All-Stages Tracker/);
  assert.match(subSrc, /Copy Filtered Emails/);
  assert.match(subSrc, /Need PS Lock/);
  assert.match(subSrc, /Need Marks/);
  assert.match(subSrc, /Need Feedback/);
  assert.match(subSrc, /fetchFeedbackSubmittedTeamIds/);
  assert.match(subSrc, /function csvSafeCell/);

  const orgSrc = readText('src/components/organizer/OrganizerPortal.tsx');
  assert.match(orgSrc, /<FeedbackAnalyticsPanel\s+teams=\{teams\}/);
});

test('Dedicated ProblemStatementTrackerPanel tracks locked vs pending teams, PS distribution, contact copy, unlock, and safe CSV', () => {
  const psSrc = readText('src/components/organizer/ProblemStatementTrackerPanel.tsx');
  assert.match(psSrc, /Problem Statement Lock Tracker/);
  assert.match(psSrc, /Pending Lock \(/);
  assert.match(psSrc, /Copy Pending Emails/);
  assert.match(psSrc, /Copy Phones/);
  assert.match(psSrc, /Copy Reminder Msg/);
  assert.match(psSrc, /Teams per Problem Statement/);
  assert.match(psSrc, /unlockProblemStatement/);
  assert.match(psSrc, /tel:\$\{t\.leaderPhone\.replace\(\/\[\^\\?\+\\d\]\/g|tel:\$\{t\.leaderPhone\.replace/);
  assert.match(psSrc, /function csvSafeCell/);

  const orgSrc = readText('src/components/organizer/OrganizerPortal.tsx');
  assert.match(orgSrc, /activeTab === 'ps_tracker'/);
  assert.match(orgSrc, /ProblemStatements|Problem Statement Lock Tracker/);
  assert.match(orgSrc, /Event & Website Feedback Tracker/);
});

test('Audit hardening: safeExternalUrl, CSV formula neutralization, tel sanitization, stale-closure refs, and Migration 026 FK index', () => {
  const subSrc = readText('src/components/organizer/SubmissionsHub.tsx');
  assert.match(subSrc, /function safeExternalUrl/);
  assert.match(subSrc, /const repoHref = safeExternalUrl\(team\.submissionRepoUrl\)/);
  assert.match(subSrc, /const demoHref = safeExternalUrl\(team\.submissionDemoUrl\)/);
  assert.match(subSrc, /const deckHref = safeExternalUrl\(team\.submissionDeckUrl\)/);
  assert.match(subSrc, /\.replace\(\/\[\^\\?\+\\d\]\/g|replace\(\/\[\^\\+\\d\]\/g/);

  const orgSrc = readText('src/components/organizer/OrganizerPortal.tsx');
  assert.match(orgSrc, /selectedTeam\.submissionRepoUrl && \/\^https\?:\\\/\\\/\/i\.test/);
  assert.match(orgSrc, /URL\.revokeObjectURL\(url\)/);

  const apiSrc = readText('src/services/api.ts');
  assert.match(apiSrc, /const csvCell = \(val: unknown\): string =>/);
  assert.match(apiSrc, /\^\[=\+\\-@\\t\\r\]/);

  const analyticsSrc = readText('src/components/organizer/OrganizerAnalyticsHub.tsx');
  assert.match(analyticsSrc, /\^\[=\+\\-@\\t\\r\]/);

  const judgeWrap = readText('src/components/organizer/JudgingLeaderboard.tsx');
  assert.match(judgeWrap, /showRoundSettingsRef/);
  assert.match(judgeWrap, /initializedRoundRef/);

  const psSrc = readText('src/components/organizer/ProblemStatementTrackerPanel.tsx');
  assert.match(psSrc, /didAutoSwitchRef/);

  const m26 = readText('supabase/migrations/026_event_feedback_fk_index.sql');
  assert.match(m26, /idx_event_feedback_submitted_by_user_id/);

  // Pass-2 audit: private storage pitch decks open via signed URL + calendar revokeObjectURL + noopener
  assert.match(subSrc, /isPrivateStoragePath/);
  assert.match(subSrc, /getSignedStorageUrl\('submissions'/);
  const deskSrc = readText('src/components/organizer/JudgeEvaluationDesk.tsx');
  assert.match(deskSrc, /isPrivateStoragePath/);
  assert.match(deskSrc, /getSignedStorageUrl\('submissions'/);
  assert.match(readText('src/utils/calendarHelper.ts'), /revokeObjectURL\(blobUrl\)/);
  assert.match(readText('src/components/organizer/LeaderboardDashboard.tsx'), /'noopener,noreferrer'/);
  assert.match(readText('src/components/organizer/EventConfigManager.tsx'), /rel="noopener noreferrer"/);
  assert.match(readText('src/components/pass/DigitalPassView.tsx'), /rel="noopener noreferrer"/);

  // Pass-3 audit: CertificateHub memo deps stay fresh when feedbackIds resolves + TeamPortal download guard
  const certSrc = readText('src/components/organizer/CertificateHub.tsx');
  assert.match(certSrc, /\[teams, scoresMap, topRankMap, feedbackIds, feedbackRequired\]/);
  assert.match(certSrc, /\[teams, releasedAllFlag, scoresMap, topRankMap, feedbackIds, feedbackRequired\]/);
  assert.match(certSrc, /\[teams, scoresMap, topRankMap, emailedMap, feedbackIds, feedbackRequired\]/);
  assert.match(readText('src/components/team/TeamPortalView.tsx'), /if \(!ticket \|\| !certsReleased\) return;/);

  // Pass-4 audit: CSP allows Supabase private PDF iframe previews + blocks object plugins + SW never caches sw.js
  for (const cfgFile of ['index.html', 'netlify.toml', 'public/_headers']) {
    const content = readText(cfgFile);
    assert.match(content, /frame-src 'self' https:\/\/\*\.supabase\.co https:\/\/\*\.firebaseapp\.com https:\/\/accounts\.google\.com blob:/);
    assert.match(content, /object-src 'none'/);
  }
  const swSrc = readText('public/sw.js');
  assert.match(swSrc, /url\.pathname\.endsWith\('\/sw\.js'\)/);
  assert.match(swSrc, /crispr26-pwa-v(?:[6-9]|\d{2,})/);
  assert.match(readText('public/_headers'), /\/sw\.js[\s\S]{0,60}no-store/);
  assert.match(readText('netlify.toml'), /for = "\/sw\.js"[\s\S]{0,80}no-store/);
});

test('Migration 027 fixes Admin Proxy INSERT RLS, atomic multi-judge sync trigger, casing normalization, and criterion bounds', () => {
  const m27 = readText('supabase/migrations/027_fix_judge_scoring_rls_and_sync.sql');
  assert.match(m27, /public\.auth_has_role\(array\['admin'::text\]\)/);
  assert.match(m27, /trg_normalize_multi_judge_score/);
  assert.match(m27, /trg_sync_judge_scores_from_multi/);
  assert.match(m27, /chk_multi_judge_criteria_bounds/);
  assert.match(m27, /set search_path = pg_catalog, public, pg_temp/i);
  assert.doesNotMatch(
    m27,
    /pg_catalog\.(coalesce|nullif|greatest|least|cast|extract|substring|position|trim|overlay)\s*\(/i
  );

  const sbApi = readText('src/services/supabaseApi.ts');
  assert.doesNotMatch(sbApi, /await syncAggregatedScoreToLegacy\(entry\.teamId\)/);
  assert.match(sbApi, /error\.code === '42501'/);
  assert.match(sbApi, /\.eq\('round', round\)/);
  assert.match(sbApi, /const clamp25 =/);

  const orgSrc = readText('src/components/organizer/OrganizerPortal.tsx');
  assert.doesNotMatch(orgSrc, /session\?\.email \|\| organizerName \|\| PRIMARY_ADMIN_EMAIL/);
});

test('Organizer panels guard all toUpperCase lookups against undefined IDs/codes and ErrorBoundary reports component frame', () => {
  const files = [
    'src/components/organizer/CertificateHub.tsx',
    'src/components/organizer/FeedbackAnalyticsPanel.tsx',
    'src/components/organizer/ProblemStatementTrackerPanel.tsx',
    'src/components/organizer/SubmissionsHub.tsx',
    'src/components/organizer/LeaderboardDashboard.tsx',
    'src/components/organizer/MultiJudgePanelMatrix.tsx',
    'src/utils/evaluationRounds.ts',
  ];
  for (const f of files) {
    const src = readText(f);
    assert.doesNotMatch(src, /team\.teamId\.toUpperCase\(\)|t\.teamId\.toUpperCase\(\)|p\.code\.toUpperCase\(\)|s\.teamId\.toUpperCase\(\)|item\.teamId\.toUpperCase\(\)/);
  }
  const eb = readText('src/components/common/ErrorBoundary.tsx');
  assert.match(eb, /componentStack/);
  assert.match(eb, /this\.state\.where/);
});

test('Migration 028 & CertificateHub display live daily mail quota left, DB storage, file storage, and dispatch logs', () => {
  const m28 = readText('supabase/migrations/028_system_usage_stats_rpc.sql');
  assert.match(m28, /get_system_usage_stats/);
  assert.match(m28, /pg_database_size\(current_database\(\)\)/);
  assert.match(m28, /storage\.objects/);
  assert.match(m28, /email_dispatch_log/);
  assert.match(m28, /revoke execute on function public\.get_system_usage_stats\(\) from public, anon/i);
  assert.match(m28, /set search_path = pg_catalog, public, pg_temp/i);

  const platSrc = readText('src/services/platformService.ts');
  assert.match(platSrc, /fetchSystemUsageStats/);
  assert.match(platSrc, /get_system_usage_stats/);

  const certSrc = readText('src/components/organizer/CertificateHub.tsx');
  assert.match(certSrc, /Emails Left Today/);
  assert.match(certSrc, /Database Storage/);
  assert.match(certSrc, /File Storage/);
  assert.match(certSrc, /synora_daily_mail_quota_v1/);
  assert.match(certSrc, /COLLEGE_DAILY_MAIL_LIMIT = 1500/);
});

test('QA fixes: Print Badge HTML escaping, fetchAccessList session guard, noopener, local signOut, and upload IP limit', () => {
  const orgSrc = readText('src/components/organizer/OrganizerPortal.tsx');
  const badgeStart = orgSrc.indexOf('const handlePrintBadge =');
  const badgeEnd = orgSrc.indexOf('const loadAttendanceData =', badgeStart);
  assert.ok(badgeStart > -1 && badgeEnd > badgeStart);
  const badgeBlock = orgSrc.slice(badgeStart, badgeEnd);
  assert.match(badgeBlock, /const esc = \(v: unknown\): string =>/);
  assert.match(badgeBlock, /esc\(team\.teamId\)/);
  assert.match(badgeBlock, /esc\(team\.teamName\)/);
  assert.match(badgeBlock, /esc\(team\.leaderName\)/);
  assert.match(badgeBlock, /esc\(team\.leaderEmail\)/);
  assert.match(badgeBlock, /esc\(team\.college\)/);
  assert.doesNotMatch(badgeBlock, /<script>/i);
  assert.match(badgeBlock, /printWindow\.print\(\)/);

  const apiSrc = readText('src/services/supabaseApi.ts');
  const fetchStart = apiSrc.indexOf('export async function fetchAccessList');
  const fetchBlock = apiSrc.slice(fetchStart, fetchStart + 800);
  assert.match(fetchBlock, /auth\.getSession\(\)/);
  assert.ok(fetchBlock.indexOf('auth.getSession()') < fetchBlock.indexOf(".from('organizer_access')"));

  const cfgSrc = readText('src/components/organizer/EventConfigManager.tsx');
  assert.match(cfgSrc, /#stage`, '_blank', 'noopener,noreferrer'\)/);

  const platSrc = readText('src/services/platformService.ts');
  assert.match(platSrc, /signOutSupabaseAuth\(scope: 'local' \| 'global' = 'local'\)/);
  assert.match(platSrc, /supabase\.auth\.signOut\(\{ scope \}\)/);

  const secSrc = readText('src/utils/security.ts');
  assert.match(secSrc, /supabase\.auth\.signOut\(\{ scope: 'local' \}\)/);

  const appSrc = readText('src/App.tsx');
  assert.doesNotMatch(appSrc, /telegram/i);

  const uploadFn = readText('supabase/functions/upload-registration-doc/index.ts');
  assert.match(uploadFn, /const RATE_MAX_PER_IP = 120;/);
});

test('Migration 029 & comprehensive audit fixes lock down RLS, fee bypass, data loss, auth, certs, SW, and Code.gs', () => {
  const m29 = readText('supabase/migrations/029_comprehensive_security_and_data_fixes.sql');
  assert.match(m29, /Admin or unlocked owner updates score/);
  assert.match(m29, /Changing from External to SIMATS Internal requires Admin verification/);
  assert.match(m29, /greatest\(v_details_len, v_members_len\)/);
  assert.match(m29, /global_denom/);
  assert.match(m29, /project_submission_enabled/);
  assert.match(m29, /addon_txn_id/);

  const sbApi = readText('src/services/supabaseApi.ts');
  assert.match(sbApi, /setTeamCheckinPartialInSupabase/);
  assert.match(sbApi, /bulkSetTeamCheckinInSupabase/);
  assert.match(sbApi, /batchIssueCertificatesInSupabase/);

  const apiSrc = readText('src/services/api.ts');
  assert.match(apiSrc, /bulkSetTeamCheckinInSupabase/);
  assert.match(apiSrc, /setTeamCheckinPartialInSupabase/);
  assert.doesNotMatch(apiSrc, /foundTicket = reconstructTicketFromQr\(teamId\)/);

  const orgSrc = readText('src/components/organizer/OrganizerPortal.tsx');
  assert.doesNotMatch(orgSrc, /organizerName\.toLowerCase\(\)\.includes\('kandukuri jagan'\)/);
  assert.match(orgSrc, /event === 'SIGNED_OUT'/);
  assert.match(orgSrc, /if \(!isFullAdmin\) return;/);

  const secSrc = readText('src/utils/security.ts');
  assert.match(secSrc, /synora_attendance_teams_v5/);
  assert.match(secSrc, /session\.authProvider === 'supabase'/);

  const teamSrc = readText('src/components/team/TeamPortalView.tsx');
  assert.doesNotMatch(teamSrc, /synora_certificates_released_all/);
  assert.match(teamSrc, /setDeckUrl\(up\.path \|\| up\.url \|\| ''\)/);

  const certFn = readText('supabase/functions/send-certificate-email/index.ts');
  assert.match(certFn, /MAX_ATTACHMENTS = 5/);
  assert.match(certFn, /CONFIG_UNAVAILABLE/);
  assert.match(certFn, /FEEDBACK_CHECK_FAILED/);
  assert.match(certFn, /QUOTA_EXCEEDED/);

  const adminFn = readText('supabase/functions/admin-comms/index.ts');
  assert.match(adminFn, /Authentication required for event alerts/);

  const sw = readText('public/sw.js');
  assert.match(sw, /crispr26-pwa-v(?:[6-9]|\d{2,})/);
  assert.match(sw, /!ct\.includes\('text\/html'\)/);

  const passHtml = readText('public/pass.html');
  assert.doesNotMatch(passHtml, /<script>/i);
  assert.match(passHtml, /CRISPR '26/);

  const codeGs = readText('google-apps-script/Code.gs');
  assert.match(codeGs, /escapePassHtml_\(details\.teamName\)/);
  assert.match(codeGs, /escapePassHtml_\(validM\[v\]\)/);
  assert.match(codeGs, /getRemainingDailyQuota\(\)/);
  assert.doesNotMatch(codeGs, /"2600"/);
});
