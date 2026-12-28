import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';

/**
 * SYNORA-26 — 500 Concurrent Team Portal Login Burst & PS Lock Staging Test (k6)
 *
 * SAFETY GUARD: Refuses to run against production (`kkxhnsqtigeqgcbljniu` or
 * `synorahackathon.netlify.app`). Only run against an isolated staging Supabase
 * project seeded with synthetic team-leader accounts.
 *
 * Required env vars:
 *   STAGING_SUPABASE_URL       e.g. https://<staging-ref>.supabase.co
 *   STAGING_SUPABASE_ANON_KEY  staging publishable/anon key
 *   SYNTHETIC_ACCOUNTS_JSON    path to JSON array: [{ email, password, expectedTeamId, psCode, psLabel }]
 *
 * Optional env vars:
 *   SCENARIO=burst50|burst100|burst250|burst500|sustained500|ps_burst (default: burst500)
 */

const BASE_URL = (__ENV.STAGING_SUPABASE_URL || '').replace(/\/+$/, '');
const ANON_KEY = __ENV.STAGING_SUPABASE_ANON_KEY || '';
const SCENARIO = __ENV.SCENARIO || 'burst500';

if (!BASE_URL || !ANON_KEY) {
  throw new Error('REFUSING TO RUN: Set STAGING_SUPABASE_URL and STAGING_SUPABASE_ANON_KEY.');
}
if (BASE_URL.includes('kkxhnsqtigeqgcbljniu') || BASE_URL.includes('synorahackathon.netlify.app')) {
  throw new Error('REFUSING TO RUN: Production URL detected! Use an isolated staging project only.');
}

const accounts = JSON.parse(open(__ENV.SYNTHETIC_ACCOUNTS_JSON || './synthetic-accounts.json'));

const authOk = new Rate('auth_login_ok');
const auth429 = new Counter('auth_http_429');
const bootOk = new Rate('portal_bootstrap_ok');
const identityMismatch = new Counter('identity_mismatch_critical');
const authDuration = new Trend('auth_token_duration_ms');
const bootDuration = new Trend('portal_bootstrap_duration_ms');
const psLockOk = new Rate('ps_lock_ok');

const SCENARIO_MAP = {
  burst50: { executor: 'per-vu-iterations', vus: 50, iterations: 1, maxDuration: '2m' },
  burst100: { executor: 'per-vu-iterations', vus: 100, iterations: 1, maxDuration: '2m' },
  burst250: { executor: 'per-vu-iterations', vus: 250, iterations: 1, maxDuration: '3m' },
  burst500: { executor: 'per-vu-iterations', vus: 500, iterations: 1, maxDuration: '5m' },
  sustained500: { executor: 'constant-vus', vus: 500, duration: '60m' },
  ps_burst: { executor: 'per-vu-iterations', vus: 300, iterations: 1, maxDuration: '2m' },
};

export const options = {
  scenarios: {
    target: SCENARIO_MAP[SCENARIO] || SCENARIO_MAP.burst500,
  },
  thresholds: {
    identity_mismatch_critical: ['count==0'],
    portal_bootstrap_duration_ms: ['p(95)<2000'],
    portal_bootstrap_ok: ['rate>0.99'],
  },
};

export default function () {
  const idx = (__VU - 1) % accounts.length;
  const acct = accounts[idx];

  // Spread initiation slightly across 0-30s only when testing 30s burst arrival window
  if (SCENARIO.startsWith('burst')) {
    sleep((idx % 30) * 1.0);
  }

  const t0 = Date.now();
  const tokenRes = http.post(
    `${BASE_URL}/auth/v1/token?grant_type=password`,
    JSON.stringify({ email: acct.email, password: acct.password }),
    {
      headers: {
        apikey: ANON_KEY,
        'Content-Type': 'application/json',
      },
      timeout: '15s',
    }
  );
  authDuration.add(Date.now() - t0);

  if (tokenRes.status === 429) {
    auth429.add(1);
    authOk.add(false);
    return;
  }

  const loginPassed = check(tokenRes, {
    'auth status 200': (r) => r.status === 200,
  });
  authOk.add(loginPassed);
  if (!loginPassed) return;

  const accessToken = tokenRes.json('access_token');
  const authHeaders = {
    apikey: ANON_KEY,
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
  };

  const t1 = Date.now();
  const bootRes = http.post(`${BASE_URL}/rest/v1/rpc/get_team_portal_bootstrap`, '{}', {
    headers: authHeaders,
    timeout: '15s',
  });
  bootDuration.add(Date.now() - t1);

  const bootBody = bootRes.status === 200 ? bootRes.json() : null;
  const expectedTeamId = String(acct.expectedTeamId || '').toUpperCase();
  const returnedTeamId = String(bootBody?.team?.team_id || '').toUpperCase();

  if (bootBody?.ok && expectedTeamId && returnedTeamId && returnedTeamId !== expectedTeamId) {
    identityMismatch.add(1);
  }

  bootOk.add(
    check(bootRes, {
      'bootstrap 200 & ok': (r) => r.status === 200 && Boolean(bootBody?.ok),
      'team identity exact match': () => !expectedTeamId || returnedTeamId === expectedTeamId,
    })
  );

  if (SCENARIO === 'ps_burst' && acct.psCode && bootBody?.ok && !bootBody?.team?.problem_statement_locked) {
    const psRes = http.post(
      `${BASE_URL}/rest/v1/rpc/lock_team_problem_statement_google`,
      JSON.stringify({
        p_team_id: returnedTeamId,
        p_ps_code: acct.psCode,
        p_ps_label: acct.psLabel || acct.psCode,
      }),
      { headers: authHeaders, timeout: '15s' }
    );
    psLockOk.add(psRes.status === 200 && Boolean(psRes.json('ok')));
  }

  if (SCENARIO === 'sustained500') {
    // Realistic Team Portal jittered polling interval (45-75s)
    sleep(45 + Math.random() * 30);
  }
}
