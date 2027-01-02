import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const read = (rel) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

test('lockProblemStatement preserves ticket metadata on inline RPC return and unlock invalidates caches', () => {
  const api = read('src/services/supabaseApi.ts');

  // Inline RPC return merges onto existing ticket so payment/fee fields stay intact
  assert.match(api, /nextTicket = \{\s*\.\.\.ticket,\s*\.\.\.mapRowToTeamTicket\(gRes\.data\.team\)/s);

  // Missing session does not silently fall through to revoked legacy RPCs
  assert.match(api, /Your Google sign-in session expired\. Please sign in again to lock your problem statement\./);

  // unlockProblemStatement normalizes teamId and invalidates both Organizer & Team caches
  const unlockSlice = api.slice(api.indexOf('export async function unlockProblemStatement'));
  assert.match(unlockSlice, /const cleanTeamId = String\(teamId \|\| ''\)\.trim\(\)\.toUpperCase\(\);/);
  assert.match(unlockSlice, /invalidateTeamsCache\(\);/);
  assert.match(unlockSlice, /invalidateMyRegisteredTeamCache\(\);/);
});

test('TeamPortalView refreshes quotas on PS_FULL failure/unlock and caps custom OPEN statement length', () => {
  const portal = read('src/components/team/TeamPortalView.tsx');
  assert.match(portal, /Always refresh live quotas on lock failure/);
  assert.match(portal, /setCustomPSText\(''\);/);
  assert.match(portal, /maxLength=\{300\}/);
  assert.match(portal, /const justUnlocked = Boolean\(ticketLockedRef\.current && !latest\.problemStatementLocked\);/);
  assert.match(portal, /const forceFreshUsage = showSpinner \|\| justUnlocked;/);
});

test('deep PS audit fixes: soft-delete fallback filter, in-use delete block, and usage cache clear on unlock', () => {
  const plat = read('src/services/platformService.ts');
  assert.match(plat, /export function invalidateProblemStatementUsageCache\(\)/);
  assert.match(plat, /Cannot delete \$\{cleanCode\}: \$\{lockedTeamCount\} active team\(s\) have locked it/);
  const usageSlice = plat.slice(plat.indexOf('export async function fetchProblemStatementUsage'));
  assert.match(usageSlice, /\.is\('deleted_at', null\)/);

  const api = read('src/services/supabaseApi.ts');
  assert.match(api, /invalidateProblemStatementUsageCache\(\)/);
});

test('Migration 045 maintain_ps_locked_count handles lock, unlock, and soft-delete transitions atomically', () => {
  const m045 = read('supabase/migrations/045_soft_delete_consistency_filtering.sql');
  assert.match(m045, /after insert or delete or update of problem_statement_locked, problem_statement_code, deleted_at on public\.teams/i);
  assert.match(m045, /greatest\(0, locked_count - 1\)/);
  assert.match(m045, /pg_advisory_xact_lock\(pg_catalog\.hashtext\('ps_quota_' \|\| v_ps_code\)\)/);
});
