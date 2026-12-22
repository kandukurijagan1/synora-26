import fs from 'node:fs';
import path from 'node:path';

// Controlled Ramp-Up Concurrency Load Test (Staging Only!)
//
// Safety:
//   - Defaults strictly to `.env.staging` / STAGING_SUPABASE_URL + STAGING_SUPABASE_KEY.
//   - REFUSES to target the production URL from `.env` (`VITE_SUPABASE_URL`) unless
//     `ALLOW_PROD_READONLY_PROBE=true` is explicitly provided.
//   - Uses gradual ramp-up waves, bounded in-flight concurrency, and cooldown pauses.
//   - Validates JSON application payloads (not just HTTP status codes).
//
// Usage:
//   node scripts/load-test-500.mjs
//   STAGING_SUPABASE_URL=https://... STAGING_SUPABASE_KEY=... LOAD_TIERS=100,250,500 node scripts/load-test-500.mjs

function loadEnvFile(filename) {
  const envPath = path.resolve(process.cwd(), filename);
  const out = {};
  if (!fs.existsSync(envPath)) return out;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
  return out;
}

const prodEnv = loadEnvFile('.env');
const stagingEnv = loadEnvFile('.env.staging');

const SUPABASE_URL =
  process.env.STAGING_SUPABASE_URL ||
  stagingEnv.STAGING_SUPABASE_URL ||
  '';
const SUPABASE_KEY =
  process.env.STAGING_SUPABASE_KEY ||
  stagingEnv.STAGING_SUPABASE_KEY ||
  '';

const TIMEOUT_MS = Number(process.env.LOAD_TIMEOUT_MS || stagingEnv.LOAD_TIMEOUT_MS || 10000);
const MAX_INFLIGHT = Number(process.env.MAX_INFLIGHT || stagingEnv.MAX_INFLIGHT || 50);
const RAMP_STEP_MS = Number(process.env.RAMP_STEP_MS || stagingEnv.RAMP_STEP_MS || 250);
const TIER_COOLDOWN_MS = Number(process.env.TIER_COOLDOWN_MS || stagingEnv.TIER_COOLDOWN_MS || 2500);
const TIERS = (process.env.LOAD_TIERS || stagingEnv.LOAD_TIERS || '100,250,500')
  .split(',')
  .map((s) => Number(s.trim()))
  .filter((n) => Number.isFinite(n) && n > 0);

if (!SUPABASE_URL || !SUPABASE_KEY) {
  console.error(
    'BLOCKED: Missing STAGING_SUPABASE_URL or STAGING_SUPABASE_KEY.\n' +
    'Copy `.env.staging.example` to `.env.staging` and configure an ISOLATED staging Supabase project.\n' +
    'Refusing to fall back to production `.env` credentials.'
  );
  process.exit(1);
}

const prodUrl = (prodEnv.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '').toLowerCase();
const targetUrl = SUPABASE_URL.trim().replace(/\/+$/, '').toLowerCase();
if (prodUrl && targetUrl === prodUrl && process.env.ALLOW_PROD_READONLY_PROBE !== 'true') {
  console.error(
    'BLOCKED: STAGING_SUPABASE_URL matches production VITE_SUPABASE_URL in `.env`.\n' +
    'Use a separate staging project (or pass ALLOW_PROD_READONLY_PROBE=true intentionally).'
  );
  process.exit(1);
}

const headers = {
  apikey: SUPABASE_KEY,
  Authorization: `Bearer ${SUPABASE_KEY}`,
  'Content-Type': 'application/json',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function timedJsonFetch(name, url, options = {}, validator = () => true) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const start = performance.now();
  try {
    const res = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: { ...headers, ...(options.headers || {}) },
    });
    const text = await res.text();
    const ms = performance.now() - start;

    let parsed = null;
    let jsonValid = true;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      jsonValid = false;
    }

    const appOk = res.ok && jsonValid && validator(parsed);
    const dbError =
      !jsonValid ||
      (parsed && typeof parsed === 'object' && 'code' in parsed && 'message' in parsed && res.status >= 400);

    return {
      name,
      httpOk: res.ok,
      appOk,
      dbError: Boolean(dbError),
      timeout: false,
      status: res.status,
      ms,
      error: appOk
        ? null
        : !res.ok
          ? `HTTP ${res.status}`
          : !jsonValid
            ? 'Invalid JSON'
            : 'JSON validation failed',
    };
  } catch (err) {
    const ms = performance.now() - start;
    const isTimeout = err?.name === 'AbortError';
    return {
      name,
      httpOk: false,
      appOk: false,
      dbError: false,
      timeout: isTimeout,
      status: 0,
      ms,
      error: isTimeout ? `Timeout >${TIMEOUT_MS}ms` : err?.message || String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

function summarize(label, results, totalMs) {
  const latencies = results.map((r) => r.ms).sort((a, b) => a - b);
  const total = Math.max(1, results.length);
  const okCount = results.filter((r) => r.appOk).length;
  const failCount = results.length - okCount;
  const dbErrors = results.filter((r) => r.dbError).length;
  const timeouts = results.filter((r) => r.timeout).length;
  const pct = (p) => latencies[Math.min(latencies.length - 1, Math.floor((p / 100) * latencies.length))] || 0;
  const successRate = Math.round((okCount / total) * 1000) / 10;
  const failureRate = Math.round((failCount / total) * 1000) / 10;
  const rps = Math.round((results.length / Math.max(0.001, totalMs / 1000)) * 10) / 10;

  console.log(`\n=== ${label} ===`);
  console.log(
    `Requests: ${results.length} | Success: ${okCount} (${successRate}%) | Failed: ${failCount} (${failureRate}%) | Timeouts: ${timeouts} | DBErrors: ${dbErrors}`
  );
  console.log(
    `Throughput: ${rps} req/s | Total: ${Math.round(totalMs)}ms | P50: ${Math.round(pct(50))}ms | P95: ${Math.round(pct(95))}ms | P99: ${Math.round(pct(99))}ms`
  );
  const sampleErrors = results.filter((r) => !r.appOk).slice(0, 3);
  if (sampleErrors.length > 0) console.log('Sample errors:', sampleErrors);
  return { okCount, failCount, successRate, failureRate, dbErrors, timeouts, p50: pct(50), p95: pct(95), p99: pct(99), rps };
}

/**
 * Runs totalRequests using gradual ramp-up waves capped at MAX_INFLIGHT concurrent sockets.
 */
async function runControlledWave(label, totalRequests, taskFactory) {
  const t0 = performance.now();
  const results = [];
  let cursor = 0;

  while (cursor < totalRequests) {
    const waveSize = Math.min(MAX_INFLIGHT, totalRequests - cursor);
    const batch = [];
    for (let i = 0; i < waveSize; i++) {
      batch.push(taskFactory(cursor + i));
    }
    const batchResults = await Promise.all(batch);
    results.push(...batchResults);
    cursor += waveSize;
    if (cursor < totalRequests && RAMP_STEP_MS > 0) {
      await sleep(RAMP_STEP_MS);
    }
  }

  const totalMs = performance.now() - t0;
  return summarize(label, results, totalMs);
}

async function main() {
  const baseUrl = SUPABASE_URL.replace(/\/+$/, '');
  console.log(
    `Staging load test: tiers=[${TIERS.join(',')}] maxInflight=${MAX_INFLIGHT} rampStep=${RAMP_STEP_MS}ms cooldown=${TIER_COOLDOWN_MS}ms target=${baseUrl}`
  );

  let totalFailures = 0;

  for (const users of TIERS) {
    console.log(`\n---------------- TIER: ${users} users (controlled ramp-up) ----------------`);

    const w1 = await runControlledWave(`[Tier ${users}] GET event_config`, users, () =>
      timedJsonFetch(
        'event_config',
        `${baseUrl}/rest/v1/event_config?select=id,event_name,registration_open&id=eq.default`,
        {},
        (data) => Array.isArray(data) && data.length >= 1 && Boolean(data[0].id)
      )
    );
    await sleep(Math.min(1000, TIER_COOLDOWN_MS));

    const w2 = await runControlledWave(`[Tier ${users}] GET active problem_statements`, users, () =>
      timedJsonFetch(
        'problem_statements',
        `${baseUrl}/rest/v1/problem_statements?select=code,title,max_teams&active=eq.true`,
        {},
        (data) => Array.isArray(data) && data.length >= 1
      )
    );
    await sleep(Math.min(1000, TIER_COOLDOWN_MS));

    const w3 = await runControlledWave(`[Tier ${users}] POST rpc/get_problem_statement_usage`, users, () =>
      timedJsonFetch(
        'get_problem_statement_usage',
        `${baseUrl}/rest/v1/rpc/get_problem_statement_usage`,
        {
          method: 'POST',
          body: '{}',
        },
        (data) => data !== null && typeof data === 'object'
      )
    );
    await sleep(Math.min(1000, TIER_COOLDOWN_MS));

    const w4 = await runControlledWave(`[Tier ${users}] POST rpc/get_public_leaderboard`, users, () =>
      timedJsonFetch(
        'get_public_leaderboard',
        `${baseUrl}/rest/v1/rpc/get_public_leaderboard`,
        {
          method: 'POST',
          body: '{}',
        },
        (data) => Array.isArray(data)
      )
    );

    totalFailures += w1.failCount + w2.failCount + w3.failCount + w4.failCount;
    if (users !== TIERS[TIERS.length - 1] && TIER_COOLDOWN_MS > 0) {
      await sleep(TIER_COOLDOWN_MS);
    }
  }

  console.log(`\nOVERALL: ${totalFailures === 0 ? 'PASS (0 failures)' : `FAIL (${totalFailures} failed requests)`}`);
  if (totalFailures > 0) process.exitCode = 1;
}

main();
