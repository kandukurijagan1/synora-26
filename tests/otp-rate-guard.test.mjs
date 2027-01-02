import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

async function loadSecurityHelpers() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'synora-otp-guard-'));
  const outfile = path.join(tmpDir, 'security.mjs');
  await build({
    entryPoints: [path.resolve(process.cwd(), 'src/utils/security.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile,
    plugins: [
      {
        name: 'stub-supabase-client',
        setup(b) {
          b.onResolve({ filter: /services\/supabaseClient/ }, () => ({
            path: 'stub-sb',
            namespace: 'stub',
          }));
          b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
            contents: 'export const supabase = null; export const isSupabaseConfigured = false; export const activeAuthProvider = "supabase";',
            loader: 'js',
          }));
        },
      },
    ],
    logLevel: 'silent',
  });
  try {
    return await import(`${pathToFileURL(outfile).href}?v=${Date.now()}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

test('client OTP guard enforces max 2 OTPs/minute and hides Mail OTP immediately on 6th request (>5 in 15m)', async () => {
  const map = new Map();
  const prevLS = globalThis.localStorage;
  globalThis.localStorage = {
    get length() { return map.size; },
    key(i) { return Array.from(map.keys())[i] ?? null; },
    getItem(k) { return map.get(k) ?? null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
  };

  try {
    const sec = await loadSecurityHelpers();
    sec.resetOtpGuardForTests();
    const t0 = 1_700_000_000_000;

    // 1st & 2nd requests within 60s allowed
    assert.equal(sec.recordOtpRequestAttempt(t0).allowed, true);
    const after2 = sec.recordOtpRequestAttempt(t0 + 5_000);
    assert.equal(after2.sentLastMinute, 2);
    assert.equal(after2.allowed, false);
    assert.equal(after2.hidden, false);
    assert.equal(after2.reason, 'per_minute');
    assert.ok(after2.remainingSeconds >= 50);

    // 3rd attempt inside the same minute is blocked by per-minute rule (does NOT lock)
    const blocked3 = sec.recordOtpRequestAttempt(t0 + 10_000);
    assert.equal(blocked3.reason, 'per_minute');
    assert.equal(blocked3.hidden, false);
    assert.equal(blocked3.sentLast15m, 2);

    // After 61s, request #3 slides in (request #2 at t0+5s is still inside 60s window);
    // request #4 is allowed once t0+5s exits the 60s window (at t0+66s).
    assert.equal(sec.recordOtpRequestAttempt(t0 + 61_000).sentLast15m, 3);
    assert.equal(sec.recordOtpRequestAttempt(t0 + 66_000).sentLast15m, 4);

    // After another 61s, request #5 allowed
    assert.equal(sec.recordOtpRequestAttempt(t0 + 130_000).sentLast15m, 5);

    // 6th request (>5 in 15m) instantly hides Mail OTP for 15 minutes
    const locked6 = sec.recordOtpRequestAttempt(t0 + 200_000);
    assert.equal(locked6.hidden, true);
    assert.equal(locked6.reason, 'locked');
    assert.equal(locked6.allowed, false);
    assert.ok(locked6.remainingSeconds >= 890);

    // After 15m + 1s, Mail OTP unlocks automatically
    const unlocked = sec.getOtpGuardStatus(t0 + 200_000 + 15 * 60 * 1000 + 1_000);
    assert.equal(unlocked.hidden, false);
    assert.equal(unlocked.allowed, true);
  } finally {
    globalThis.localStorage = prevLS;
  }
});

test('Code.gs enforces server-side 2/min and >5 otp_locked, and OrganizerPortal hides OTP tab & form', () => {
  const gs = fs.readFileSync(path.resolve(process.cwd(), 'google-apps-script/Code.gs'), 'utf8');
  assert.match(gs, /recent1m\.length >= 2/);
  assert.match(gs, /recent15m\.length >= 5/);
  assert.match(gs, /status:\s*"otp_locked"/);
  assert.match(gs, /otp_lock_/);

  const portal = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/organizer/OrganizerPortal.tsx'),
    'utf8'
  );
  assert.match(portal, /\{!otpGuard\.hidden && \(/);
  assert.match(portal, /loginMode === 'otp' && !otpGuard\.hidden/);
  assert.match(portal, /Email OTP is temporarily hidden/);
});
