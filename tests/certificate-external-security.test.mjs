import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const read = (rel) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

test('Migration 048 hardens certificate issuance, locks email_dispatch_log, and requires verified payment for external exception', () => {
  const sql = read('supabase/migrations/048_certificate_security_and_external_rule.sql');

  // Immutable email dispatch log
  assert.match(sql, /trg_email_dispatch_log_no_tamper/);
  assert.match(sql, /trg_email_dispatch_log_no_truncate/);

  // Strict RBAC + lockdown + soft-delete + feedback gate
  assert.match(sql, /public\.auth_has_role\(array\['admin', 'verifier'\]\)/);
  assert.match(sql, /public\.is_security_lockdown_active\(\)/);
  assert.match(sql, /v_team\.deleted_at is not null/);
  assert.match(sql, /'FEEDBACK_REQUIRED'/);
  assert.match(sql, /revoke all on function public\.issue_team_certificate\(text, boolean\) from public, anon;/i);

  // External exception strictly requires verified payment + fee > 0 + non-empty txn_id + check-in
  assert.match(sql, /payment_status, 'pending'\)\) = 'verified'/);
  assert.match(sql, /coalesce\(v_team\.total_fee, 0\) > 0/);
  assert.match(sql, /nullif\(pg_catalog\.btrim\(coalesce\(v_team\.txn_id, ''\)\), ''\) is not null/);
  assert.match(sql, /'CERT_ISSUED_EXT_PAID'/);
});

test('send-certificate-email rejects deleted teams, enforces lockdown + rate limit, and keeps email body clean', () => {
  const fn = read('supabase/functions/send-certificate-email/index.ts');
  assert.match(fn, /if \(teamRow\.deleted_at\)/);
  assert.match(fn, /SECURITY_LOCKDOWN/);
  assert.match(fn, /checkPersistentLimit\(adminClient,\s*'cert_mail_actor'/);
  assert.match(fn, /unauthorized_cert_override/);
  assert.match(fn, /isExternalPaidEligible/);
  assert.match(fn, /'ext_paid'/);

  // Participant-facing email body MUST NOT mention the internal external payment exception
  const emailSection = fn.slice(fn.indexOf('const subject ='), fn.indexOf('let provider ='));
  assert.doesNotMatch(emailSection, /external.*paid|without.*round|ext_paid|exception/i);
});

test('external-paid exception stays strictly inside Organizer Desk and never grants winner ranks', () => {
  const hub = read('src/components/organizer/CertificateHub.tsx');
  assert.match(hub, /isExternalPaidEligible/);
  assert.match(hub, /EXT · PAID/);
  // Winner rank calculation strictly requires checkedIn && problemStatementLocked
  assert.match(hub, /teams\.filter\(\(t\) => Boolean\(t\.checkedIn && t\.problemStatementLocked\)\)/);

  // Participant & public components must NEVER mention the internal rule
  for (const rel of [
    'src/components/team/TeamPortalView.tsx',
    'src/components/home/Hero.tsx',
    'src/components/home/RegistrationSection.tsx',
    'src/components/pass/DigitalPassView.tsx',
  ]) {
    if (!fs.existsSync(path.resolve(process.cwd(), rel))) continue;
    const src = read(rel);
    assert.doesNotMatch(src, /isExternalPaidEligible|EXT · PAID|without completing all rounds/i, `${rel} leaked internal rule`);
  }

  // Server-issued certificates must unlock download in Team Portal (subject to feedback gate)
  const teamPortal = read('src/components/team/TeamPortalView.tsx');
  assert.match(teamPortal, /const certsReleased = Boolean\(\s*storageTick >= 0 &&\s*ticket &&\s*ticket\.certificateStatus === 'issued' &&\s*feedbackGateSatisfied/s);
  assert.match(teamPortal, /if \(!ticket \|\| !certsReleased\) return;/);

  // getTeamParticipants merges members + memberDetails with case-insensitive dedupe
  const gen = read('src/utils/certificateGenerator.ts');
  assert.match(gen, /team\.memberDetails/);
  assert.match(gen, /const key = name\.toLowerCase\(\);/);
});
