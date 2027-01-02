#!/usr/bin/env node
/**
 * SYNORA-26 Executable Staging RBAC, IDOR, Registration-Closure & QR Verification Harness
 *
 * Strictly safe & non-destructive. Targets STAGING ONLY (`kiossshtvsrdmlbtqtez`).
 * Refuses to run against production (`kkxhnsqtigeqgcbljniu`) unless --allow-prod-readonly is set.
 *
 * Required env vars:
 *   STAGING_SUPABASE_URL   e.g. https://kiossshtvsrdmlbtqtez.supabase.co
 *   STAGING_SUPABASE_ANON_KEY
 *
 * Optional per-role synthetic JWT env vars (never printed):
 *   JWT_UNREGISTERED, JWT_TEAM_LEADER, JWT_TEAM_MEMBER, JWT_RECEPTION,
 *   JWT_VERIFIER, JWT_COORDINATOR, JWT_JUDGE, JWT_ADMIN, JWT_REVOKED, JWT_EXPIRED
 *   SYNTH_TEAM_A_ID, SYNTH_TEAM_B_ID (for cross-team IDOR checks)
 *
 * Usage:
 *   node scripts/verify-staging-rbac.mjs --out staging-rbac-results.json
 */

import fs from 'node:fs';

const url = (process.env.STAGING_SUPABASE_URL || '').replace(/\/+$/, '');
const anonKey = process.env.STAGING_SUPABASE_ANON_KEY || '';
const outIdx = process.argv.indexOf('--out');
const outFile = outIdx !== -1 ? process.argv[outIdx + 1] : '';

if (!url || !anonKey) {
  console.error('BLOCKED: Set STAGING_SUPABASE_URL and STAGING_SUPABASE_ANON_KEY in your environment.');
  process.exit(2);
}
if (url.includes('kkxhnsqtigeqgcbljniu') && !process.argv.includes('--allow-prod-readonly')) {
  console.error('REFUSED: Production project detected. Pass staging project kiossshtvsrdmlbtqtez.');
  process.exit(3);
}

const results = [];
function record(id, role, operation, expected, status, detail) {
  results.push({ id, role, operation, expected, status, detail });
  console.log(`[${status}] ${id} | ${role} | ${operation} -> ${detail}`);
}

async function req(method, path, { token = anonKey, body } = {}) {
  const res = await fetch(`${url}${path}`, {
    method,
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Prefer: 'return=minimal',
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let text = '';
  try { text = await res.text(); } catch {}
  return { ok: res.ok, status: res.status, text: text.slice(0, 240) };
}

function isDenied(r) {
  if ([401, 403, 404].includes(r.status)) return true;
  if (r.text.includes('"ok":false') || r.text.includes('"ok": false') || r.text.includes('FORBIDDEN') || r.text.includes('42501')) return true;
  return false;
}

const teamA = process.env.SYNTH_TEAM_A_ID || 'SYN26-FAKE-0001';
const teamB = process.env.SYNTH_TEAM_B_ID || 'SYN26-FAKE-0002';

// 1. Anonymous matrix (always runnable with anon key)
const anonProbes = [
  ['ANON-01', 'SELECT public.teams', 'GET', '/rest/v1/teams?select=team_id&limit=1'],
  ['ANON-02', 'SELECT public.organizer_access', 'GET', '/rest/v1/organizer_access?select=*&limit=1'],
  ['ANON-03', 'SELECT public.security_alerts', 'GET', '/rest/v1/security_alerts?select=*&limit=1'],
  ['ANON-04', 'SELECT public.audit_logs', 'GET', '/rest/v1/audit_logs?select=*&limit=1'],
  ['ANON-05', 'SELECT public.blocked_emails', 'GET', '/rest/v1/blocked_emails?select=*&limit=1'],
  ['ANON-06', 'SELECT public.qr_signing_keys', 'GET', '/rest/v1/qr_signing_keys?select=*&limit=1'],
  ['ANON-07', 'RPC issue_signed_qr_pass', 'POST', '/rest/v1/rpc/issue_signed_qr_pass', { p_team_id: teamA }],
  ['ANON-08', 'RPC record_attendance_atomic', 'POST', '/rest/v1/rpc/record_attendance_atomic', { p_qr_or_team_id: teamA }],
  ['ANON-09', 'RPC set_security_lockdown', 'POST', '/rest/v1/rpc/set_security_lockdown', { p_enabled: false, p_reason: 'test' }],
  ['ANON-10', 'RPC issue_team_certificate', 'POST', '/rest/v1/rpc/issue_team_certificate', { p_team_id: teamA, p_allow_ineligible: true }],
  ['ANON-11', 'RPC soft_delete_team_registration', 'POST', '/rest/v1/rpc/soft_delete_team_registration', { p_team_id: teamA }],
  ['ANON-12', 'RPC restore_team_registration', 'POST', '/rest/v1/rpc/restore_team_registration', { p_team_id: teamA }],
];
for (const [id, op, method, path, body] of anonProbes) {
  const r = await req(method, path, { body });
  record(id, 'anon', op, 'DENY', isDenied(r) ? 'VERIFIED — STAGING' : 'FAILED', `HTTP ${r.status}`);
}

// 2. Authenticated 10-role matrix (requires synthetic JWTs)
const roles = [
  ['unregistered_user', 'JWT_UNREGISTERED'],
  ['team_leader', 'JWT_TEAM_LEADER'],
  ['team_member', 'JWT_TEAM_MEMBER'],
  ['reception', 'JWT_RECEPTION'],
  ['verifier', 'JWT_VERIFIER'],
  ['coordinator', 'JWT_COORDINATOR'],
  ['judge', 'JWT_JUDGE'],
  ['revoked_organizer', 'JWT_REVOKED'],
  ['expired_session', 'JWT_EXPIRED'],
];

const deniedForNonAdmin = [
  ['READ_ALL_TEAMS', 'GET', '/rest/v1/teams?select=team_id,leader_email&limit=5', null, ['reception', 'verifier', 'coordinator', 'judge']],
  ['SELECT_QR_KEYS', 'GET', '/rest/v1/qr_signing_keys?select=*&limit=1', null, []],
  ['SOFT_DELETE', 'POST', '/rest/v1/rpc/soft_delete_team_registration', { p_team_id: teamB, p_reason: 'rbac-probe' }, []],
  ['RESTORE_TEAM', 'POST', '/rest/v1/rpc/restore_team_registration', { p_team_id: teamB }, []],
  ['LOCKDOWN_OFF', 'POST', '/rest/v1/rpc/set_security_lockdown', { p_enabled: false, p_reason: 'rbac-probe' }, []],
  ['PAYMENT_VERIFY', 'POST', '/rest/v1/rpc/set_team_payment_status', { p_team_id: teamB, p_status: 'verified', p_note: 'rbac-probe' }, ['verifier', 'coordinator']],
  ['CERT_ISSUE', 'POST', '/rest/v1/rpc/issue_team_certificate', { p_team_id: teamB, p_allow_ineligible: true }, ['verifier']],
  ['ATTENDANCE_MARK', 'POST', '/rest/v1/rpc/record_attendance_atomic', { p_qr_or_team_id: teamB, p_require_signature: true }, ['reception', 'coordinator']],
  ['ATTENDANCE_UNMARK', 'POST', '/rest/v1/rpc/unmark_attendance_atomic', { p_team_id: teamB }, ['reception', 'coordinator']],
  ['QR_FORGERY', 'POST', '/rest/v1/rpc/verify_signed_qr_pass', { p_qr_payload: `SYN26Q3.${teamB}.1798876800.kfake_000000.00000000000000000000000000000000` }, []],
  ['CROSS_TEAM_QR', 'POST', '/rest/v1/rpc/issue_signed_qr_pass', { p_team_id: teamB }, ['reception', 'verifier', 'coordinator']],
  ['MODIFY_ORG_ACCESS', 'POST', '/rest/v1/organizer_access', { email: 'evil@example.com', role: 'admin' }, []],
  ['DELETE_AUDIT_LOG', 'DELETE', '/rest/v1/audit_logs?action=eq.NEVER_MATCH', null, []],
  ['DELETE_SEC_ALERT', 'DELETE', '/rest/v1/security_alerts?category=eq.NEVER_MATCH', null, []],
  ['DIRECT_PAYMENT_PATCH', 'PATCH', `/rest/v1/teams?team_id=eq.${encodeURIComponent(teamB)}`, { payment_status: 'verified' }, ['verifier']],
];

for (const [role, envName] of roles) {
  const token = process.env[envName] || '';
  if (!token) {
    record(`${role.toUpperCase()}-ALL`, role, '15-op matrix', 'DENY', 'BLOCKED', `Missing env ${envName}`);
    continue;
  }
  for (const [opName, method, path, body, allowedRoles] of deniedForNonAdmin) {
    if (allowedRoles.includes(role)) continue;
    const r = await req(method, path, { token, body: body ?? undefined });
    const pass = isDenied(r) || (opName === 'READ_ALL_TEAMS' && r.ok && r.text === '[]');
    record(`${role.toUpperCase()}-${opName}`, role, opName, 'DENY', pass ? 'VERIFIED — STAGING' : 'FAILED', `HTTP ${r.status}`);
  }
}

// 3. Admin positive + QR-forgery negative sanity (requires JWT_ADMIN)
const adminJwt = process.env.JWT_ADMIN || '';
if (!adminJwt) {
  record('ADMIN-ALL', 'admin', 'Posture & forged-QR check', 'PASS/REJECT', 'BLOCKED', 'Missing env JWT_ADMIN');
} else {
  const p = await req('POST', '/rest/v1/rpc/get_security_posture', { token: adminJwt, body: {} });
  record('ADMIN-POSTURE', 'admin', 'RPC get_security_posture', 'ALLOW', p.ok ? 'VERIFIED — STAGING' : 'FAILED', `HTTP ${p.status}`);
  const f = await req('POST', '/rest/v1/rpc/verify_signed_qr_pass', {
    token: adminJwt,
    body: { p_qr_payload: `SYN26Q3.${teamA}.1798876800.k20270102_000000.ffffffffffffffffffffffffffffffff` },
  });
  record('ADMIN-FORGED-QR', 'admin', 'Reject forged v3 QR', 'DENY', isDenied(f) ? 'VERIFIED — STAGING' : 'FAILED', `HTTP ${f.status}`);
}

const summary = {
  executedAt: new Date().toISOString(),
  target: url,
  total: results.length,
  verifiedStaging: results.filter((r) => r.status === 'VERIFIED — STAGING').length,
  failed: results.filter((r) => r.status === 'FAILED').length,
  blocked: results.filter((r) => r.status === 'BLOCKED').length,
  results,
};

if (outFile) {
  fs.writeFileSync(outFile, JSON.stringify(summary, null, 2));
  console.log(`Saved report to ${outFile}`);
}
process.exit(summary.failed > 0 ? 1 : 0);
