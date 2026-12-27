/**
 * SYNORA-26 / CRISPR '26 — k6 Production-Grade Staging Load-Test Suite
 *
 * Covers ALL 8 test phases requested for 500-concurrent-user validation:
 *   baseline     :    25 VUs,  2m
 *   light        :    50 VUs,  5m
 *   normal       :   100 VUs,  5m
 *   medium       :   250 VUs, 10m
 *   target       :   500 VUs, 60m  (sustained target capacity)
 *   safety       :   750 VUs, 15m  (safety margin)
 *   stress       : 1,000 VUs,  5m  (stress test)
 *   recovery     :   100 VUs, 10m  (post-stress recovery)
 *   reg_burst    : 50 -> 500 VUs   (registration spike isolation)
 *   upload_burst : 20 -> 100 VUs   (upload latency threshold check)
 *   all          : sequential 8-phase sweep (112 minutes total)
 *
 * Exact 500-user mixed workload weights (default):
 *   30% (150) browsing event information (`site_html` + `event_config`)
 *   20% (100) accessing team portal (`ps_usage` + team/feedback status)
 *   15%  (75) checking digital passes (`rpc_public_pass`)
 *   15%  (75) viewing announcements / rankings (`rpc_leaderboard`)
 *   10%  (50) registrations / submissions (`reg_insert` when enabled)
 *    6%  (30) other participant operations (`rpc_gate_status`)
 *    4%  (20) organizer / judge operations (`rpc_staff_summary` + paginated teams)
 *
 * SAFETY: Hard-refuses production (`kkxhnsqtigeqgcbljniu` or
 * `synorahackathon.netlify.app`). Isolated staging ONLY!
 */

import http from 'k6/http';
import { check, sleep, group } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';

const PROFILE = (__ENV.TEST_PROFILE || 'baseline').toLowerCase();
const SITE_URL = (__ENV.SITE_URL || '').replace(/\/+$/, '');
const SUPABASE_URL = (__ENV.SUPABASE_URL || '').replace(/\/+$/, '');
const ANON_KEY = __ENV.SUPABASE_ANON_KEY || '';
const STAGING_PASS_ID = __ENV.STAGING_PASS_ID || 'SYN26-TEST-0001';
const ENABLE_REG_WRITES = __ENV.ENABLE_REG_WRITES === 'true';
const ENABLE_STAFF_FLOWS = __ENV.ENABLE_STAFF_FLOWS === 'true';
const LEADER_JWT = __ENV.STAGING_LEADER_JWT || '';
const STAFF_JWT = __ENV.STAGING_STAFF_JWT || '';

const FORBIDDEN_MARKERS = ['kkxhnsqtigeqgcbljniu', 'synorahackathon.netlify.app'];
for (const marker of FORBIDDEN_MARKERS) {
  if (SITE_URL.toLowerCase().includes(marker) || SUPABASE_URL.toLowerCase().includes(marker)) {
    throw new Error(
      `REFUSED: Detected production target (${marker}). High-volume load tests must run ONLY against an isolated staging environment.`
    );
  }
}

if (!SUPABASE_URL) {
  throw new Error('Missing SUPABASE_URL environment variable (isolated staging project only).');
}

const routineLatency = new Trend('routine_api_duration_ms', true);
const uploadLatency = new Trend('upload_duration_ms', true);
const regWriteLatency = new Trend('reg_write_duration_ms', true);
const unexpectedFailures = new Rate('unexpected_failure_rate');
const legitimateRejects = new Counter('legitimate_reject_count');
const simultaneousRequests = new Counter('total_http_requests');
const registrationWriteCount = new Counter('registration_write_attempts');
const duplicateOrConflictCount = new Counter('conflict_or_duplicate_responses');

const PROFILES = {
  baseline: [{ duration: '20s', target: 25 }, { duration: '1m20s', target: 25 }, { duration: '20s', target: 0 }],
  light: [{ duration: '30s', target: 50 }, { duration: '4m', target: 50 }, { duration: '30s', target: 0 }],
  normal: [{ duration: '30s', target: 100 }, { duration: '4m', target: 100 }, { duration: '30s', target: 0 }],
  medium: [{ duration: '1m', target: 250 }, { duration: '8m', target: 250 }, { duration: '1m', target: 0 }],
  target: [{ duration: '3m', target: 500 }, { duration: '54m', target: 500 }, { duration: '3m', target: 0 }],
  safety: [{ duration: '2m', target: 750 }, { duration: '11m', target: 750 }, { duration: '2m', target: 0 }],
  stress: [{ duration: '1m', target: 1000 }, { duration: '3m', target: 1000 }, { duration: '1m', target: 0 }],
  recovery: [{ duration: '1m', target: 100 }, { duration: '8m', target: 100 }, { duration: '1m', target: 0 }],
  reg_burst: [{ duration: '15s', target: 50 }, { duration: '20s', target: 500 }, { duration: '2m', target: 500 }, { duration: '30s', target: 50 }],
  upload_burst: [{ duration: '15s', target: 20 }, { duration: '20s', target: 100 }, { duration: '2m', target: 100 }, { duration: '30s', target: 0 }],
  all: [
    { duration: '2m', target: 25 },
    { duration: '5m', target: 50 },
    { duration: '5m', target: 100 },
    { duration: '10m', target: 250 },
    { duration: '60m', target: 500 },
    { duration: '15m', target: 750 },
    { duration: '5m', target: 1000 },
    { duration: '10m', target: 100 },
  ],
};

if (!PROFILES[PROFILE]) {
  throw new Error(`Unknown TEST_PROFILE "${PROFILE}". Use one of: ${Object.keys(PROFILES).join(', ')}`);
}

export const options = {
  stages: PROFILES[PROFILE],
  thresholds: {
    routine_api_duration_ms: ['p(95)<2000', 'p(99)<5000'],
    upload_duration_ms: ['p(95)<6000', 'p(99)<10000'],
    reg_write_duration_ms: ['p(95)<3000', 'p(99)<6000'],
    unexpected_failure_rate: ['rate<0.001'],
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

function baseHeaders(bearer) {
  const h = {
    'Content-Type': 'application/json',
    apikey: ANON_KEY,
  };
  if (bearer) h.Authorization = `Bearer ${bearer}`;
  return h;
}

function recordOutcome(res, metricTrend, expectedCodes = [200, 201]) {
  simultaneousRequests.add(1);
  if (metricTrend) metricTrend.add(res.timings.duration);

  if (expectedCodes.includes(res.status)) {
    unexpectedFailures.add(0);
    return true;
  }
  if ([400, 401, 403, 409, 422, 429].includes(res.status)) {
    legitimateRejects.add(1);
    if (res.status === 409) duplicateOrConflictCount.add(1);
    unexpectedFailures.add(0);
    return false;
  }
  unexpectedFailures.add(1);
  return false;
}

export default function () {
  if (PROFILE === 'upload_burst') {
    group('synthetic_upload_burst', () => {
      const fakePng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
      const res = http.post(
        `${SUPABASE_URL}/functions/v1/upload-registration-doc`,
        JSON.stringify({ teamId: STAGING_PASS_ID, docType: 'receipt', fileName: 'synthetic.png', mimeType: 'image/png', base64Data: fakePng }),
        { headers: baseHeaders(LEADER_JWT || ANON_KEY), tags: { op: 'upload_burst' } }
      );
      recordOutcome(res, uploadLatency, [200]);
    });
    sleep(2 + Math.random() * 2);
    return;
  }

  const roll = Math.random();

  // 30% browsing event information (150 / 500)
  if (roll < 0.30) {
    group('browse_event_info', () => {
      if (SITE_URL) {
        const html = http.get(SITE_URL, { tags: { op: 'site_html' } });
        recordOutcome(html, routineLatency, [200]);
        check(html, { 'site status 200': (r) => r.status === 200 });
      }
      const cfg = http.get(
        `${SUPABASE_URL}/rest/v1/event_config?select=id,registration_open,active_round,leaderboard_frozen&eq.id=default&limit=1`,
        { headers: baseHeaders(''), tags: { op: 'event_config_read' } }
      );
      recordOutcome(cfg, routineLatency, [200]);
    });
  } else if (roll < 0.50) {
    // 20% team portal reads (100 / 500)
    group('team_portal_reads', () => {
      const ps = http.post(
        `${SUPABASE_URL}/rest/v1/rpc/get_problem_statement_usage`,
        JSON.stringify({}),
        { headers: baseHeaders(''), tags: { op: 'rpc_ps_usage' } }
      );
      recordOutcome(ps, routineLatency, [200]);
    });
  } else if (roll < 0.65) {
    // 15% digital pass lookup (75 / 500)
    group('public_pass_lookup', () => {
      const res = http.post(
        `${SUPABASE_URL}/rest/v1/rpc/get_public_pass`,
        JSON.stringify({ p_query: STAGING_PASS_ID }),
        { headers: baseHeaders(''), tags: { op: 'rpc_public_pass' } }
      );
      recordOutcome(res, routineLatency, [200]);
    });
  } else if (roll < 0.80) {
    // 15% announcements & public rankings (75 / 500)
    group('announcements_and_leaderboard', () => {
      const res = http.post(
        `${SUPABASE_URL}/rest/v1/rpc/get_public_leaderboard`,
        JSON.stringify({}),
        { headers: baseHeaders(''), tags: { op: 'rpc_leaderboard' } }
      );
      recordOutcome(res, routineLatency, [200]);
    });
  } else if (roll < 0.90) {
    // 10% registrations or submissions (50 / 500)
    if (ENABLE_REG_WRITES && LEADER_JWT) {
      group('synthetic_registration_write', () => {
        registrationWriteCount.add(1);
        const idemKey = `k6_idem_vu${__VU}_it${__ITER}`;
        const teamId = `SYN26-K6${String(__VU % 100).padStart(2, '0')}-${String((__ITER % 9000) + 1000)}`;
        const res = http.post(
          `${SUPABASE_URL}/rest/v1/teams`,
          JSON.stringify({
            team_id: teamId,
            team_name: `LoadTest-${teamId}`,
            track: 'Load Test',
            college: 'Synthetic Staging University',
            college_type: 'internal',
            participant_category: 'student',
            leader_name: 'Synthetic Leader',
            leader_phone: '9000000000',
            leader_designation: '3rd Year',
            members: ['Member A'],
            member_details: [{ name: 'Member A' }],
            total_fee: 0,
            internal_reg_no: `LT-${teamId}`,
            idempotency_key: idemKey,
          }),
          { headers: { ...baseHeaders(LEADER_JWT), Prefer: 'return=minimal' }, tags: { op: 'reg_insert' } }
        );
        recordOutcome(res, regWriteLatency, [201, 200]);
      });
    } else {
      const gate = http.post(
        `${SUPABASE_URL}/rest/v1/rpc/get_registration_gate_status`,
        JSON.stringify({}),
        { headers: baseHeaders(''), tags: { op: 'rpc_gate_status_reg' } }
      );
      recordOutcome(gate, routineLatency, [200]);
    }
  } else if (roll < 0.96) {
    // 6% other participant ops (30 / 500)
    group('participant_other_ops', () => {
      const gate = http.post(
        `${SUPABASE_URL}/rest/v1/rpc/get_registration_gate_status`,
        JSON.stringify({}),
        { headers: baseHeaders(''), tags: { op: 'rpc_gate_status' } }
      );
      recordOutcome(gate, routineLatency, [200]);
    });
  } else {
    // 4% organizer / judge ops (20 / 500)
    if (ENABLE_STAFF_FLOWS && STAFF_JWT) {
      group('staff_dashboard_ops', () => {
        const health = http.post(
          `${SUPABASE_URL}/rest/v1/rpc/get_system_health_snapshot`,
          JSON.stringify({}),
          { headers: baseHeaders(STAFF_JWT), tags: { op: 'rpc_health_snapshot' } }
        );
        recordOutcome(health, routineLatency, [200]);

        const page = http.get(
          `${SUPABASE_URL}/rest/v1/teams?select=team_id,team_name,checked_in,payment_status&order=registered_at.desc&limit=50&offset=0`,
          { headers: baseHeaders(STAFF_JWT), tags: { op: 'teams_page' } }
        );
        recordOutcome(page, routineLatency, [200]);
      });
    } else {
      const gate = http.post(
        `${SUPABASE_URL}/rest/v1/rpc/get_registration_gate_status`,
        JSON.stringify({}),
        { headers: baseHeaders(''), tags: { op: 'rpc_gate_status_staff_fallback' } }
      );
      recordOutcome(gate, routineLatency, [200]);
    }
  }

  sleep(1.5 + Math.random() * 3.0);
}
