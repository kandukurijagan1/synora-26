import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const read = (p) => fs.readFileSync(path.join(process.cwd(), p), 'utf8');

test('Migration 041 locks down auth_onboarding_status and enforces server-verified RPCs', () => {
  const sql = read('supabase/migrations/041_firebase_onboarding_readiness.sql');
  const rollback = read('supabase/rollbacks/041_rollback.sql');

  // Table protected by RLS and revoked from public/anon/authenticated
  assert.match(sql, /alter table public\.auth_onboarding_status enable row level security/i);
  assert.match(sql, /revoke all on table public\.auth_onboarding_status from public, anon, authenticated/i);
  assert.match(sql, /grant all on table public\.auth_onboarding_status to service_role/i);

  // Server writer restricted strictly to service_role and never regresses completed -> failed
  assert.match(sql, /revoke execute on function public\.record_auth_onboarding_server\(text, text, text, text, text\) from public, anon, authenticated/i);
  assert.match(sql, /grant execute on function public\.record_auth_onboarding_server\(text, text, text, text, text\) to service_role/i);
  assert.match(sql, /auth_onboarding_status\.status = 'completed' and excluded\.status = 'failed'/i);

  // Self-verification RPC checks verified email + does NOT gate on team_portal_enabled or checked_in
  assert.match(sql, /create or replace function public\.confirm_my_auth_onboarding\(\)/i);
  assert.match(sql, /public\.auth_email_is_verified\(\)/i);
  assert.doesNotMatch(sql.split('confirm_my_auth_onboarding')[1].split('get_auth_onboarding_readiness')[0], /team_portal_enabled/i);
  assert.doesNotMatch(sql.split('confirm_my_auth_onboarding')[1].split('get_auth_onboarding_readiness')[0], /if not coalesce\(v_team\.checked_in/i);
  assert.match(sql, /revoke execute on function public\.confirm_my_auth_onboarding\(\) from public, anon/i);

  // Admin readiness RPC requires admin or coordinator role
  assert.match(sql, /public\.auth_has_role\(array\['admin'::text, 'coordinator'::text\]\)/i);
  assert.match(sql, /revoke execute on function public\.get_auth_onboarding_readiness\(text, text, integer, integer\) from public, anon/i);

  // Complete rollback drops all 3 RPCs and table
  assert.match(rollback, /drop function if exists public\.get_auth_onboarding_readiness/i);
  assert.match(rollback, /drop function if exists public\.confirm_my_auth_onboarding/i);
  assert.match(rollback, /drop function if exists public\.record_auth_onboarding_server/i);
  assert.match(rollback, /drop table if exists public\.auth_onboarding_status/i);
});

test('firebase-claim-role records onboarding telemetry best-effort and preserves idempotent fast path', () => {
  const fn = read('supabase/functions/firebase-claim-role/index.ts');

  // Idempotent hot path skips Google Identity Toolkit & DB writes when claim is already present
  assert.match(fn, /if \(verified\.claims\?\.role === 'authenticated'\)\s*\{\s*return respond\(\{ ok: true, alreadyAssigned: true \}, 200\);/s);

  // Telemetry uses service-role RPC, AbortController timeout, and never throws out
  assert.match(fn, /\/rest\/v1\/rpc\/record_auth_onboarding_server/);
  assert.match(fn, /ctrl\.abort\(\)/);
  assert.match(fn, /recordOnboardingTelemetry\(verified\.email, uid, 'completed', null\)/);
  assert.match(fn, /recordOnboardingTelemetry\(verified\.email, uid, 'failed'/);
});

test('Pre-event onboarding UI and Organizer Auth Readiness dashboard are wired independently', () => {
  const app = read('src/App.tsx');
  const teamView = read('src/components/team/TeamPortalView.tsx');
  const orgPortal = read('src/components/organizer/OrganizerPortal.tsx');
  const onboardView = read('src/components/team/PreEventOnboardingView.tsx');
  const readinessPanel = read('src/components/organizer/AuthReadinessPanel.tsx');

  // Independent route `#onboard`
  assert.match(app, /'onboard'/);
  assert.match(app, /hash\.startsWith\('#onboard'\)/);
  assert.match(app, /PreEventOnboardingView/);

  // Accessible even while Team Portal is closed
  assert.match(teamView, /Verify Leader Login for Event Day/);
  assert.match(onboardView, /confirmMyAuthOnboarding/);
  assert.doesNotMatch(onboardView, /teamPortalEnabled/);

  // Organizer Desk tab + PS slot < 500 warning
  assert.match(orgPortal, /activeTab === 'auth_readiness'/);
  assert.match(orgPortal, /AuthReadinessPanel/);
  assert.match(readinessPanel, /fetchAuthOnboardingReadiness/);
  assert.match(readinessPanel, /psSlots < 500/);
});
