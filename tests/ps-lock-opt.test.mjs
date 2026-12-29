import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const read = (p) => fs.readFileSync(path.join(process.cwd(), p), 'utf8');

test('Migration 042 optimizes PS lock critical section without weakening atomicity or auth', () => {
  const sql = read('supabase/migrations/042_optimize_ps_locking_rpc.sql');
  const rollback = read('supabase/rollbacks/042_rollback.sql');

  // Auth & ownership guards preserved
  assert.match(sql, /public\.safe_auth_uid\(\)/i);
  assert.match(sql, /public\.auth_email_is_verified\(\)/i);
  assert.match(sql, /leader_email/i);
  assert.match(sql, /checked_in/i);

  // Mutual exclusion preserved (team FOR UPDATE + advisory lock + PS FOR UPDATE)
  assert.match(sql, /for update/i);
  assert.match(sql, /pg_advisory_xact_lock/i);
  assert.match(sql, /v_used := greatest\(0, coalesce\(v_ps\.locked_count, 0\)\)/i);
  assert.doesNotMatch(sql, /select pg_catalog\.count\(\*\)::int into v_used/i);

  // Trigger PK fast path + least-privilege EXECUTE grants
  assert.match(sql, /where code = v_new_code/i);
  assert.match(sql, /revoke execute on function public\.lock_team_problem_statement_google\(text, text, text\) from public, anon/i);

  // Rollback restores exact count(*) check and old trigger
  assert.match(rollback, /select pg_catalog\.count\(\*\)::int into v_used/i);
  assert.match(rollback, /create or replace function public\.maintain_ps_locked_count/i);
});
