import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const readText = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('Migration 033 adds single-RPC get_team_portal_bootstrap and hardens lock_team_problem_statement_google', () => {
  const sql = readText('supabase/migrations/033_team_portal_bootstrap_and_burst_hardening.sql');
  assert.match(sql, /create or replace function public\.get_team_portal_bootstrap\(\)/);
  assert.match(sql, /stable\s+security definer\s+set search_path = pg_catalog, public, pg_temp/);
  assert.match(sql, /v_uid uuid := auth\.uid\(\);/);
  assert.match(sql, /'team_password'/);
  assert.match(sql, /'team_password_hash'/);
  assert.match(sql, /'payment_screenshot_base64'/);
  assert.match(sql, /'college_id_card_base64'/);
  assert.match(sql, /if not coalesce\(v_team\.problem_statement_locked, false\) then/);
  assert.match(sql, /revoke execute on function public\.get_team_portal_bootstrap\(\) from public, anon;/);
  assert.match(sql, /grant execute on function public\.get_team_portal_bootstrap\(\) to authenticated, service_role;/);
  assert.match(sql, /'code', 'ALREADY_LOCKED'/);
  assert.match(sql, /returning \* into v_team;/);
  assert.match(sql, /pg_advisory_xact_lock/);

  const rollback = readText('supabase/rollbacks/033_rollback.sql');
  assert.match(rollback, /drop function if exists public\.get_team_portal_bootstrap\(\);/);
  assert.match(rollback, /create or replace function public\.lock_team_problem_statement_google\(/);
  assert.match(rollback, /'Problem statement locked successfully!'/);
  assert.doesNotMatch(rollback, /ALREADY_LOCKED/);
  assert.match(rollback, /revoke execute on function public\.lock_team_problem_statement_google\(text, text, text\) from public, anon;/);
  assert.match(rollback, /grant execute on function public\.lock_team_problem_statement_google\(text, text, text\) to authenticated, service_role;/);
});

test('loginBurstManager runtime behavior: 429 retry bounds, Retry-After, jitter, permanent short-circuit, cancel, and zero-PII metrics', async () => {
  const esbuild = await import('esbuild');
  const src = readText('src/utils/loginBurstManager.ts');
  const compiled = await esbuild.transform(src, { loader: 'ts', format: 'esm' });
  const mod = await import(`data:text/javascript;base64,${Buffer.from(compiled.code).toString('base64')}`);

  mod.resetLoginBurstMetricsForTests();

  // Retry-After parsing
  assert.equal(mod.parseRetryAfterMs('5'), 5000);
  assert.equal(mod.parseRetryAfterMs(999), 30000);
  assert.equal(mod.parseRetryAfterMs(''), null);
  assert.equal(mod.parseRetryAfterMs('invalid'), null);

  // Error classification
  assert.equal(mod.classifyLoginError({ status: 429, message: 'Too many requests' }), 'rate_limited');
  assert.equal(mod.classifyLoginError({ code: 'over_request_rate_limit' }), 'rate_limited');
  assert.equal(mod.classifyLoginError({ status: 503, message: 'Service Unavailable' }), 'transient');
  assert.equal(mod.classifyLoginError({ message: 'Failed to fetch' }), 'transient');
  assert.equal(mod.classifyLoginError({ code: 'NOT_FOUND', status: 429 }), 'permanent');
  assert.equal(mod.classifyLoginError({ code: 'IDENTITY_MISMATCH' }), 'permanent');
  assert.equal(mod.classifyLoginError({ code: 'TEAMMATE_NOT_ALLOWED' }), 'permanent');
  assert.equal(mod.classifyLoginError({ code: 'CHECKIN_REQUIRED' }), 'permanent');
  assert.equal(mod.classifyLoginError({ code: 'RPC_MISSING' }), 'permanent');

  // Backoff bounds + Retry-After honoring + jitter spread (transient vs 429 rate_limited)
  const bLow = mod.computeBackoffWithJitterMs(1, null, () => 0);
  const bHigh = mod.computeBackoffWithJitterMs(1, null, () => 1);
  assert.ok(bLow >= 500 && bHigh > bLow && bHigh <= 1200);
  const bRlLow = mod.computeBackoffWithJitterMs(1, null, () => 0, true);
  const bRlHigh = mod.computeBackoffWithJitterMs(1, null, () => 1, true);
  assert.ok(bRlLow >= 2000 && bRlHigh > bRlLow && bRlHigh <= 4000);
  const bRlExp = mod.computeBackoffWithJitterMs(4, null, () => 1, true);
  assert.equal(bRlExp, 30000);
  const bRetryAfter = mod.computeBackoffWithJitterMs(1, 4000, () => 0.5);
  assert.ok(bRetryAfter >= 4000 && bRetryAfter <= 4350);

  // Bounded 429 retries (stops strictly at maxAttempts = 3)
  let calls429 = 0;
  const waits = [];
  const res429 = await mod.executeWithBoundedRetry(
    async () => {
      calls429++;
      return { ok: false, status: 429, message: 'HTTP 429 rate limit' };
    },
    {
      maxAttempts: 3,
      sleepFn: async () => true,
      onWait: (ui) => waits.push(ui),
      isRetryableResult: (r) => ({ retry: !r.ok, kind: mod.classifyLoginError(r) }),
    }
  );
  assert.equal(calls429, 3);
  assert.equal(res429.cancelled, false);
  assert.equal(res429.attempts, 3);
  assert.equal(res429.result.ok, false);
  assert.ok(waits.length >= 2 && waits.every((w) => w.isRateLimited && w.message === mod.HIGH_TRAFFIC_LOGIN_MESSAGE));

  // Permanent error never retries
  let callsPerm = 0;
  const resPerm = await mod.executeWithBoundedRetry(
    async () => {
      callsPerm++;
      return { ok: false, code: 'IDENTITY_MISMATCH', message: 'mismatch' };
    },
    {
      maxAttempts: 4,
      sleepFn: async () => true,
      isRetryableResult: (r) => ({ retry: false, kind: mod.classifyLoginError(r) }),
    }
  );
  assert.equal(callsPerm, 1);
  assert.equal(resPerm.attempts, 1);

  // Abort cancels cleanly without extra retries
  const ac = new AbortController();
  let callsCancel = 0;
  const resCancel = await mod.executeWithBoundedRetry(
    async () => {
      callsCancel++;
      return { ok: false, status: 503, message: 'down' };
    },
    {
      maxAttempts: 4,
      sleepFn: async () => {
        ac.abort();
        return false;
      },
      signal: ac.signal,
      isRetryableResult: (r) => ({ retry: !r.ok, kind: 'transient' }),
    }
  );
  assert.equal(callsCancel, 1);
  assert.equal(resCancel.cancelled, true);

  // Thrown network error surfaces cleanly
  const resThrow = await mod.executeWithBoundedRetry(
    async () => {
      throw Object.assign(new Error('Failed to fetch'), { status: 503 });
    },
    { maxAttempts: 2, sleepFn: async () => true }
  );
  assert.equal(resThrow.attempts, 2);
  assert.equal(resThrow.error.message, 'Failed to fetch');

  // Zero-PII metrics recorded accurately
  const snap = mod.getLoginBurstMetrics();
  assert.equal(snap.rateLimited429, 2);
  assert.equal(snap.retries, 4);
  assert.deepEqual(Object.keys(snap).sort(), [
    'attempts',
    'avgBootstrapMs',
    'failed',
    'identityMismatches',
    'idleLogouts',
    'lastBootstrapMs',
    'rateLimited429',
    'retries',
    'succeeded',
  ]);
});

test('Strict RPC_MISSING guard never falls back on auth/permission rejection and native PKCE never replays consumed codes', () => {
  const api = readText('src/services/supabaseApi.ts');
  assert.match(api, /isAuthOrPermError =/);
  assert.match(api, /errCode === '42501'/);
  assert.match(api, /errCode\.startsWith\('PGRST3'\)/);
  assert.match(api, /!isAuthOrPermError &&\s*\(errCode === 'PGRST202' \|\|\s*errCode === '42883'/);

  const native = readText('src/utils/nativeApp.ts');
  assert.match(native, /const \{ error: exchangeError \} = await supabase\.auth\.exchangeCodeForSession\(code\);/);
  assert.match(native, /new CustomEvent\('synora-oauth-error'/);

  const tpv = readText('src/components/team/TeamPortalView.tsx');
  assert.match(tpv, /window\.addEventListener\('synora-oauth-error', onOAuthError\)/);
  assert.match(tpv, /keepWebNavLock = true;/);
  assert.match(tpv, /const thrownMsg = run\.error instanceof Error \? run\.error\.message : '';/);
});

test('TeamPortalView uses single-RPC bootstrap, dedupes SIGNED_IN restore, protects double-click OAuth, and renders waiting UX', () => {
  const tpv = readText('src/components/team/TeamPortalView.tsx');
  assert.match(tpv, /fetchTeamPortalBootstrapFromSupabase\(force\)/);
  assert.match(tpv, /inFlightRestoreKeyRef/);
  assert.match(tpv, /loginInFlightRef/);
  assert.match(tpv, /executeWithBoundedRetry/);
  assert.match(tpv, /loginBurstUi\.phase === 'waiting_retry'/);
  assert.match(tpv, /Retry Now/);
  assert.match(tpv, /handleCancelLoginRetry/);
  assert.match(tpv, /detail\?\.message \|\| 'You were automatically logged out due to inactivity/);
  assert.doesNotMatch(tpv, /after 10 minutes of inactivity\. Please sign in again\./);
});

test('App.tsx enforces 60-min Team Portal / 10-min Organizer idle policy with warning banner and gates login telemetry bursts', () => {
  const app = readText('src/App.tsx');
  assert.match(app, /ORGANIZER_IDLE_MS = 10 \* 60 \* 1000/);
  assert.match(app, /ORGANIZER_WARN_MS = 2 \* 60 \* 1000/);
  assert.match(app, /PARTICIPANT_IDLE_MS = 60 \* 60 \* 1000/);
  assert.match(app, /PARTICIPANT_WARN_MS = 5 \* 60 \* 1000/);
  assert.match(app, /Stay Signed In/);
  assert.match(app, /synora-stay-signed-in/);
  assert.match(app, /synora-force-logout/);
  assert.match(app, /activeViewRef\.current === 'team' \|\| trafficController\.shouldPauseBackground\(\)/);
  assert.match(app, /recordLoginMetric\('idle_logout'\)/);
});

test('supabaseApi keys bootstrap cache by immutable user.id + email + epoch and skips post-lock refetch when team returned inline', () => {
  const api = readText('src/services/supabaseApi.ts');
  assert.match(api, /teamPortalBootstrapCacheByKey/);
  assert.match(api, /teamPortalBootstrapInFlightByKey/);
  assert.match(api, /const cacheKey = `\$\{sessionUserId\}:\$\{sessionEmail\}`;/);
  assert.match(api, /const expectedUid = retRawSub \|\| retUid;/);
  assert.match(api, /expectedUid && expectedUid !== sessionUserId/);
  assert.match(api, /gRes\.data\.team && typeof gRes\.data\.team === 'object'/);
  assert.match(api, /code: 'RPC_MISSING'/);
});

test('login-500-burst.js k6 staging script refuses production targets and covers burst + PS lock scenarios', () => {
  const k6 = readText('load-tests/k6/login-500-burst.js');
  assert.match(k6, /kkxhnsqtigeqgcbljniu/);
  assert.match(k6, /synorahackathon\.netlify\.app/);
  assert.match(k6, /REFUSING TO RUN/);
  assert.match(k6, /get_team_portal_bootstrap/);
  assert.match(k6, /lock_team_problem_statement_google/);
  assert.match(k6, /\/auth\/v1\/token\?grant_type=password/);
});

test('PS unlock and tracker counts strictly exclude unlocked stale drafts and surface duplicate leader emails', () => {
  const api = readText('src/services/supabaseApi.ts');
  const unlockStart = api.indexOf('export async function unlockProblemStatement');
  const unlockBody = api.slice(unlockStart, unlockStart + 1200);
  assert.match(unlockBody, /problem_statement:\s*null/);
  assert.match(unlockBody, /problem_statement_code:\s*null/);

  const tracker = readText('src/components/organizer/ProblemStatementTrackerPanel.tsx');
  assert.doesNotMatch(tracker, /if \(!t\.problemStatementLocked && !t\.problemStatement\) return;/);
  assert.match(tracker, /if \(!t\.problemStatementLocked\) return;/);
  assert.match(tracker, /duplicateEmailStats/);
  assert.match(tracker, /hiddenSearchMatches/);
  assert.match(tracker, /Unlocked \(old draft:/);
  assert.match(tracker, /DUP ×/);

  const analytics = readText('src/components/organizer/OrganizerAnalyticsHub.tsx');
  assert.match(analytics, /t\.problemStatementLocked && t\.problemStatement/);

  const lb = readText('src/components/organizer/LeaderboardDashboard.tsx');
  assert.match(lb, /if \(t\.problemStatementLocked && t\.problemStatement\) set\.add\(t\.problemStatement\);/);

  const org = readText('src/components/organizer/OrganizerPortal.tsx');
  assert.match(org, /problemStatement:\s*undefined,\s*problemStatementCode:\s*undefined,/);
});

test('Migration 034 adds O(1) locked_count trigger, slim explicit bootstrap columns, and rollback script', () => {
  const sql = readText('supabase/migrations/034_bootstrap_o1_ps_counters_and_slim_payload.sql');
  assert.match(sql, /add column if not exists locked_count integer not null default 0/);
  assert.match(sql, /trg_maintain_ps_locked_count/);
  assert.match(sql, /set search_path = pg_catalog, public, pg_temp/);
  assert.doesNotMatch(sql, /payment_screenshot_base64/);
  assert.doesNotMatch(sql, /team_password_hash/);
  assert.match(sql, /into v_ps_options, v_ps_usage/);

  const rb = readText('supabase/rollbacks/034_rollback.sql');
  assert.match(rb, /drop trigger if exists trg_maintain_ps_locked_count/);
  assert.match(rb, /drop function if exists public\.maintain_ps_locked_count\(\)/);
  assert.match(rb, /drop column if exists locked_count/);
});

test('Migration 035 uses exact PK lookup before upper() fallback, enforces auth.uid(), and includes rollback + Cognito blueprint', () => {
  const sql = readText('supabase/migrations/035_submit_pk_lookup_and_auth_uid_hardening.sql');
  assert.match(sql, /v_uid uuid := auth\.uid\(\);/);
  assert.match(sql, /where team_id = v_team_id for update;/);
  assert.match(sql, /where code = v_ps_code and active = true for update;/);
  assert.match(sql, /set search_path = pg_catalog, public, pg_temp/);
  assert.match(sql, /revoke execute on function public\.submit_team_project_google/);

  const rb = readText('supabase/rollbacks/035_rollback.sql');
  assert.match(rb, /create or replace function public\.submit_team_project_google/);
  assert.match(rb, /revoke execute on function public\.submit_team_project_google/);

  const lambda = readText('supabase/cognito-auth-blueprint/pre-token-generation-v2.mjs');
  assert.match(lambda, /email_verified/);
  assert.match(lambda, /if \(!rawEmail \|\| !isVerified\)/);
  assert.match(lambda, /role:\s*'authenticated'/);
  assert.doesNotMatch(lambda, /role:\s*['"](admin|service_role)['"]/);
});

test('Deleted problem statements never resurrect from localStorage/defaults, TeamPortal syncs live, and AccessManager supports role changes', () => {
  const psSvc = readText('src/services/platformService.ts');
  const fetchPsBlock = psSvc.slice(
    psSvc.indexOf('export async function fetchProblemStatements('),
    psSvc.indexOf('function broadcastProblemStatementsUpdated()')
  );
  assert.match(fetchPsBlock, /if \(!error && Array\.isArray\(data\)\)/);
  assert.doesNotMatch(fetchPsBlock, /if \(!error && data && data\.length > 0\)/);
  assert.match(psSvc, /synora-ps-updated/);
  assert.match(psSvc, /Failed to delete \$\{cleanCode\} from Supabase/);

  const tp = readText('src/components/team/TeamPortalView.tsx');
  assert.match(tp, /useState<ProblemStatementItem\[\]>\(\[\]\)/);
  assert.doesNotMatch(tp, /useState<ProblemStatementItem\[\]>\(DEFAULT_PROBLEM_STATEMENTS\)/);
  assert.match(tp, /if \(Array\.isArray\(bootRes\.problemStatements\)\)/);
  assert.match(tp, /setSelectedPS\(t\.problemStatementLocked \? t\.problemStatement \|\| '' : ''\)/);
  assert.match(tp, /synora-ps-updated/);

  const cfg = readText('src/components/organizer/EventConfigManager.tsx');
  assert.match(cfg, /fetchProblemStatements\(true\)/);
  assert.match(cfg, /No problem statements are configured in Supabase right now/);

  const acc = readText('src/components/organizer/AccessManager.tsx');
  assert.match(acc, /const handleChangeRole = async/);
  assert.match(acc, /Change role for \$\{entry\.email\}/);
  assert.match(acc, /entry\.email !== PRIMARY_ADMIN_EMAIL/);
});
