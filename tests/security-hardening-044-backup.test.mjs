import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  encryptBuffer,
  decryptBuffer,
  buildArchivePayload,
  parseAndVerifyArchive,
} from '../scripts/backup-encrypted.mjs';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Migration 044 enforces strict SECURITY INVOKER column RBAC, soft delete, lockdown, and immutable alerts', () => {
  const sql = read('supabase/migrations/044_column_protection_soft_delete_lockdown.sql');
  const rollback = read('supabase/rollbacks/044_rollback.sql');

  // Column RBAC trigger MUST be SECURITY INVOKER so `current_user` cannot be bypassed via direct PostgREST
  assert.ok(sql.includes('function public.enforce_teams_update_columns()'));
  const triggerDef = sql.slice(sql.indexOf('enforce_teams_update_columns()'));
  assert.ok(triggerDef.includes('security invoker'), 'column RBAC trigger must be SECURITY INVOKER');
  assert.ok(triggerDef.includes("current_user in ('postgres', 'supabase_admin', 'service_role')"));

  // Explicit protections for reception, verifier, coordinator
  assert.ok(triggerDef.includes("if v_role = 'reception' then"));
  assert.ok(triggerDef.includes("Reception role may only modify attendance fields."));
  assert.ok(triggerDef.includes("if v_role = 'verifier' then"));
  assert.ok(triggerDef.includes("Verifier role cannot modify attendance fields."));
  assert.ok(triggerDef.includes("if v_role = 'coordinator' then"));
  assert.ok(triggerDef.includes("Coordinator must use audited set_team_payment_status RPC"));

  // Destruction protection & last-admin guard
  assert.ok(sql.includes('prevent_mass_team_update()'));
  assert.ok(sql.includes('v_cnt > 50'));
  assert.ok(sql.includes('prevent_bulk_team_delete()'));
  assert.ok(sql.includes('v_cnt > 1'));
  assert.ok(sql.includes('protect_last_admin_access()'));
  assert.ok(sql.includes('LAST_ADMIN_PROTECTED'));
  assert.ok(sql.includes('SOFT_DELETE_REQUIRED'));

  // Immutable security_alerts table + lockdown RPC
  assert.ok(sql.includes('alter table public.security_alerts enable row level security;'));
  assert.ok(sql.includes('revoke all on table public.security_alerts from public, anon, authenticated;'));
  assert.ok(sql.includes('trg_security_alerts_no_tamper'));
  assert.ok(sql.includes('trg_security_alerts_no_truncate'));
  assert.ok(sql.includes('trg_audit_organizer_access'));
  assert.ok(sql.includes("v_phrase <> 'LOCKDOWN'"));
  assert.ok(sql.includes("v_phrase <> 'UNLOCK'"));
  assert.ok(sql.includes('enforce_lockdown_non_admin()'));
  assert.ok(sql.includes('enforce_active_team_reference()'));
  assert.ok(sql.includes('prevent_core_table_truncate()'));
  assert.ok(sql.includes('repeated_deletion_rate_limit'));
  assert.ok(sql.includes('v_recent_deletes >= 10'));
  assert.ok(sql.includes('v_recent_perm >= 5'));

  // Complete rollback coverage
  for (const name of [
    'acknowledge_security_alert',
    'list_security_alerts',
    'set_security_lockdown',
    'restore_team_registration',
    'soft_delete_team_registration',
    'prevent_mass_team_update',
    'prevent_bulk_team_delete',
    'prevent_core_table_truncate',
    'enforce_active_team_reference',
    'enforce_lockdown_non_admin',
    'enforce_teams_update_columns',
    'security_alerts',
    'deleted_at',
    'security_lockdown',
  ]) {
    assert.ok(rollback.includes(name), `044 rollback missing ${name}`);
  }
});

test('backup-encrypted AES-256-GCM round-trip, tamper detection, SHA-256 integrity, and prod/repo blocks', () => {
  const pass = 'Synora26-Test-Backup-Passphrase-987654!';
  const plain = buildArchivePayload(
    {
      teams: [{ team_id: 'SYN26-T1', leader_email: 'leader@example.test', payment_status: 'verified' }],
      organizer_access: [{ email: 'admin@example.test', role: 'admin' }],
    },
    { receipts: { count: 0, files: [] } }
  );

  const enc = encryptBuffer(plain, pass);
  assert.equal(enc.includes(Buffer.from('leader@example.test')), false, 'plaintext must not appear in ciphertext');

  const roundTrip = parseAndVerifyArchive(decryptBuffer(enc, pass));
  assert.equal(roundTrip.counts.teams, 1);
  assert.equal(roundTrip.counts.organizer_access, 1);

  // Wrong passphrase MUST fail GCM authentication
  assert.throws(() => decryptBuffer(enc, 'Wrong-Passphrase-1234567890!'));

  // Flipping a single ciphertext byte MUST fail GCM authentication
  const tampered = Buffer.from(enc);
  tampered[tampered.length - 1] ^= 0x01;
  assert.throws(() => decryptBuffer(tampered, pass));

  // Refuses writing backup inside repo / public / dist
  assert.throws(() =>
    execFileSync(process.execPath, ['scripts/backup-encrypted.mjs', 'export', '--out', path.join(ROOT, 'public')], {
      env: {
        ...process.env,
        BACKUP_SUPABASE_URL: 'https://kiossshtvsrdmlbtqtez.supabase.co',
        BACKUP_SERVICE_ROLE_KEY: 'dummy-key',
        BACKUP_PASSPHRASE: pass,
      },
      stdio: 'pipe',
    })
  );

  // Refuses restoring against production Supabase ref unconditionally
  assert.throws(() =>
    execFileSync(process.execPath, ['scripts/backup-encrypted.mjs', 'restore-staging', '--file', 'nonexistent.enc'], {
      env: {
        ...process.env,
        RESTORE_SUPABASE_URL: 'https://kkxhnsqtigeqgcbljniu.supabase.co',
        RESTORE_SERVICE_ROLE_KEY: 'dummy-key',
        BACKUP_PASSPHRASE: pass,
      },
      stdio: 'pipe',
    })
  );
});

test('Frontend enforces chunked bulk check-in, soft-delete helpers, typed REVOKE/LOCKDOWN confirmation, and OTP denial alerts', () => {
  const api = read('src/services/supabaseApi.ts');
  assert.ok(api.includes('const CHUNK_SIZE = 50;'));
  assert.ok(api.includes('export async function softDeleteTeamRegistrationInSupabase'));
  assert.ok(api.includes('export async function restoreTeamRegistrationInSupabase'));

  const am = read('src/components/organizer/AccessManager.tsx');
  assert.ok(am.includes("Type REVOKE to continue"));
  assert.ok(am.includes("lockdownPhrase.trim().toUpperCase() !== 'LOCKDOWN'"));
  assert.ok(am.includes("lockdownPhrase.trim().toUpperCase() !== 'UNLOCK'"));
  assert.ok(am.includes('Google Account 2-Step Verification'));

  const otpFn = read('supabase/functions/organizer-otp-exchange/index.ts');
  assert.ok(otpFn.includes(".from('security_alerts').insert("));
});
