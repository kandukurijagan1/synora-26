/**
 * SYNORA-26 — Dependency-Free Node.js Mixed Load-Test Runner (8 Phases up to 1,000 VUs)
 *
 * Modes:
 *   --mode=mock    Local in-process synthetic staging HTTP server on 127.0.0.1.
 *                  ZERO external traffic. Does NOT verify real Supabase/Netlify capacity.
 *   --mode=staging Real staging Supabase project ONLY (hard-refuses production URLs).
 */

import http from 'node:http';
import { performance } from 'node:perf_hooks';

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v = 'true'] = a.replace(/^--/, '').split('=');
    return [k, v];
  })
);

const MODE = (args.mode || 'mock').toLowerCase();
const PROFILE = (args.profile || 'all-fast').toLowerCase();

const FORBIDDEN_MARKERS = ['kkxhnsqtigeqgcbljniu', 'synorahackathon.netlify.app'];
if (MODE === 'staging') {
  const url = String(process.env.SUPABASE_URL || '').toLowerCase();
  const site = String(process.env.SITE_URL || '').toLowerCase();
  for (const marker of FORBIDDEN_MARKERS) {
    if (url.includes(marker) || site.includes(marker)) {
      console.error(`REFUSED: Production target detected (${marker}). Staging only!`);
      process.exit(1);
    }
  }
  if (!url) {
    console.error('Missing SUPABASE_URL for --mode=staging.');
    process.exit(1);
  }
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

function createMockStagingServer() {
  const committedIdemKeys = new Set();
  const committedLeaders = new Set();
  let teamCount = 25;
  let delegateCount = 75;
  let inFlight = 0;

  return http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 64 * 1024) req.destroy();
    });
    req.on('end', () => {
      inFlight++;
      const url = req.url || '/';
      const queuePenalty = Math.max(0, inFlight - 80) * 1.1;
      const baseMs = url.includes('get_registration_gate_status')
        ? 4
        : url.includes('get_public_pass')
          ? 7
          : url.includes('get_public_leaderboard')
            ? 10
            : url.includes('get_system_health_snapshot')
              ? 8
              : url.includes('/rest/v1/teams')
                ? 16
                : 5;
      const delayMs = baseMs + queuePenalty + Math.random() * 6;

      setTimeout(() => {
        inFlight--;
        res.setHeader('Content-Type', 'application/json');

        if (url.includes('/rpc/get_registration_gate_status')) {
          res.writeHead(200);
          res.end(JSON.stringify({ open: true, reason: 'OPEN', currentTeams: teamCount, currentDelegates: delegateCount }));
          return;
        }
        if (url.includes('/rpc/get_public_pass')) {
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, pass: { team_id: 'SYN26-TEST-0001', checked_in: false, is_public_minimized: true } }));
          return;
        }
        if (url.includes('/rpc/get_problem_statement_usage')) {
          res.writeHead(200);
          res.end(JSON.stringify({ 'PS-01': 12, 'PS-02': 9 }));
          return;
        }
        if (url.includes('/rpc/get_public_leaderboard')) {
          res.writeHead(200);
          res.end(JSON.stringify([{ teamId: 'SYN26-TEST-0001', avgScore: 88.5 }]));
          return;
        }
        if (url.includes('/rpc/get_system_health_snapshot')) {
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, totalTeams: teamCount, totalDelegates: delegateCount }));
          return;
        }
        if (req.method === 'POST' && url.includes('/rest/v1/teams')) {
          try {
            const p = JSON.parse(body || '{}');
            if (p.idempotency_key && committedIdemKeys.has(p.idempotency_key)) {
              res.writeHead(409);
              res.end(JSON.stringify({ code: '23505', message: 'Duplicate idempotency_key' }));
              return;
            }
            if (p.leader_email && committedLeaders.has(p.leader_email)) {
              res.writeHead(409);
              res.end(JSON.stringify({ code: '23505', message: 'DUPLICATE_LEADER' }));
              return;
            }
            if (p.idempotency_key) committedIdemKeys.add(p.idempotency_key);
            if (p.leader_email) committedLeaders.add(p.leader_email);
            teamCount++;
            delegateCount += 2;
            res.writeHead(201);
            res.end(JSON.stringify({ ok: true }));
          } catch {
            res.writeHead(400);
            res.end(JSON.stringify({ message: 'Invalid JSON' }));
          }
          return;
        }
        res.writeHead(200);
        res.end(JSON.stringify({ ok: true }));
      }, delayMs);
    });
  });
}

async function runStage({ name, vus, durationMs, baseUrl, anonKey }) {
  const routine = [];
  const writes = [];
  let ok = 0;
  let unexpectedFail = 0;
  let conflicts = 0;
  let peakInFlight = 0;
  let currentInFlight = 0;
  let regWriteAttempts = 0;

  const endAt = Date.now() + durationMs;
  const errorCountsByCode = {};
  const recordErr = (err) => {
    unexpectedFail++;
    const key = String(err?.cause?.code || err?.code || err?.name || 'UNKNOWN_ERROR');
    errorCountsByCode[key] = (errorCountsByCode[key] || 0) + 1;
  };
  const doRequest = async (vuId, iter) => {
    const roll = Math.random();
    let path = '/rest/v1/rpc/get_registration_gate_status';
    let payload = {};
    let isWrite = false;

    // 500-user mixed workload weights matching prompt Section 17
    if (roll < 0.30) {
      path = '/rest/v1/rpc/get_registration_gate_status'; // browsing/config proxy
    } else if (roll < 0.50) {
      path = '/rest/v1/rpc/get_problem_statement_usage'; // team portal reads
    } else if (roll < 0.65) {
      path = '/rest/v1/rpc/get_public_pass'; // digital pass lookups
      payload = { p_query: 'SYN26-TEST-0001' };
    } else if (roll < 0.80) {
      path = '/rest/v1/rpc/get_public_leaderboard'; // announcements/rankings
    } else if (roll < 0.90) {
      isWrite = true;
      regWriteAttempts++;
      path = '/rest/v1/teams';
      const replayIter = iter > 0 && Math.random() < 0.15 ? iter - 1 : iter;
      payload = {
        team_id: `SYN26-LT${String(vuId % 100).padStart(2, '0')}-${String(1000 + (replayIter % 8999))}`,
        leader_email: `vu${vuId}_${replayIter}@staging.invalid`,
        idempotency_key: `mock_idem_vu${vuId}_it${replayIter}`,
      };
    } else if (roll < 0.96) {
      path = '/rest/v1/rpc/get_registration_gate_status';
    } else {
      path = '/rest/v1/rpc/get_system_health_snapshot';
    }

    currentInFlight++;
    if (currentInFlight > peakInFlight) peakInFlight = currentInFlight;
    const t0 = performance.now();
    try {
      const res = await fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(anonKey ? { apikey: anonKey } : {}),
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10_000),
      });
      await res.text();
      const dt = performance.now() - t0;
      if (isWrite) writes.push(dt);
      else routine.push(dt);

      if (res.status >= 200 && res.status < 300) ok++;
      else if ([400, 401, 403, 409, 422, 429].includes(res.status)) conflicts++;
      else {
        unexpectedFail++;
        const key = `HTTP_${res.status}`;
        errorCountsByCode[key] = (errorCountsByCode[key] || 0) + 1;
      }
    } catch (err) {
      recordErr(err);
    } finally {
      currentInFlight--;
    }
  };

  const workers = Array.from({ length: vus }, async (_, idx) => {
    let iter = 0;
    while (Date.now() < endAt) {
      await doRequest(idx + 1, iter++);
      await new Promise((r) => setTimeout(r, MODE === 'mock' ? 120 + Math.random() * 180 : 1500 + Math.random() * 3000));
    }
  });

  await Promise.all(workers);

  routine.sort((a, b) => a - b);
  writes.sort((a, b) => a - b);
  const total = ok + unexpectedFail + conflicts;
  return {
    stage: name,
    activeVUs: vus,
    durationSec: Math.round(durationMs / 1000),
    totalRequests: total,
    peakSimultaneousRequests: peakInFlight,
    registrationWriteAttempts: regWriteAttempts,
    validOk: ok,
    conflictsOrRejects: conflicts,
    unexpectedFailures: unexpectedFail,
    unexpectedFailureRatePct: total > 0 ? Number(((unexpectedFail / total) * 100).toFixed(3)) : 0,
    errorCountsByCode,
    successRatePct: total > 0 ? Number((((ok + conflicts) / total) * 100).toFixed(3)) : 100,
    routineP50Ms: Number(percentile(routine, 50).toFixed(1)),
    routineP95Ms: Number(percentile(routine, 95).toFixed(1)),
    routineP99Ms: Number(percentile(routine, 99).toFixed(1)),
    writeP95Ms: Number(percentile(writes, 95).toFixed(1)),
  };
}

async function main() {
  let mockServer = null;
  let baseUrl = String(process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const anonKey = String(process.env.SUPABASE_ANON_KEY || '');

  if (MODE === 'mock') {
    mockServer = createMockStagingServer();
    mockServer.keepAliveTimeout = 65_000;
    mockServer.headersTimeout = 66_000;
    await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', 1024, resolve));
    const addr = mockServer.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  }

  const stageSpecs =
    MODE === 'mock' || PROFILE === 'all-fast'
      ? [
          { name: 'baseline', vus: 25, durationMs: 2500 },
          { name: 'light', vus: 50, durationMs: 2500 },
          { name: 'normal', vus: 100, durationMs: 2500 },
          { name: 'medium', vus: 250, durationMs: 3000 },
          { name: 'target', vus: 500, durationMs: 3500 },
          { name: 'safety', vus: 750, durationMs: 3500 },
          { name: 'stress', vus: 1000, durationMs: 3500 },
          { name: 'recovery', vus: 100, durationMs: 2500 },
        ]
      : PROFILE === 'target'
        ? [{ name: 'target', vus: 500, durationMs: 60 * 60 * 1000 }]
        : PROFILE === 'safety'
          ? [{ name: 'safety', vus: 750, durationMs: 15 * 60 * 1000 }]
          : PROFILE === 'stress'
            ? [{ name: 'stress', vus: 1000, durationMs: 5 * 60 * 1000 }]
            : [{ name: PROFILE, vus: 100, durationMs: 10 * 60 * 1000 }];

  const results = [];
  for (const spec of stageSpecs) {
    results.push(await runStage({ ...spec, baseUrl, anonKey }));
  }

  if (mockServer) await new Promise((resolve) => mockServer.close(resolve));
  console.log(JSON.stringify({ mode: MODE, verifiedProductionCapacity: false, results }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
