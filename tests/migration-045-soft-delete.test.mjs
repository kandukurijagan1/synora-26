import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Migration 045 enforces deleted_at IS NULL across all team-facing RPCs and syncs PS/registration counters', () => {
  const sql = read('supabase/migrations/045_soft_delete_consistency_filtering.sql');
  const rollback = read('supabase/rollbacks/045_rollback.sql');

  const requiredFunctions = [
    'maintain_ps_locked_count()',
    'maintain_registration_counters()',
    'restore_team_registration(p_team_id text)',
    'get_team_portal_bootstrap()',
    'get_my_leader_team()',
    'get_my_registered_team()',
    'get_my_leader_team_status()',
    'lock_team_problem_statement_google(',
    'submit_team_project_google(',
    'create_mentor_request_google(',
    'get_teams_compact_summary()',
    'get_public_leaderboard()',
    'get_public_pass(p_query text)',
    'get_feedback_submitted_team_ids()',
    'confirm_my_auth_onboarding()',
    'get_auth_onboarding_readiness(',
  ];
  for (const fn of requiredFunctions) {
    assert.ok(sql.includes(fn), `Migration 045 missing ${fn}`);
  }

  // Must fire triggers on deleted_at transitions
  assert.ok(sql.includes('update of problem_statement_locked, problem_statement_code, deleted_at'));
  assert.ok(sql.includes('update of members, member_details, deleted_at'));

  // Must handle PS full safely during restore
  assert.ok(sql.includes('psUnlockedDueToCapacity'));
  assert.ok(sql.includes('v_ps_cleared'));

  // Must use safe_auth_uid() (never raw auth.uid() that breaks Firebase non-UUID subs)
  assert.equal(/\bauth\.uid\(\)/.test(sql), false, 'Migration 045 must use public.safe_auth_uid(), not auth.uid()');

  // Must filter deleted_at is null consistently across all read/write queries
  const deletedAtChecks = sql.match(/deleted_at is null/gi) || [];
  assert.ok(deletedAtChecks.length >= 18, `Expected >= 18 deleted_at IS NULL checks, found ${deletedAtChecks.length}`);

  // Must enforce emergency lockdown on PS lock, project submit, and mentor requests
  assert.equal((sql.match(/is_security_lockdown_active\(\)/g) || []).length >= 3, true);

  // Must reconcile locked_count & registration_counters on apply
  assert.ok(sql.includes('update public.problem_statements ps'));
  assert.ok(sql.includes('insert into public.registration_counters'));

  // Rollback must restore trigger definitions and reconcile counters
  assert.ok(rollback.includes('drop trigger if exists trg_maintain_ps_locked_count'));
  assert.ok(rollback.includes('drop trigger if exists trg_maintain_registration_counters'));
  assert.ok(rollback.includes('update public.problem_statements ps set locked_count'));
});
