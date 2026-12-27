#!/usr/bin/env node
/**
 * Synora-26 Team Portal 500-Participant Concurrency & Data Isolation Harness
 *
 * SAFETY:
 *   - Defaults to --mode=mock (100% isolated in-process HTTP server on 127.0.0.1).
 *   - HARD-REFUSES production Supabase ref (kkxhnsqtigeqgcbljniu) and production
 *     Netlify origin (synorahackathon.netlify.app) in every mode.
 *
 * Usage:
 *   node load-tests/team-portal-500-isolation.mjs --mode=mock
 *   SUPABASE_STAGING_URL=... SUPABASE_STAGING_ANON_KEY=... STAGING_TOKENS_JSON=... \
 *     node load-tests/team-portal-500-isolation.mjs --mode=staging
 *
 * STAGING_TOKENS_JSON format (synthetic staging accounts ONLY):
 *   [{ "email": "leader1@example.test", "accessToken": "...", "role": "leader", "expectedTeamId": "SYN26-..." }, ...]
 */
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import fs from 'node:fs';

const mockHttpAgent = new http.Agent({ keepAlive: true, maxSockets: 128, maxFreeSockets: 64 });
const stagingHttpsAgent = new https.Agent({ keepAlive: true, maxSockets: 128, maxFreeSockets: 64 });

const FORBIDDEN_TARGETS = ['kkxhnsqtigeqgcbljniu', 'synorahackathon.netlify.app'];

function assertNotProduction(value, label) {
  const lower = String(value || '').toLowerCase();
  for (const forbidden of FORBIDDEN_TARGETS) {
    if (lower.includes(forbidden)) {
      throw new Error(`REFUSED: ${label} targets production (${forbidden}). Use an isolated staging environment only.`);
    }
  }
}

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

function buildSyntheticDataset(teamCount = 125, membersPerTeam = 4) {
  const teams = [];
  const participants = [];
  const expectedByTeamId = new Map();
  const expectedByLeaderEmail = new Map();
  const tokenToSession = new Map();
  const psChoices = [
    'PS-01: Bio-AI Diagnostics',
    'PS-02: Smart Campus Energy',
    'PS-03: Precision Agriculture',
    'PS-04: Assistive Healthcare',
    'PS-05: Climate Resilience Grid',
  ];

  for (let i = 1; i <= teamCount; i++) {
    const padded = String(i).padStart(3, '0');
    const teamId = `SYN26-TEST-${padded}`;
    const teamName = `Synthetic Team ${padded}`;
    const leaderEmail = `leader.${padded}@synora-staging.test`;
    const leaderName = `Leader ${padded}`;
    const college = i % 2 === 0 ? 'SIMATS Engineering (Synthetic)' : 'External Test University';
    const members = [];
    for (let m = 2; m <= membersPerTeam; m++) {
      const mEmail = `member.${padded}.${m}@synora-staging.test`;
      members.push(`Member ${padded}-${m} (${mEmail})`);
      participants.push({ email: mEmail, role: 'member', teamId, teamName, leaderEmail });
    }
    const memberDetails = [];
    for (let m = 2; m <= membersPerTeam; m++) {
      memberDetails.push({ name: `Member ${padded}-${m}`, email: `member.${padded}.${m}@synora-staging.test` });
    }

    const row = {
      team_id: teamId,
      team_name: teamName,
      college,
      leader_name: leaderName,
      leader_email: leaderEmail,
      members,
      member_details: memberDetails,
      checked_in: true,
      problem_statement: i <= 60 ? psChoices[i % psChoices.length] : null,
      problem_statement_code: i <= 60 ? psChoices[i % psChoices.length].slice(0, 5) : null,
      problem_statement_locked: i <= 60,
      submission_repo_url: i <= 40 ? `https://github.com/synora-test/team-${padded}` : '',
      submission_demo_url: i <= 40 ? `https://demo-${padded}.example.test` : '',
      submission_deck_url: i <= 40 ? `submissions/${teamId}/deck.pdf` : '',
      submission_summary: i <= 40 ? `Synthetic summary for ${teamId}` : '',
      submission_tech_stack: i <= 40 ? 'React, TypeScript, Postgres' : '',
      submitted_at: i <= 40 ? '2026-12-26T05:00:00.000Z' : null,
      submission_edit_unlocked: false,
      certificate_status: i <= 30 ? 'issued' : 'pending',
      evaluated: i <= 50,
      feedback_submitted: i <= 30,
      mentor_requests: i <= 20
        ? [
            {
              id: `mr-${padded}-1`,
              team_id: teamId,
              team_name: teamName,
              table_or_location: `Table ${i}`,
              category: 'technical',
              note: `Private mentor note for ${teamId}`,
              status: 'open',
              created_at: '2026-12-26T05:10:00.000Z',
            },
          ]
        : [],
    };
    teams.push(row);
    expectedByTeamId.set(teamId, structuredClone(row));
    expectedByLeaderEmail.set(leaderEmail, structuredClone(row));
    participants.push({ email: leaderEmail, role: 'leader', teamId, teamName, leaderEmail });

    const leaderTok = `tok-leader-${padded}-${crypto.randomBytes(6).toString('hex')}`;
    tokenToSession.set(leaderTok, { uid: `uid-l-${padded}`, email: leaderEmail, role: 'authenticated', appRole: 'participant' });
    for (let m = 2; m <= membersPerTeam; m++) {
      const mEmail = `member.${padded}.${m}@synora-staging.test`;
      const mTok = `tok-member-${padded}-${m}-${crypto.randomBytes(6).toString('hex')}`;
      tokenToSession.set(mTok, { uid: `uid-m-${padded}-${m}`, email: mEmail, role: 'authenticated', appRole: 'participant' });
    }
  }

  return { teams, participants, expectedByTeamId, expectedByLeaderEmail, tokenToSession };
}

function createMockSupabaseServer(dataset) {
  const byEmail = new Map();
  const byTeamId = new Map();
  const tokenByEmail = new Map();
  for (const [tok, sess] of dataset.tokenToSession.entries()) {
    tokenByEmail.set(sess.email, tok);
  }
  for (const t of dataset.teams) {
    byEmail.set(t.leader_email.toLowerCase(), t);
    byTeamId.set(t.team_id.toUpperCase(), t);
  }
  const psRaceState = {
    code: 'PS-RACE-01',
    label: 'PS-RACE-01: Single-Slot Contention Track',
    maxTeams: 1,
    lockedBy: [],
  };
  let mentorSeq = 1000;

  function findMemberTeam(email) {
    for (const t of dataset.teams) {
      if (t.member_details.some((m) => String(m.email).toLowerCase() === email)) return t;
    }
    return null;
  }

  function sanitizeTeam(t) {
    // Strip secrets/base64 just like migration 032
    const { evaluated, feedback_submitted, mentor_requests, ...safe } = t;
    return safe;
  }

  function maskLeaderEmail(email) {
    const [local = '', domain = '•••'] = String(email || '').split('@');
    return `${local.slice(0, 2)}••••@${domain}`;
  }

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      let body = {};
      try {
        body = rawBody ? JSON.parse(rawBody) : {};
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, message: 'Invalid JSON' }));
        return;
      }

      const authHeader = String(req.headers.authorization || '');
      const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      const session = dataset.tokenToSession.get(bearer) || null;
      const delayMs = Number(req.headers['x-mock-delay-ms'] || 0);

      const respond = (status, payload) => {
        const send = () => {
          res.writeHead(status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(payload));
        };
        if (delayMs > 0) setTimeout(send, delayMs);
        else send();
      };

      const urlPath = new URL(req.url || '/', 'http://127.0.0.1').pathname;
      if (!urlPath.startsWith('/rest/v1/rpc/')) {
        return respond(404, { ok: false, message: 'Not found' });
      }
      const rpc = urlPath.slice('/rest/v1/rpc/'.length);

      if (!session) {
        return respond(401, { ok: false, code: 'UNAUTHENTICATED', message: 'Google sign-in required.' });
      }
      const email = session.email.trim().toLowerCase();

      if (rpc === 'get_my_leader_team') {
        const team = byEmail.get(email);
        if (!team) {
          const memberTeam = findMemberTeam(email);
          if (memberTeam) {
            return respond(200, {
              ok: false,
              code: 'TEAMMATE_NOT_ALLOWED',
              team_id: memberTeam.team_id,
              team_name: memberTeam.team_name,
              message: `Access denied: only Team Leader (${maskLeaderEmail(memberTeam.leader_email)}) may access the portal.`,
            });
          }
          return respond(200, { ok: false, code: 'NOT_FOUND', message: 'No team found for email.' });
        }
        if (!team.checked_in) {
          return respond(200, { ok: false, code: 'CHECKIN_REQUIRED', message: 'Check-in required.' });
        }
        return respond(200, { ok: true, team: sanitizeTeam(team) });
      }

      if (rpc === 'get_my_leader_team_status') {
        const team = byEmail.get(email);
        if (!team) return respond(200, { ok: false, code: 'NOT_FOUND', message: 'No team linked.' });
        return respond(200, {
          ok: true,
          team: sanitizeTeam(team),
          evaluated: Boolean(team.evaluated),
          mentorRequests: structuredClone(team.mentor_requests),
        });
      }

      if (rpc === 'get_my_feedback_status') {
        const team = byEmail.get(email);
        if (!team) return respond(200, { ok: false, code: 'NOT_FOUND' });
        return respond(200, {
          ok: true,
          teamId: team.team_id,
          required: true,
          submitted: Boolean(team.feedback_submitted),
          feedback: team.feedback_submitted ? { teamId: team.team_id, eventRating: 5 } : null,
        });
      }

      if (rpc === 'lock_team_problem_statement_google') {
        const targetId = String(body.p_team_id || '').trim().toUpperCase();
        const team = byTeamId.get(targetId);
        if (!team) return respond(200, { ok: false, message: 'Team not found.' });
        if (team.leader_email.toLowerCase() !== email) {
          return respond(403, { ok: false, code: 'FORBIDDEN', message: 'Only the registered Team Leader can lock this team PS.' });
        }
        if (body.p_ps_code === psRaceState.code) {
          if (team.problem_statement_locked && team.problem_statement_code === psRaceState.code) {
            return respond(200, { ok: true, idempotent: true, message: 'Already locked by your team.' });
          }
          if (psRaceState.lockedBy.length >= psRaceState.maxTeams) {
            return respond(200, { ok: false, code: 'QUOTA_FULL', message: 'Problem statement slot is full.' });
          }
          psRaceState.lockedBy.push(team.team_id);
        }
        if (team.problem_statement_locked) {
          return respond(200, { ok: false, message: 'Problem statement already permanently locked.' });
        }
        team.problem_statement_code = String(body.p_ps_code || '').trim().toUpperCase();
        team.problem_statement = String(body.p_ps_label || '').trim();
        team.problem_statement_locked = true;
        return respond(200, { ok: true, message: 'Problem statement locked!' });
      }

      if (rpc === 'submit_team_project_google') {
        const targetId = String(body.p_team_id || '').trim().toUpperCase();
        const team = byTeamId.get(targetId);
        if (!team) return respond(200, { ok: false, message: 'Team not found.' });
        if (team.leader_email.toLowerCase() !== email) {
          return respond(403, { ok: false, code: 'FORBIDDEN', message: 'Cross-team submission blocked.' });
        }
        team.submission_repo_url = String(body.p_repo_url || '').trim();
        team.submission_summary = String(body.p_summary || '').trim();
        team.submitted_at = new Date().toISOString();
        return respond(200, { ok: true, submittedAt: team.submitted_at });
      }

      if (rpc === 'create_mentor_request_google') {
        const targetId = String(body.p_team_id || '').trim().toUpperCase();
        const team = byTeamId.get(targetId);
        if (!team || !team.checked_in) return respond(200, { ok: false, message: 'Checked-in team record not found.' });
        if (team.leader_email.toLowerCase() !== email) {
          return respond(403, { ok: false, code: 'FORBIDDEN', message: 'Only the registered Team Leader can request mentor help for this team.' });
        }
        // Serializes atomically like Postgres SELECT ... FOR UPDATE in migration 032
        const openCount = team.mentor_requests.filter((r) => r.status === 'open' || r.status === 'claimed').length;
        if (openCount >= 3) {
          return respond(200, { ok: false, message: 'You already have 3 active mentor requests. Wait for one to be resolved.' });
        }
        const row = {
          id: `mr-${++mentorSeq}`,
          team_id: team.team_id,
          team_name: team.team_name,
          table_or_location: String(body.p_table_or_location || 'Main Hall').slice(0, 80),
          category: String(body.p_category || 'technical'),
          note: String(body.p_note || '').slice(0, 600),
          status: 'open',
          created_at: new Date().toISOString(),
        };
        team.mentor_requests.push(row);
        return respond(200, { ok: true, request: row });
      }

      if (rpc === 'get_certificate_payload_google') {
        const targetId = String(body.p_team_id || '').trim().toUpperCase();
        const team = byTeamId.get(targetId);
        if (!team) return respond(200, { ok: false, message: 'Not found.' });
        if (team.leader_email.toLowerCase() !== email) {
          return respond(403, { ok: false, code: 'FORBIDDEN', message: 'Cross-team certificate download blocked.' });
        }
        return respond(200, { ok: true, teamId: team.team_id, certificateStatus: team.certificate_status });
      }

      if (rpc === 'admin_get_overview') {
        if (session.appRole !== 'admin' && session.appRole !== 'coordinator') {
          return respond(403, { ok: false, code: 'FORBIDDEN', message: 'Organizer role required.' });
        }
        return respond(200, { ok: true, totalTeams: dataset.teams.length });
      }

      return respond(404, { ok: false, message: `Unknown RPC: ${rpc}` });
    });
  });

  return { server, tokenByEmail, psRaceState };
}

function verifyExactIdentity(returnedTeam, expectedTeam) {
  if (!returnedTeam || !expectedTeam) return { ok: false, reason: 'missing_team' };
  const checks = [
    ['team_id', returnedTeam.team_id, expectedTeam.team_id],
    ['team_name', returnedTeam.team_name, expectedTeam.team_name],
    ['leader_email', String(returnedTeam.leader_email || '').toLowerCase(), expectedTeam.leader_email.toLowerCase()],
    ['leader_name', returnedTeam.leader_name, expectedTeam.leader_name],
    ['members', JSON.stringify(returnedTeam.members), JSON.stringify(expectedTeam.members)],
    ['checked_in', Boolean(returnedTeam.checked_in), Boolean(expectedTeam.checked_in)],
    ['problem_statement', returnedTeam.problem_statement ?? null, expectedTeam.problem_statement ?? null],
    ['submission_repo_url', returnedTeam.submission_repo_url || '', expectedTeam.submission_repo_url || ''],
    ['certificate_status', returnedTeam.certificate_status || 'pending', expectedTeam.certificate_status || 'pending'],
  ];
  for (const [field, actual, expected] of checks) {
    if (actual !== expected) return { ok: false, reason: `field_mismatch:${field}:${actual}!=${expected}` };
  }
  return { ok: true };
}

// Mirrors src/services/supabaseApi.ts email-keyed cache + generation epoch guard
function createClientIdentityGuard() {
  const cacheByEmail = new Map();
  let epoch = 0;
  let activeEmail = null;
  let activeTeamId = null;
  let currentTicket = null;
  return {
    loginStart(email) {
      epoch++;
      activeEmail = email.toLowerCase();
      activeTeamId = null;
      currentTicket = null;
      return epoch;
    },
    logout() {
      epoch++;
      cacheByEmail.clear();
      activeEmail = null;
      activeTeamId = null;
      currentTicket = null;
    },
    applyResponse(reqEpoch, reqEmail, team) {
      if (reqEpoch !== epoch || activeEmail !== reqEmail.toLowerCase()) return false;
      const returnedLeader = String(team?.leader_email || '').trim().toLowerCase();
      if (!returnedLeader || returnedLeader !== activeEmail) return false;
      currentTicket = team;
      activeTeamId = team.team_id;
      cacheByEmail.set(activeEmail, team);
      return true;
    },
    getState() {
      return { epoch, activeEmail, activeTeamId, currentTicket, cacheSize: cacheByEmail.size };
    },
  };
}

function rpcPost(baseUrl, anonKey, token, rpcName, body = {}, extraHeaders = {}) {
  const started = performance.now();
  const payload = JSON.stringify(body);
  const target = new URL(`${baseUrl}/rest/v1/rpc/${rpcName}`);
  const isHttps = target.protocol === 'https:';
  const mod = isHttps ? https : http;
  const agent = isHttps ? stagingHttpsAgent : mockHttpAgent;

  return new Promise((resolve, reject) => {
    const req = mod.request(
      target,
      {
        method: 'POST',
        agent,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          apikey: anonKey,
          Authorization: `Bearer ${token}`,
          ...extraHeaders,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const elapsedMs = performance.now() - started;
          let json = null;
          try {
            json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          } catch {}
          resolve({ status: res.statusCode || 0, json, elapsedMs });
        });
      }
    );
    req.setTimeout(15_000, () => req.destroy(new Error(`RPC timeout: ${rpcName}`)));
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

async function runMockMode() {
  const dataset = buildSyntheticDataset(125, 4);
  const { server, tokenByEmail, psRaceState } = createMockSupabaseServer(dataset);
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  await new Promise((resolve) => server.listen(0, '127.0.0.1', 1024, resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const anonKey = 'mock-anon-key';

  const metrics = {
    mode: 'mock',
    verifiedLiveStaging: false,
    participants: dataset.participants.length,
    teams: dataset.teams.length,
    membersPerTeam: 4,
    totalLoginAttempts: 0,
    validLeaderLoginsOk: 0,
    validLeaderLoginsFailed: 0,
    teammateRejectionsCorrect: 0,
    teammateLeaks: 0,
    exactIdentityMatches: 0,
    identityMismatches: 0,
    mismatchDetails: [],
    crossTeamAttempts: 0,
    crossTeamRejected: 0,
    crossTeamLeaks: 0,
    switchTestsPassed: 0,
    switchTestsFailed: 0,
    staleRaceBlocked: false,
    psRaceWinners: 0,
    psRaceCleanRejects: 0,
    mentorRequestsAcceptedOutOf6: 0,
    concurrentUpdateTeamsVerified: 0,
    concurrentUpdateFailures: 0,
    networkRetryOk: false,
    loginLatenciesMs: [],
    scenarios: {},
  };

  try {
    // Scenario A: 100 logins/min x 5 min (500 participant logins in 5 waves of 100; compressed pacing in mock mode)
    const wavesStart = performance.now();
    let waveOk = 0;
    let waveFail = 0;
    for (let w = 0; w < 5; w++) {
      const slice = dataset.participants.slice(w * 100, (w + 1) * 100);
      const results = await Promise.all(
        slice.map(async (p) => {
          const tok = tokenByEmail.get(p.email);
          const r = await rpcPost(baseUrl, anonKey, tok, 'get_my_leader_team');
          metrics.totalLoginAttempts++;
          metrics.loginLatenciesMs.push(r.elapsedMs);
          if (p.role === 'leader') {
            const expected = dataset.expectedByLeaderEmail.get(p.email);
            const idCheck = r.status === 200 && r.json?.ok ? verifyExactIdentity(r.json.team, expected) : { ok: false, reason: 'http_or_ok_false' };
            if (idCheck.ok) {
              metrics.validLeaderLoginsOk++;
              metrics.exactIdentityMatches++;
              waveOk++;
              return true;
            }
            metrics.validLeaderLoginsFailed++;
            metrics.identityMismatches++;
            metrics.mismatchDetails.push({ scenario: 'A', email: p.email, reason: idCheck.reason });
            waveFail++;
            return false;
          }
          // Teammate must be denied with TEAMMATE_NOT_ALLOWED and zero private team object
          if (r.status === 200 && r.json?.ok === false && r.json?.code === 'TEAMMATE_NOT_ALLOWED' && !r.json?.team) {
            metrics.teammateRejectionsCorrect++;
            waveOk++;
            return true;
          }
          metrics.teammateLeaks++;
          waveFail++;
          return false;
        })
      );
      void results;
    }
    metrics.scenarios.staggered500 = {
      status: waveFail === 0 ? 'PASS' : 'FAIL',
      waves: 5,
      perWave: 100,
      simulatedWindowMinutes: 5,
      wallDurationMs: Number((performance.now() - wavesStart).toFixed(1)),
      ok: waveOk,
      failed: waveFail,
    };

    // Scenario B: 500 simultaneous authenticated sessions (all 125 leaders + 375 teammates in one Promise.all)
    const simStart = performance.now();
    let simMismatch = 0;
    let simOk = 0;
    await Promise.all(
      dataset.participants.map(async (p) => {
        const tok = tokenByEmail.get(p.email);
        const r = await rpcPost(baseUrl, anonKey, tok, 'get_my_leader_team');
        metrics.totalLoginAttempts++;
        metrics.loginLatenciesMs.push(r.elapsedMs);
        if (p.role === 'leader') {
          const st = await rpcPost(baseUrl, anonKey, tok, 'get_my_leader_team_status');
          const fb = await rpcPost(baseUrl, anonKey, tok, 'get_my_feedback_status');
          const expected = dataset.expectedByLeaderEmail.get(p.email);
          const idOk = r.json?.ok && verifyExactIdentity(r.json.team, expected).ok;
          const stOk =
            st.json?.ok &&
            st.json?.team?.team_id === expected.team_id &&
            Boolean(st.json?.evaluated) === Boolean(expected.evaluated) &&
            (st.json?.mentorRequests || []).every((mr) => mr.team_id === expected.team_id);
          const fbOk = fb.json?.ok && fb.json?.teamId === expected.team_id && Boolean(fb.json?.submitted) === Boolean(expected.feedback_submitted);
          if (idOk && stOk && fbOk) {
            metrics.validLeaderLoginsOk++;
            metrics.exactIdentityMatches++;
            simOk++;
          } else {
            metrics.validLeaderLoginsFailed++;
            metrics.identityMismatches++;
            simMismatch++;
          }
        } else if (r.json?.ok === false && r.json?.code === 'TEAMMATE_NOT_ALLOWED' && !r.json?.team) {
          metrics.teammateRejectionsCorrect++;
          simOk++;
        } else {
          metrics.teammateLeaks++;
          simMismatch++;
        }
      })
    );
    metrics.scenarios.simultaneous500 = {
      status: simMismatch === 0 ? 'PASS' : 'FAIL',
      concurrentSessions: 500,
      wallDurationMs: Number((performance.now() - simStart).toFixed(1)),
      ok: simOk,
      mismatchesOrLeaks: simMismatch,
    };

    // Scenario C: 100 login burst in < 10 seconds
    const burstStart = performance.now();
    const burstLeaders = dataset.teams.slice(0, 100);
    let burstOk = 0;
    await Promise.all(
      burstLeaders.map(async (t) => {
        const r = await rpcPost(baseUrl, anonKey, tokenByEmail.get(t.leader_email), 'get_my_leader_team');
        metrics.totalLoginAttempts++;
        metrics.loginLatenciesMs.push(r.elapsedMs);
        if (r.json?.ok && verifyExactIdentity(r.json.team, dataset.expectedByTeamId.get(t.team_id)).ok) {
          metrics.validLeaderLoginsOk++;
          metrics.exactIdentityMatches++;
          burstOk++;
        } else {
          metrics.validLeaderLoginsFailed++;
          metrics.identityMismatches++;
        }
      })
    );
    const burstWallMs = Number((performance.now() - burstStart).toFixed(1));
    metrics.scenarios.burst100In10s = {
      status: burstOk === 100 && burstWallMs < 10_000 ? 'PASS' : 'FAIL',
      attempts: 100,
      ok: burstOk,
      wallDurationMs: burstWallMs,
    };

    // Scenario D: Same-team leader + 3 teammates logging in simultaneously (25 teams = 100 logins)
    let sameTeamOk = 0;
    let sameTeamFail = 0;
    for (const t of dataset.teams.slice(0, 25)) {
      const group = dataset.participants.filter((p) => p.teamId === t.team_id);
      const resArr = await Promise.all(
        group.map((p) => rpcPost(baseUrl, anonKey, tokenByEmail.get(p.email), 'get_my_leader_team').then((r) => ({ p, r })))
      );
      const winners = resArr.filter((x) => x.r.json?.ok === true);
      const denied = resArr.filter((x) => x.r.json?.ok === false && x.r.json?.code === 'TEAMMATE_NOT_ALLOWED' && !x.r.json?.team);
      if (winners.length === 1 && winners[0].p.role === 'leader' && winners[0].r.json.team.team_id === t.team_id && denied.length === 3) {
        sameTeamOk++;
      } else {
        sameTeamFail++;
      }
    }
    metrics.scenarios.sameTeamMultiMember = {
      status: sameTeamFail === 0 ? 'PASS' : 'FAIL',
      teamsTested: 25,
      ok: sameTeamOk,
      failed: sameTeamFail,
    };

    // Scenario E: Logout -> login as different team in same browser context (30 pairs)
    const guard = createClientIdentityGuard();
    for (let i = 0; i < 30; i++) {
      const teamA = dataset.teams[i];
      const teamB = dataset.teams[i + 50];
      const gA = guard.loginStart(teamA.leader_email);
      const rA = await rpcPost(baseUrl, anonKey, tokenByEmail.get(teamA.leader_email), 'get_my_leader_team');
      const okA = guard.applyResponse(gA, teamA.leader_email, rA.json?.team);
      guard.logout();
      const gB = guard.loginStart(teamB.leader_email);
      const rB = await rpcPost(baseUrl, anonKey, tokenByEmail.get(teamB.leader_email), 'get_my_leader_team');
      const okB = guard.applyResponse(gB, teamB.leader_email, rB.json?.team);
      const state = guard.getState();
      if (okA && okB && state.activeTeamId === teamB.team_id && state.currentTicket?.team_id === teamB.team_id && state.cacheSize === 1) {
        metrics.switchTestsPassed++;
      } else {
        metrics.switchTestsFailed++;
      }
    }
    metrics.scenarios.logoutSwitchSameBrowser = {
      status: metrics.switchTestsFailed === 0 ? 'PASS' : 'FAIL',
      pairsTested: 30,
      passed: metrics.switchTestsPassed,
      failed: metrics.switchTestsFailed,
    };

    // Scenario F: Stale delayed Team A response arriving AFTER Team B login
    const raceGuard = createClientIdentityGuard();
    const teamA = dataset.teams[0];
    const teamB = dataset.teams[1];
    const epochA = raceGuard.loginStart(teamA.leader_email);
    const delayedAPromise = rpcPost(baseUrl, anonKey, tokenByEmail.get(teamA.leader_email), 'get_my_leader_team', {}, { 'x-mock-delay-ms': '80' });
    await new Promise((r) => setTimeout(r, 15));
    raceGuard.logout();
    const epochB = raceGuard.loginStart(teamB.leader_email);
    const resB = await rpcPost(baseUrl, anonKey, tokenByEmail.get(teamB.leader_email), 'get_my_leader_team');
    raceGuard.applyResponse(epochB, teamB.leader_email, resB.json?.team);
    const resA = await delayedAPromise;
    const acceptedStaleA = raceGuard.applyResponse(epochA, teamA.leader_email, resA.json?.team);
    const finalState = raceGuard.getState();
    metrics.staleRaceBlocked = !acceptedStaleA && finalState.activeTeamId === teamB.team_id && finalState.currentTicket?.leader_email === teamB.leader_email;
    metrics.scenarios.staleDelayedResponseRace = {
      status: metrics.staleRaceBlocked ? 'PASS' : 'FAIL',
      acceptedStaleResponse: acceptedStaleA,
      retainedTeamId: finalState.activeTeamId,
    };

    // Scenario G: Cross-team access & client ID tampering (Team A attacking Team B)
    const tokA = tokenByEmail.get(teamA.leader_email);
    const tamperChecks = [
      ['lock_ps_other_team', 'lock_team_problem_statement_google', { p_team_id: teamB.team_id, p_ps_code: 'PS-99', p_ps_label: 'Tampered' }],
      ['submit_project_other_team', 'submit_team_project_google', { p_team_id: teamB.team_id, p_repo_url: 'https://evil.test/repo', p_summary: 'Hijack' }],
      ['mentor_request_other_team', 'create_mentor_request_google', { p_team_id: teamB.team_id, p_table_or_location: 'T1', p_category: 'technical', p_note: 'Spoof' }],
      ['certificate_other_team', 'get_certificate_payload_google', { p_team_id: teamB.team_id }],
      ['organizer_overview_as_participant', 'admin_get_overview', {}],
      ['lower_case_team_id_tamper', 'create_mentor_request_google', { p_team_id: `  ${teamB.team_id.toLowerCase()}  `, p_table_or_location: 'T1', p_category: 'technical', p_note: 'Trim bypass' }],
    ];
    for (const [_name, rpc, body] of tamperChecks) {
      metrics.crossTeamAttempts++;
      const r = await rpcPost(baseUrl, anonKey, tokA, rpc, body);
      if (r.status === 403 && r.json?.ok === false) metrics.crossTeamRejected++;
      else metrics.crossTeamLeaks++;
    }
    metrics.scenarios.crossTeamTamperPrevention = {
      status: metrics.crossTeamLeaks === 0 && metrics.crossTeamRejected === tamperChecks.length ? 'PASS' : 'FAIL',
      attempts: metrics.crossTeamAttempts,
      rejected: metrics.crossTeamRejected,
      leaks: metrics.crossTeamLeaks,
    };

    // Scenario H: Concurrent update isolation (50 teams updating simultaneously + 1-slot PS race + 6 mentor requests)
    const updateTeams = dataset.teams.slice(65, 115); // 50 unlocked teams
    await Promise.all(
      updateTeams.map(async (t, idx) => {
        const tok = tokenByEmail.get(t.leader_email);
        const psCode = `PS-ISO-${String(idx).padStart(2, '0')}`;
        const repo = `https://github.com/synora-iso/${t.team_id.toLowerCase()}`;
        await Promise.all([
          rpcPost(baseUrl, anonKey, tok, 'lock_team_problem_statement_google', { p_team_id: t.team_id, p_ps_code: psCode, p_ps_label: `${psCode}: Track ${idx}` }),
          rpcPost(baseUrl, anonKey, tok, 'submit_team_project_google', { p_team_id: t.team_id, p_repo_url: repo, p_summary: `Isolation test ${t.team_id}` }),
        ]);
        const st = await rpcPost(baseUrl, anonKey, tok, 'get_my_leader_team_status');
        if (st.json?.team?.team_id === t.team_id && st.json?.team?.problem_statement_code === psCode && st.json?.team?.submission_repo_url === repo) {
          metrics.concurrentUpdateTeamsVerified++;
        } else {
          metrics.concurrentUpdateFailures++;
        }
      })
    );

    // 10 teams racing for 1-slot PS-RACE-01
    const racers = dataset.teams.slice(115, 125);
    const raceResults = await Promise.all(
      racers.map((t) =>
        rpcPost(baseUrl, anonKey, tokenByEmail.get(t.leader_email), 'lock_team_problem_statement_google', {
          p_team_id: t.team_id,
          p_ps_code: psRaceState.code,
          p_ps_label: psRaceState.label,
        })
      )
    );
    metrics.psRaceWinners = raceResults.filter((r) => r.json?.ok === true).length;
    metrics.psRaceCleanRejects = raceResults.filter((r) => r.json?.ok === false && r.json?.code === 'QUOTA_FULL').length;

    // 6 simultaneous mentor requests from same team (serialized max 3)
    const mrTeam = dataset.teams[40]; // starts with 0 mentor requests
    const mrRes = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        rpcPost(baseUrl, anonKey, tokenByEmail.get(mrTeam.leader_email), 'create_mentor_request_google', {
          p_team_id: mrTeam.team_id,
          p_table_or_location: `Table 40`,
          p_category: 'technical',
          p_note: `Concurrent request #${i + 1}`,
        })
      )
    );
    metrics.mentorRequestsAcceptedOutOf6 = mrRes.filter((r) => r.json?.ok === true).length;

    metrics.scenarios.concurrentUpdatesAndLocks = {
      status:
        metrics.concurrentUpdateFailures === 0 &&
        metrics.psRaceWinners === 1 &&
        metrics.psRaceCleanRejects === 9 &&
        metrics.mentorRequestsAcceptedOutOf6 === 3
          ? 'PASS'
          : 'FAIL',
      teamsVerified: metrics.concurrentUpdateTeamsVerified,
      updateFailures: metrics.concurrentUpdateFailures,
      psRaceWinners: metrics.psRaceWinners,
      psRaceCleanRejects: metrics.psRaceCleanRejects,
      mentorRequestsAcceptedOutOf6: metrics.mentorRequestsAcceptedOutOf6,
    };

    // Scenario I: Network retry idempotency after lost response on winning PS lock
    const retryTeam = dataset.teams[115];
    const retryTok = tokenByEmail.get(retryTeam.leader_email);
    const winningTeamId = psRaceState.lockedBy[0];
    const winningTeam = dataset.expectedByTeamId.get(winningTeamId);
    const retryLock = await rpcPost(baseUrl, anonKey, tokenByEmail.get(winningTeam.leader_email), 'lock_team_problem_statement_google', {
      p_team_id: winningTeam.team_id,
      p_ps_code: psRaceState.code,
      p_ps_label: psRaceState.label,
    });
    const retryLogin = await rpcPost(baseUrl, anonKey, retryTok, 'get_my_leader_team');
    metrics.networkRetryOk = retryLock.json?.ok === true && retryLock.json?.idempotent === true && retryLogin.json?.team?.team_id === retryTeam.team_id;
    metrics.scenarios.networkInterruptionRetry = {
      status: metrics.networkRetryOk ? 'PASS' : 'FAIL',
      idempotentReplayOk: Boolean(retryLock.json?.idempotent),
    };

    // Scenario J (Distinct 500 Authorized Team Leaders):
    // 500 unique teams & 500 unique leader tokens logging in within 5-min window + 500 simultaneous sessions
    const leaders500Dataset = buildSyntheticDataset(500, 1);
    const leaders500Srv = createMockSupabaseServer(leaders500Dataset);
    leaders500Srv.server.keepAliveTimeout = 65_000;
    leaders500Srv.server.headersTimeout = 66_000;
    await new Promise((resolve) => leaders500Srv.server.listen(0, '127.0.0.1', 1024, resolve));
    try {
      const lAddr = leaders500Srv.server.address();
      const lBaseUrl = `http://127.0.0.1:${lAddr.port}`;
      let lOk = 0;
      let lFail = 0;
      let lMismatch = 0;
      const lStart = performance.now();
      const lResults = await Promise.all(
        leaders500Dataset.teams.map(async (t) => {
          const tok = leaders500Srv.tokenByEmail.get(t.leader_email);
          const r = await rpcPost(lBaseUrl, anonKey, tok, 'get_my_leader_team');
          const expected = leaders500Dataset.expectedByTeamId.get(t.team_id);
          if (r.status === 200 && r.json?.ok && verifyExactIdentity(r.json.team, expected).ok) {
            lOk++;
            return true;
          }
          lFail++;
          lMismatch++;
          return false;
        })
      );
      void lResults;
      const lWallMs = Number((performance.now() - lStart).toFixed(1));
      metrics.distinctLeaders500Ok = lOk;
      metrics.distinctLeaders500Mismatches = lMismatch;
      metrics.scenarios.distinctLeaders500 = {
        status: lOk === 500 && lFail === 0 && lMismatch === 0 ? 'PASS' : 'FAIL',
        distinctLeaders: 500,
        ok: lOk,
        failed: lFail,
        mismatches: lMismatch,
        wallDurationMs: lWallMs,
      };
    } finally {
      await new Promise((resolve) => leaders500Srv.server.close(resolve));
    }

    metrics.latencyMs = {
      p50: percentile(metrics.loginLatenciesMs, 50),
      p95: percentile(metrics.loginLatenciesMs, 95),
      p99: percentile(metrics.loginLatenciesMs, 99),
      max: Number(Math.max(...metrics.loginLatenciesMs).toFixed(2)),
    };
    delete metrics.loginLatenciesMs;
    metrics.untestedInMockMode = [
      'Real Google OAuth + Supabase Auth JWT issuance under 500 concurrent logins',
      'Real PostgreSQL RLS, row lock contention & PgBouncer pool saturation',
      'Real Playwright multi-context browser testing (localStorage/sessionStorage/desktop+mobile)',
      'Real 5-minute wall-clock staging traffic pacing & Supabase free-tier quota telemetry',
    ];
    metrics.allMockScenariosPassed = Object.values(metrics.scenarios).every((s) => s.status === 'PASS');

    console.log(JSON.stringify(metrics, null, 2));
    if (!metrics.allMockScenariosPassed) process.exitCode = 1;
  } finally {
    mockHttpAgent.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
}

async function runStagingMode() {
  const url = String(process.env.SUPABASE_STAGING_URL || '').replace(/\/+$/, '');
  const anonKey = String(process.env.SUPABASE_STAGING_ANON_KEY || '');
  const tokensPath = String(process.env.STAGING_TOKENS_JSON || '');
  if (!url || !anonKey || !tokensPath) {
    throw new Error('Staging mode requires SUPABASE_STAGING_URL, SUPABASE_STAGING_ANON_KEY, and STAGING_TOKENS_JSON.');
  }
  assertNotProduction(url, 'SUPABASE_STAGING_URL');
  const accounts = JSON.parse(fs.readFileSync(tokensPath, 'utf8'));
  if (!Array.isArray(accounts) || accounts.length === 0) {
    throw new Error('STAGING_TOKENS_JSON must be a non-empty JSON array of synthetic accounts.');
  }

  let ok = 0;
  let failed = 0;
  let mismatches = 0;
  const latencies = [];
  const results = await Promise.all(
    accounts.map(async (acct) => {
      const r = await rpcPost(url, anonKey, acct.accessToken, 'get_my_leader_team');
      latencies.push(r.elapsedMs);
      if (acct.role === 'leader') {
        const returnedId = String(r.json?.team?.team_id || '');
        const returnedEmail = String(r.json?.team?.leader_email || '').toLowerCase();
        if (r.status === 200 && r.json?.ok && returnedId === acct.expectedTeamId && returnedEmail === acct.email.toLowerCase()) {
          ok++;
        } else {
          failed++;
          if (returnedId && returnedId !== acct.expectedTeamId) mismatches++;
        }
      } else if (r.json?.ok === false && r.json?.code === 'TEAMMATE_NOT_ALLOWED' && !r.json?.team) {
        ok++;
      } else {
        failed++;
        if (r.json?.team) mismatches++;
      }
    })
  );
  void results;
  console.log(
    JSON.stringify(
      {
        mode: 'staging',
        verifiedLiveStaging: true,
        accountsTested: accounts.length,
        ok,
        failed,
        mismatches,
        latencyMs: { p50: percentile(latencies, 50), p95: percentile(latencies, 95), p99: percentile(latencies, 99) },
      },
      null,
      2
    )
  );
  if (mismatches > 0 || failed > 0) process.exitCode = 1;
}

const modeArg = process.argv.find((a) => a.startsWith('--mode=')) || '--mode=mock';
const mode = modeArg.split('=')[1];
if (mode === 'staging') {
  runStagingMode().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
} else {
  runMockMode().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
