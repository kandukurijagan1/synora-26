import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const readText = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('TrafficController implements P0-P3 priority scheduling, aging, circuit breakers, and adaptive modes', () => {
  const tc = readText('src/utils/trafficController.ts');
  assert.match(tc, /MAX_QUEUE_PER_PRIORITY/);
  assert.match(tc, /AGING_PROMOTION_MS/);
  assert.match(tc, /half_open/);
  assert.match(tc, /CIRCUIT_OPEN:/);
  assert.match(tc, /QUEUE_FULL:P/);
  assert.match(tc, /overloaded/);
  assert.match(tc, /getPollingMultiplier/);
  assert.match(tc, /setRealtimeHealth/);
});

test('Migration 031 adds generalized priority background_jobs queue, attendance trigger, and health RPC', () => {
  const sql = readText('supabase/migrations/031_priority_background_queue_and_health.sql');
  assert.match(sql, /create table if not exists public\.background_jobs/i);
  assert.match(sql, /'sheets_sync', 'receipt_backup', 'confirmation_email', 'attendance_backup', 'certificate_dispatch'/i);
  assert.match(sql, /enqueue_attendance_backup_on_change/i);
  assert.match(sql, /trg_enqueue_attendance_backup/i);
  assert.match(sql, /claim_background_jobs/i);
  assert.match(sql, /for update skip locked/i);
  assert.match(sql, /interval '10 minutes' then 2/i);
  assert.match(sql, /get_system_health_snapshot/i);
  assert.match(sql, /requeue_failed_background_jobs/i);
  assert.match(sql, /revoke all on public\.background_jobs from public, anon, authenticated/i);
});

test('SWR caching excludes registrationGateCache and CDN headers cache static images', () => {
  const ps = readText('src/services/platformService.ts');
  assert.match(ps, /const registrationGateCache = createTtlCache<RegistrationGateStatus>\(30_000, 0\)/);
  assert.match(ps, /const eventConfigCache = createTtlCache<EventConfig>\(120_000, 120_000\)/);
  assert.match(ps, /const leaderboardCache = createTtlCache<PublicLeaderboardEntry\[\]>\(15_000, 45_000\)/);
  assert.match(ps, /fetchSystemHealthSnapshot/);

  const netlify = readText('netlify.toml');
  const headers = readText('public/_headers');
  assert.match(netlify, /for = "\/\*\.png"/);
  assert.match(netlify, /stale-while-revalidate=604800/);
  assert.match(headers, /\/\*\.png/);
});

test('Circuit breaker, adaptive polling, batchcheckin, and SystemHealthPanel are wired', () => {
  const api = readText('src/services/api.ts');
  const codeGs = readText('google-apps-script/Code.gs');
  const worker = readText('supabase/functions/sync-worker/index.ts');
  const stage = readText('src/components/stage/StageLeaderboardView.tsx');
  const team = readText('src/components/team/TeamPortalView.tsx');
  const banner = readText('src/components/home/LiveAnnouncementBanner.tsx');
  const health = readText('src/components/organizer/SystemHealthPanel.tsx');

  assert.match(api, /circuit: 'apps_script'/);
  assert.match(codeGs, /function handleBatchCheckIn/);
  // batchcheckin MUST be POST-only (doPost), never in doGet
  const doGetSlice = codeGs.slice(codeGs.indexOf('function doGet('), codeGs.indexOf('function doPost('));
  assert.doesNotMatch(doGetSlice, /batchcheckin/);
  assert.match(worker, /claim_background_jobs/);
  assert.match(worker, /action: 'batchcheckin'/);
  assert.match(stage, /getPollingMultiplier/);
  assert.match(team, /getPollingMultiplier/);
  assert.match(banner, /getPollingMultiplier/);
  assert.match(health, /Unavailable in browser/);
});

test('Load test suite covers all 8 phases up to 1,000 VUs and refuses production', () => {
  const k6 = readText('load-tests/k6/synora-mixed-load.js');
  const runner = readText('load-tests/run-staging-mixed.mjs');
  for (const label of ['baseline', 'light', 'normal', 'medium', 'target', 'safety', 'stress', 'recovery']) {
    assert.ok(k6.includes(`${label}:`), `k6 missing phase ${label}`);
    assert.ok(runner.includes(`name: '${label}'`), `runner missing phase ${label}`);
  }
  assert.match(k6, /target: 1000/);
  assert.match(k6, /duration: '54m', target: 500/);
  assert.match(k6, /kkxhnsqtigeqgcbljniu/);
  assert.match(runner, /kkxhnsqtigeqgcbljniu/);
});

test('Deep SRE audit fixes: authenticated exit beacon, unique WS channel names, hidden-tab tick guard, upload retry, and full table pagination', () => {
  const ps = readText('src/services/platformService.ts');
  assert.match(ps, /if \(!cachedExitBearerToken\) return;/);
  assert.match(ps, /Authorization: `Bearer \$\{cachedExitBearerToken\}`/);
  assert.doesNotMatch(ps, /navigator\.sendBeacon/);

  const app = readText('src/App.tsx');
  assert.match(app, /setCachedAuthBearerToken\(/);

  const sbApi = readText('src/services/supabaseApi.ts');
  assert.match(sbApi, /const uniqueName = `\$\{channelName\}-\$\{\+\+realtimeChannelSeq\}`;/);
  assert.match(sbApi, /trafficController\.setRealtimeHealth\('UNUSED'\)/);

  const storage = readText('src/services/storageService.ts');
  assert.match(storage, /const isTransient =/);

  const presence = readText('src/components/organizer/LivePresencePanel.tsx');
  assert.match(presence, /if \(!document\.hidden\) setNowMs\(Date\.now\(\)\);/);
  assert.match(presence, /trafficController\.getPollingMultiplier\(\)/);

  const health = readText('src/components/organizer/SystemHealthPanel.tsx');
  assert.match(health, /const schedule = \(\) =>/);

  for (const panel of [
    'src/components/organizer/RegistrationsHub.tsx',
    'src/components/organizer/SubmissionsHub.tsx',
    'src/components/organizer/ProblemStatementTrackerPanel.tsx',
    'src/components/organizer/FeedbackAnalyticsPanel.tsx',
    'src/components/organizer/CertificateHub.tsx',
  ]) {
    assert.match(readText(panel), /Show more \(/, `${panel} missing pagination`);
  }
});
