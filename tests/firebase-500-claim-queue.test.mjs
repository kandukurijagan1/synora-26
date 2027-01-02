import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import esbuild from 'esbuild';

const readText = (rel) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

test('firebase-claim-role paces accounts:update, returns HTTP 429 with CORS-exposed Retry-After, and skips telemetry on overload', () => {
  const fn = readText('supabase/functions/firebase-claim-role/index.ts');
  assert.match(fn, /'Access-Control-Expose-Headers':\s*'Retry-After'/);
  assert.match(fn, /UPDATE_MIN_INTERVAL_MS\s*=\s*120/);
  assert.match(fn, /isIdentityToolkitQuotaError/);
  assert.match(fn, /QUOTA_EXCEEDED/);
  assert.match(fn, /reserveUpdateSlot\(\)/);
  assert.match(fn, /lastQuotaExceededAtMs\s*=\s*Date\.now\(\)/);
  assert.match(fn, /'Retry-After':\s*String\(retryAfterSec\)/);
  assert.match(fn, /,\s*429,\s*\{\s*'Retry-After'/);
  assert.match(fn, /code:\s*'RATE_LIMITED'/);
});

test('500 simultaneous first-time users drain cleanly under a strict 10 req/s accounts:update cap using real retry backoff', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'synora-claim-500-'));
  const burstOut = path.join(tmpDir, 'loginBurstManager.mjs');
  const fbOut = path.join(tmpDir, 'firebaseAuth.mjs');
  try {
    await esbuild.build({
      entryPoints: [path.resolve(process.cwd(), 'src/utils/loginBurstManager.ts')],
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      outfile: burstOut,
    });
    const burstMod = await import(pathToFileURL(burstOut).href);
    assert.equal(burstMod.classifyLoginError({ code: 'CLAIM_RATE_LIMITED', status: 429 }), 'permanent');

    // Bundle firebaseAuth.ts with empty stubs for browser Firebase SDK so Node can import parseClaimRetryDelayMs directly
    const stubPlugin = {
      name: 'stub-firebase',
      setup(build) {
        build.onResolve({ filter: /^(firebase\/|\.\.\/utils\/nativeApp|@capacitor-firebase\/)/ }, (args) => ({
          path: args.path,
          namespace: 'stub',
        }));
        build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
          contents: `
            export const initializeApp = () => ({});
            export const getApps = () => [];
            export const getAuth = () => ({});
            export class GoogleAuthProvider {}
            export const signInWithCredential = async () => ({});
            export const signInWithPopup = async () => ({});
            export const signInWithRedirect = async () => ({});
            export const signInWithCustomToken = async () => ({});
            export const getRedirectResult = async () => null;
            export const onIdTokenChanged = () => () => {};
            export const signOut = async () => {};
            export const isNativeAndroidApp = () => false;
            export const FirebaseAuthentication = {};
          `,
          loader: 'js',
        }));
      },
    };
    await esbuild.build({
      entryPoints: [path.resolve(process.cwd(), 'src/services/firebaseAuth.ts')],
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      plugins: [stubPlugin],
      define: {
        'import.meta.env': JSON.stringify({}),
      },
      outfile: fbOut,
    });
    const fbMod = await import(pathToFileURL(fbOut).href);

    // Deterministic seeded PRNG (Mulberry32) so test is 100% reproducible
    let seed = 20270102;
    const rng = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    // Discrete-event simulation of 500 brand-new users clicking Login at t = 0 ms
    // against a strict 10 req/s Google Identity Toolkit bucket (1 token per 100 ms, burst 10)
    // and firebase-claim-role pacing (1 slot per 120 ms, max queue 1,800 ms, spread Retry-After 6..48s).
    const TOTAL_USERS = 500;
    const MAX_ATTEMPTS = 10;
    let nextSlotMs = 0;
    let lastQuotaAtMs = -100_000;
    let tokens = 10;
    let lastRefillMs = 0;
    const events = [];
    for (let u = 0; u < TOTAL_USERS; u++) {
      events.push({ timeMs: 0, uid: u, attempt: 1 });
    }

    let succeeded = 0;
    let failed = 0;
    let total429s = 0;
    let quotaExceeded = 0;
    let maxCompletionMs = 0;
    const bucketHitsPerSec = new Map();

    // Min-time dequeue (500 users × <=10 attempts is tiny)
    while (events.length > 0) {
      let minIdx = 0;
      for (let i = 1; i < events.length; i++) {
        if (events[i].timeMs < events[minIdx].timeMs) minIdx = i;
      }
      const ev = events.splice(minIdx, 1)[0];
      const now = ev.timeMs;

      // Refill Google 10 req/s token bucket
      if (now > lastRefillMs) {
        tokens = Math.min(10, tokens + ((now - lastRefillMs) / 100));
        lastRefillMs = now;
      }

      const slot = Math.max(now, nextSlotMs);
      if (slot - now > 1800) {
        lastQuotaAtMs = now;
        total429s++;
        const retrySec = 6 + Math.floor(rng() * 43);
        if (ev.attempt < MAX_ATTEMPTS) {
          const delayMs = fbMod.parseClaimRetryDelayMs(String(retrySec), retrySec, ev.attempt, true, rng);
          events.push({ timeMs: now + delayMs, uid: ev.uid, attempt: ev.attempt + 1 });
        } else {
          failed++;
        }
        continue;
      }

      nextSlotMs = slot + 120;
      const execMs = slot;
      if (execMs > lastRefillMs) {
        tokens = Math.min(10, tokens + ((execMs - lastRefillMs) / 100));
        lastRefillMs = execMs;
      }

      const sec = Math.floor(execMs / 1000);
      bucketHitsPerSec.set(sec, (bucketHitsPerSec.get(sec) || 0) + 1);

      if (tokens < 1) {
        quotaExceeded++;
        lastQuotaAtMs = execMs;
        total429s++;
        const retrySec = 6 + Math.floor(rng() * 43);
        if (ev.attempt < MAX_ATTEMPTS) {
          const delayMs = fbMod.parseClaimRetryDelayMs(String(retrySec), retrySec, ev.attempt, true, rng);
          events.push({ timeMs: execMs + delayMs, uid: ev.uid, attempt: ev.attempt + 1 });
        } else {
          failed++;
        }
        continue;
      }

      tokens -= 1;
      succeeded++;
      if (execMs > maxCompletionMs) maxCompletionMs = execMs;
    }

    const peakReqPerSec = Math.max(...bucketHitsPerSec.values());
    assert.ok(peakReqPerSec <= 10, `Expected paced <=10 req/s hitting accounts:update, got ${peakReqPerSec}`);
    assert.equal(quotaExceeded, 0, `Expected 0 Google QUOTA_EXCEEDED errors with isolate pacing, got ${quotaExceeded}`);
    assert.ok(succeeded >= 499, `Expected >=499/500 automatic completions (got ${succeeded}/500, failed=${failed})`);
    assert.ok(failed <= 1, `Expected <=1 exhaustion (got ${failed})`);
    assert.ok(maxCompletionMs <= 160_000, `Expected completion within 160s (got ${Math.round(maxCompletionMs / 1000)}s)`);
    console.log(
      `[SIM-500] succeeded=${succeeded}/${TOTAL_USERS} failed=${failed} total429s=${total429s} quotaExceeded=${quotaExceeded} peakRps=${peakReqPerSec} maxCompletionSec=${(maxCompletionMs / 1000).toFixed(1)}s`
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TeamPortalView and PreEventOnboardingView wire live onClaimProgress and AbortSignal into Google sign-in', () => {
  const platform = readText('src/services/platformService.ts');
  const team = readText('src/components/team/TeamPortalView.tsx');
  const onboard = readText('src/components/team/PreEventOnboardingView.tsx');
  assert.match(platform, /signInWithFirebaseGoogle\(options\)/);
  assert.match(team, /onClaimProgress:/);
  assert.match(team, /signal:\s*abortCtrl\.signal/);
  assert.match(onboard, /onClaimProgress:/);
  assert.match(onboard, /signal:\s*abortCtrl\.signal/);
});

test('firebase-claim-role bot quota-shield blocks unregistered emails with 403 when registration is closed BEFORE consuming quota', () => {
  const fn = readText('supabase/functions/firebase-claim-role/index.ts');
  assert.match(fn, /isClosedEventUnknownAccount/);
  assert.match(fn, /registration_lock_mode === 'emergency_lock'/);
  assert.match(fn, /deleted_at=is\.null/);
  assert.match(fn, /code:\s*'UNREGISTERED_ACCOUNT'/);
  assert.match(fn, /,\s*403\s*\)/);
  // Must run BEFORE `await getGoogleAccessToken(sa)` and `reserveUpdateSlot()`
  const eligIdx = fn.indexOf('isClosedEventUnknownAccount(verified.email)');
  const tokenIdx = fn.indexOf('await getGoogleAccessToken(sa)');
  const slotIdx = fn.indexOf('reserveUpdateSlot()', eligIdx);
  assert.ok(eligIdx > 0 && eligIdx < tokenIdx && eligIdx < slotIdx, 'Bot guard must run before OAuth token & update slot');
});
