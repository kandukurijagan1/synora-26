import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

async function loadBrowserGuard() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'synora-browser-guard-'));
  const outfile = path.join(tmpDir, 'browserSecurityGuard.mjs');
  await build({
    entryPoints: [path.resolve(process.cwd(), 'src/utils/browserSecurityGuard.ts')],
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

test('browserSecurityGuard records, redacts, detects brute-force bursts, and exports formula-safe CSV', async () => {
  const bg = await loadBrowserGuard();
  bg.clearBrowserGuardEvents();

  // Redacts emails + JWTs + 6-digit OTP codes + SES tokens
  const entry = bg.recordGuardEvent({
    severity: 'warning',
    type: 'LOGIN_DENIED',
    actor: 'attacker@gmail.com',
    source: 'organizer-otp',
    detail: 'Bad OTP 123456 with eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.sig and SES-ABCDEFGHIJKLMNOPQRST',
  });
  assert.equal(entry.actor, 'at***@gmail.com');
  assert.doesNotMatch(entry.detail, /123456/);
  assert.doesNotMatch(entry.detail, /eyJhbGci/);
  assert.doesNotMatch(entry.detail, /SES-ABCDEF/);
  assert.match(entry.detail, /\[code\]/);
  assert.match(entry.detail, /\[redacted-jwt\]/);
  assert.match(entry.detail, /\[redacted-session\]/);

  // 4 more denials trigger BRUTE_FORCE_WARNING automatically
  for (let i = 0; i < 4; i++) {
    bg.recordGuardEvent({
      severity: 'warning',
      type: 'LOGIN_DENIED',
      actor: 'bot@example.com',
      source: 'test',
      detail: `Denied attempt ${i}`,
    });
  }
  const stats = bg.getBrowserGuardStats();
  assert.equal(stats.loginsDenied, 5);
  assert.equal(stats.bruteForceActive, true);
  assert.ok(bg.getBrowserGuardEvents().some((e) => e.type === 'BRUTE_FORCE_WARNING'));

  // Formula-injection neutralization in CSV export
  bg.recordGuardEvent({
    severity: 'info',
    type: 'LOGIN_SUCCESS',
    actor: 'user@example.com',
    source: 'firebase',
    detail: '=CMD|calc!A0',
  });
  const csv = bg.exportBrowserGuardCsv();
  assert.match(csv, /"'=CMD\|calc!A0"/);
});

test('browserSecurityGuard monitors fetch 401/403/429, CSP violations, storage injection, and unsafe redirects', async () => {
  const storageMap = new Map([['isAdmin', 'true']]);
  const eventTarget = new EventTarget();
  const prevWindow = globalThis.window;
  const prevDoc = globalThis.document;

  const fakeWindow = {
    isSecureContext: true,
    location: {
      origin: 'https://synorahackathon.netlify.app',
      hostname: 'synorahackathon.netlify.app',
      search: '?next=//evil.example.com',
    },
    localStorage: {
      get length() {
        return storageMap.size;
      },
      key(i) {
        return Array.from(storageMap.keys())[i] ?? null;
      },
      getItem(k) {
        return storageMap.get(k) ?? null;
      },
      setItem(k, v) {
        storageMap.set(k, String(v));
      },
      removeItem(k) {
        storageMap.delete(k);
      },
    },
    addEventListener: eventTarget.addEventListener.bind(eventTarget),
    removeEventListener: eventTarget.removeEventListener.bind(eventTarget),
    fetch: async () => new Response('Forbidden', { status: 403 }),
  };

  const fakeDoc = new EventTarget();
  globalThis.window = fakeWindow;
  globalThis.document = fakeDoc;

  try {
    const bg = await loadBrowserGuard();
    bg.clearBrowserGuardEvents();
    bg.startBrowserSecurityGuard();

    // Scrubbed injected isAdmin flag & flagged unsafe redirect param on boot
    assert.equal(storageMap.has('isAdmin'), false);
    const bootTypes = bg.getBrowserGuardEvents().map((e) => e.type);
    assert.ok(bootTypes.includes('STORAGE_TAMPER_BLOCKED'));
    assert.ok(bootTypes.includes('UNSAFE_REDIRECT_BLOCKED'));
    assert.ok(bootTypes.includes('GUARD_STARTED'));

    // Passive fetch observer logs HTTP 403 pathname without query strings
    await fakeWindow.fetch('https://kkxhnsqtigeqgcbljniu.supabase.co/functions/v1/send-certificate-email?secret=hide');
    const httpEvt = bg.getBrowserGuardEvents().find((e) => e.type === 'HTTP_FORBIDDEN');
    assert.ok(httpEvt);
    assert.match(httpEvt.detail, /\/functions\/v1\/send-certificate-email/);
    assert.doesNotMatch(httpEvt.detail, /secret=hide/);

    // Native CSP violation capture
    const cspEvt = new Event('securitypolicyviolation');
    Object.assign(cspEvt, {
      violatedDirective: 'script-src',
      blockedURI: 'https://evil.example.com/payload.js',
    });
    fakeDoc.dispatchEvent(cspEvt);
    assert.ok(bg.getBrowserGuardEvents().some((e) => e.type === 'CSP_VIOLATION'));

    bg.stopBrowserSecurityGuard();
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDoc;
  }
});
