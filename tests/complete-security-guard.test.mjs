import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { build } from 'esbuild';

async function loadClientGuard() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'synora-guard-test-'));
  const outfile = path.join(tmpDir, 'securityGuard.mjs');
  await build({
    entryPoints: [path.resolve(process.cwd(), 'src/utils/securityGuard.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile,
    logLevel: 'silent',
  });
  try {
    return await import(`${pathToFileURL(outfile).href}?v=${Date.now()}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

test('client securityGuard neutralizes malicious URLs, CSV formulas, open redirects, floods, and injected keys', async () => {
  const g = await loadClientGuard();

  // Safe URL validation
  assert.equal(g.sanitizeExternalUrl('https://github.com/org/repo'), 'https://github.com/org/repo');
  assert.equal(g.sanitizeExternalUrl('http://localhost:5173/test'), 'http://localhost:5173/test');
  assert.equal(g.sanitizeExternalUrl('javascript:alert(1)'), null);
  assert.equal(g.sanitizeExternalUrl('data:text/html,<script>alert(1)</script>'), null);
  assert.equal(g.sanitizeExternalUrl('vbscript:msgbox(1)'), null);
  assert.equal(g.sanitizeExternalUrl('http://evil.example.com/phish'), null);
  assert.equal(g.sanitizeExternalUrl('https://user:pass@github.com/repo'), null);

  // CSV formula neutralization
  assert.equal(g.sanitizeCsvCell('=CMD|\' /C calc\'!A0'), '"\'=CMD|\' /C calc\'!A0"');
  assert.equal(g.sanitizeCsvCell('+1+1'), '"\'+1+1"');
  assert.equal(g.sanitizeCsvCell('@SUM(A1)'), '"\'@SUM(A1)"');
  assert.equal(g.sanitizeCsvCell('-5'), '"\'-5"');
  assert.equal(g.sanitizeCsvCell('Team "Alpha"'), '"Team ""Alpha"""');

  // Open redirect protection
  assert.equal(g.isSafeInternalRedirect('/organizer'), true);
  assert.equal(g.isSafeInternalRedirect('/team?tab=pass'), true);
  assert.equal(g.isSafeInternalRedirect('//evil.example.com'), false);
  assert.equal(g.isSafeInternalRedirect('https://evil.example.com'), false);
  assert.equal(g.isSafeInternalRedirect('/\\evil'), false);

  // Client-side burst rate limiter
  g.resetSensitiveActionRates();
  assert.equal(g.checkSensitiveActionRate('submit', 2, 1000, 1000).allowed, true);
  assert.equal(g.checkSensitiveActionRate('submit', 2, 1000, 1100).allowed, true);
  const blocked = g.checkSensitiveActionRate('submit', 2, 1000, 1200);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterMs > 0);
  assert.equal(g.checkSensitiveActionRate('submit', 2, 1000, 2100).allowed, true);

  // Storage privilege-injection scrubber keeps legitimate keys intact
  const fakeMap = new Map([
    ['isAdmin', 'true'],
    ['synora_admin_override', '1'],
    ['role', 'superadmin'],
    ['synora_organizer_sec_token_v2', 'legit-slot'],
  ]);
  const fakeStorage = {
    get length() {
      return fakeMap.size;
    },
    key(i) {
      return Array.from(fakeMap.keys())[i] ?? null;
    },
    removeItem(k) {
      fakeMap.delete(k);
    },
  };
  const removed = g.scrubInjectedPrivilegedStorageKeys(fakeStorage);
  assert.deepEqual(removed.sort(), ['isAdmin', 'role', 'synora_admin_override']);
  assert.equal(fakeMap.has('synora_organizer_sec_token_v2'), true);
});

test('all 7 Edge Functions integrate shared securityGuard, hardened headers, and alert hooks', () => {
  const shared = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase/functions/_shared/securityGuard.ts'),
    'utf8'
  );
  assert.match(shared, /X-Content-Type-Options.*nosniff/);
  assert.match(shared, /Cache-Control.*no-store/);
  assert.match(shared, /X-Frame-Options.*DENY/);
  assert.match(shared, /consume_rate_limit/);
  assert.match(shared, /\[redacted-jwt\]/);
  assert.match(shared, /\[redacted-session\]/);
  assert.match(shared, /\[redacted-bot-token\]/);

  const functions = [
    'admin-comms',
    'firebase-claim-role',
    'organizer-otp-exchange',
    'send-certificate-email',
    'sync-worker',
    'telegram-security-guard',
    'upload-registration-doc',
  ];
  for (const fn of functions) {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), `supabase/functions/${fn}/index.ts`),
      'utf8'
    );
    assert.match(src, /\.\.\/_shared\/securityGuard\.ts/, `${fn} must import _shared/securityGuard.ts`);
    assert.match(src, /guardJsonResponse/, `${fn} must use guardJsonResponse`);
    if (fn !== 'telegram-security-guard') {
      assert.match(src, /recordSecurityAlert/, `${fn} must emit security_alerts`);
    }
  }

  // otp exchange specifically must enforce bounded JSON + persistent rate limiting
  const otpSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase/functions/organizer-otp-exchange/index.ts'),
    'utf8'
  );
  assert.match(otpSrc, /readBoundedJson/);
  assert.match(otpSrc, /checkPersistentLimit\(adminClient,\s*'otp_ex_ip'/);
  assert.match(otpSrc, /checkPersistentLimit\(adminClient,\s*'otp_ex_tok'/);

  // telegram guard must use distinct icon for high severity
  const tgSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase/functions/telegram-security-guard/index.ts'),
    'utf8'
  );
  assert.match(tgSrc, /severity === 'high'/);
});

test('static security guard check script passes cleanly', () => {
  const out = execFileSync(process.execPath, ['scripts/security-guard-check.mjs'], {
    cwd: process.cwd(),
    encoding: 'utf8',
  });
  assert.match(out, /SYNORA Security Guard Check PASSED/);
});

test('Migration 046, CI security gate, cross-tab logout sync, and headers are wired', () => {
  const m046 = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/046_live_security_posture_and_tamper_guards.sql'),
    'utf8'
  );
  assert.match(m046, /trg_no_truncate_audit_logs/);
  assert.match(m046, /public\.get_security_posture\(\)/);
  assert.match(m046, /public\.auth_has_role\(array\['admin'\]\)/);
  assert.match(m046, /revoke all on function public\.get_security_posture\(\) from public, anon;/i);

  const ci = fs.readFileSync(
    path.resolve(process.cwd(), '.github/workflows/static.yml'),
    'utf8'
  );
  assert.match(ci, /npm run typecheck/);
  assert.match(ci, /npm run security:check/);
  assert.match(ci, /npm test/);
  assert.match(ci, /npm audit --omit=dev --audit-level=high/);

  const netlify = fs.readFileSync(path.resolve(process.cwd(), 'netlify.toml'), 'utf8');
  assert.match(netlify, /X-Permitted-Cross-Domain-Policies = "none"/);
  assert.match(netlify, /Cross-Origin-Resource-Policy = "same-origin"/);
  assert.match(netlify, /Cross-Origin-Resource-Policy = "cross-origin"/);

  const portal = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/organizer/OrganizerPortal.tsx'),
    'utf8'
  );
  assert.match(portal, /installCrossTabSessionGuard/);
  assert.match(portal, /broadcastSessionInvalidation\('organizer_logout'\)/);
  assert.match(portal, /broadcastSessionInvalidation\('desk_locked'\)/);

  const verifier = fs.readFileSync(
    path.resolve(process.cwd(), 'scripts/verify-security-posture.sql'),
    'utf8'
  );
  assert.match(verifier, /tables_missing_rls/);
  assert.match(verifier, /anon_table_write_grants/);
});
