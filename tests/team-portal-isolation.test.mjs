import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = process.cwd();
const readText = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('Migration 032 hardens Team Portal RPCs with strict search_path, auth.uid(), FOR UPDATE lock, and explicit grants', () => {
  const sql = readText('supabase/migrations/032_team_portal_isolation_hardening.sql');
  const dollarCount = (sql.match(/\$\$/g) || []).length;
  assert.equal(dollarCount % 2, 0, 'Unbalanced $$ dollar quotes in migration 032');
  assert.equal(dollarCount, 8, 'Expected 4 hardened functions with balanced $$ quotes');

  for (const fn of [
    'public.get_my_leader_team()',
    'public.get_my_registered_team()',
    'public.get_my_leader_team_status()',
    'public.create_mentor_request_google(',
  ]) {
    assert.ok(sql.includes(fn), `Missing hardened function ${fn}`);
  }
  assert.equal((sql.match(/set search_path = pg_catalog, public, pg_temp/gi) || []).length, 4);
  assert.match(sql, /v_uid uuid := auth\.uid\(\);/);
  assert.match(sql, /pg_catalog\.upper\(pg_catalog\.btrim\(coalesce\(p_team_id, ''\)\)\)/);
  assert.match(sql, /from public\.teams where team_id = v_team_id for update/i);
  assert.match(sql, /revoke execute on function public\.get_my_leader_team\(\) from public, anon/i);
  assert.match(sql, /revoke execute on function public\.get_my_registered_team\(\) from public, anon/i);
  assert.match(sql, /revoke execute on function public\.get_my_leader_team_status\(\) from public, anon/i);
  assert.match(sql, /revoke execute on function public\.create_mentor_request_google\(text, text, text, text\) from public, anon/i);
});

test('supabaseApi keys registered-team cache by immutable user.id + email + epoch and enforces IDENTITY_MISMATCH guards', () => {
  const api = readText('src/services/supabaseApi.ts');
  assert.match(api, /myRegisteredTeamCacheByKey = new Map/);
  assert.match(api, /myRegisteredTeamInFlightByKey = new Map/);
  assert.match(api, /const cacheKey = `\$\{sessionUserId\}:\$\{sessionEmail\}`;/);
  assert.match(api, /let myRegisteredTeamEpoch = 0;/);
  assert.match(api, /if \(epoch === myRegisteredTeamEpoch\)/);
  assert.equal((api.match(/code: 'IDENTITY_MISMATCH'/g) || []).length, 2);
  assert.doesNotMatch(api, /let myRegisteredTeamCache:/);
  assert.doesNotMatch(api, /let myRegisteredTeamInFlight:/);
  // lockProblemStatement must not swallow real Google RPC errors and fall through to password RPCs
  assert.match(api, /if \(!msg\.includes\('could not find the function'\) && !msg\.includes\('lock_team_problem_statement_google'\)\)/);
});

test('signOutSupabaseAuth wipes exit token, identity caches, feedback caches, and localStorage session', () => {
  const ps = readText('src/services/platformService.ts');
  const start = ps.indexOf('export async function signOutSupabaseAuth');
  const body = ps.slice(start, start + 650);
  assert.match(body, /setCachedAuthBearerToken\(''\);/);
  assert.match(body, /invalidateMyRegisteredTeamCache\(\);/);
  assert.match(body, /feedbackIdsCache\.clear\(\);/);
  assert.match(body, /feedbackAnalyticsCache\.clear\(\);/);
  assert.match(body, /localStorage\.removeItem\('synora_team_portal_session_v1'\);/);
});

test('TeamPortalView guards async handlers against logout/switch races and enforces cross-tab isolation', () => {
  const tv = readText('src/components/team/TeamPortalView.tsx');
  assert.match(tv, /const authGenRef = useRef\(0\);/);
  assert.match(tv, /const activeUserIdRef = useRef<string \| null>\(null\);/);
  assert.match(tv, /const activeLeaderEmailRef = useRef<string \| null>\(null\);/);
  assert.match(tv, /const activeTeamIdRef = useRef<string \| null>\(null\);/);
  assert.match(tv, /const clearPortalIdentityState =/);
  // Must NOT preserve stale checkedIn: true when server returns unchecked
  assert.doesNotMatch(tv, /latest\.checkedIn \|\| prev\.checkedIn/);
  assert.match(tv, /checkedIn: Boolean\(latest\.checkedIn\),/);
  // Cross-tab logout and account-switch detection
  assert.match(tv, /if \(e\.key === TEAM_PORTAL_SESSION_KEY\)/);
  assert.match(tv, /Account changed in another tab/);
  // Deck upload & cert download & feedback callback must verify active identity
  assert.match(tv, /uploadFileToStorage\('submissions', expectedTeamId, file\.name, file\)/);
  assert.match(tv, /if \(activeTeamIdRef\.current !== ticket\.teamId\) return;/);
  // Logout and Switch account both call clearPortalIdentityState + signOutSupabaseAuth('local')
  assert.equal((tv.match(/clearPortalIdentityState\(null\);\s*void signOutSupabaseAuth\('local'\);/g) || []).length, 2);
});

test('Team portal 500-participant isolation harness refuses production and passes all mock scenarios', () => {
  const scriptPath = path.join(root, 'load-tests/team-portal-500-isolation.mjs');
  const source = fs.readFileSync(scriptPath, 'utf8');
  assert.match(source, /kkxhnsqtigeqgcbljniu/);
  assert.match(source, /synorahackathon\.netlify\.app/);

  // Verify production target refusal exits non-zero without making requests
  assert.throws(
    () =>
      execFileSync(process.execPath, [scriptPath, '--mode=staging'], {
        env: {
          ...process.env,
          SUPABASE_STAGING_URL: 'https://kkxhnsqtigeqgcbljniu.supabase.co',
          SUPABASE_STAGING_ANON_KEY: 'dummy',
          STAGING_TOKENS_JSON: 'dummy.json',
        },
        stdio: 'pipe',
      }),
    /REFUSED: SUPABASE_STAGING_URL targets production/
  );

  // Run full 500-participant mock isolation suite and assert zero mismatches / leaks
  const out = execFileSync(process.execPath, [scriptPath, '--mode=mock'], { encoding: 'utf8' });
  const parsed = JSON.parse(out);
  assert.equal(parsed.verifiedLiveStaging, false);
  assert.equal(parsed.participants, 500);
  assert.equal(parsed.teams, 125);
  assert.equal(parsed.identityMismatches, 0);
  assert.equal(parsed.teammateLeaks, 0);
  assert.equal(parsed.crossTeamLeaks, 0);
  assert.equal(parsed.switchTestsFailed, 0);
  assert.equal(parsed.staleRaceBlocked, true);
  assert.equal(parsed.psRaceWinners, 1);
  assert.equal(parsed.psRaceCleanRejects, 9);
  assert.equal(parsed.mentorRequestsAcceptedOutOf6, 3);
  assert.equal(parsed.concurrentUpdateFailures, 0);
  assert.equal(parsed.networkRetryOk, true);
  assert.equal(parsed.distinctLeaders500Ok, 500);
  assert.equal(parsed.distinctLeaders500Mismatches, 0);
  assert.equal(parsed.allMockScenariosPassed, true);

  const runnerSrc = readText('load-tests/run-staging-mixed.mjs');
  assert.match(runnerSrc, /errorCountsByCode/);
  assert.match(runnerSrc, /unexpectedFailureRatePct/);
});
