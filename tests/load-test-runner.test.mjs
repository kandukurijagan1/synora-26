import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';

test('load-test-500.mjs refuses to run without explicit STAGING_SUPABASE_URL/KEY', () => {
  const res = spawnSync(process.execPath, ['scripts/load-test-500.mjs'], {
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
    },
    encoding: 'utf8',
  });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /BLOCKED: Missing STAGING_SUPABASE_URL or STAGING_SUPABASE_KEY/);
});

test('load-test-500.mjs executes controlled ramp-up 100/250/500 tiers against local mock staging server', async () => {
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url?.includes('/rest/v1/event_config')) {
      res.end(JSON.stringify([{ id: 'default', event_name: 'Mock', registration_open: true }]));
      return;
    }
    if (req.url?.includes('/rest/v1/problem_statements')) {
      res.end(JSON.stringify([{ code: 'PS-STG-1', title: 'Mock Track', max_teams: 25 }]));
      return;
    }
    if (req.url?.includes('/rest/v1/rpc/get_problem_statement_usage')) {
      res.end(JSON.stringify({ 'PS-STG-1': 3 }));
      return;
    }
    if (req.url?.includes('/rest/v1/rpc/get_public_leaderboard')) {
      res.end(JSON.stringify([{ team_id: 'SYN26-STG1-0001', avg_score: 92 }]));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ code: 'NOT_FOUND', message: 'Unknown route' }));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const mockUrl = `http://127.0.0.1:${address.port}`;

  try {
    const { status, stdout, stderr } = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['scripts/load-test-500.mjs'], {
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          STAGING_SUPABASE_URL: mockUrl,
          STAGING_SUPABASE_KEY: 'mock-staging-key',
          LOAD_TIERS: '100,250,500',
          MAX_INFLIGHT: '50',
          RAMP_STEP_MS: '0',
          TIER_COOLDOWN_MS: '0',
        },
      });
      let out = '';
      let err = '';
      child.stdout.on('data', (d) => { out += d.toString(); });
      child.stderr.on('data', (d) => { err += d.toString(); });
      child.on('error', reject);
      child.on('close', (code) => resolve({ status: code, stdout: out, stderr: err }));
    });

    assert.equal(status, 0, stderr || stdout);
    assert.match(stdout, /TIER: 100 users/);
    assert.match(stdout, /TIER: 250 users/);
    assert.match(stdout, /TIER: 500 users/);
    assert.match(stdout, /Success: 500 \(100%\)/);
    assert.match(stdout, /P50:.*P95:.*P99:/);
    assert.match(stdout, /OVERALL: PASS \(0 failures\)/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
