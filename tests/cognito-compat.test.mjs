import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import esbuild from 'esbuild';

const readText = (rel) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

test('Migration 036 drops 4 auth.users FKs safely, adds fail-closed auth_email_is_verified, and includes rollback', () => {
  const sql = readText('supabase/migrations/036_cognito_third_party_auth_compatibility.sql');
  assert.match(sql, /'active_sessions', 'user_ping_dismissals', 'support_tickets', 'event_feedback'/);
  assert.match(sql, /create or replace function public\.auth_email_is_verified\(\)/);
  assert.match(sql, /EMAIL_NOT_VERIFIED/);
  assert.match(sql, /revoke execute on function public\.auth_email_is_verified\(\) from public, anon;/);
  assert.match(sql, /where team_id = v_team_id for update;/);

  const rb = readText('supabase/rollbacks/036_rollback.sql');
  assert.match(rb, /active_sessions_user_id_fkey/);
  assert.match(rb, /event_feedback_submitted_by_user_id_fkey/);
  assert.match(rb, /drop function if exists public\.auth_email_is_verified\(\)/);
});

test('Migration 034 rollback is 100% self-contained (restores 033 bootstrap before dropping locked_count)', () => {
  const rb = readText('supabase/rollbacks/034_rollback.sql');
  const restorePos = rb.indexOf('create or replace function public.get_team_portal_bootstrap()');
  const dropColPos = rb.indexOf('drop column if exists locked_count');
  assert.ok(restorePos > -1 && dropColPos > restorePos, '034 rollback must restore 033 bootstrap BEFORE dropping locked_count');
  assert.doesNotMatch(rb.slice(restorePos, rb.indexOf('drop trigger if exists')), /ps\.locked_count/);
});

test('cognitoAuth runtime: PKCE S256, state CSRF rejection, code replay guard, and unverified email rejection', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'synora-cog-'));
  const outfile = path.join(tmpDir, 'cognitoAuth.mjs');
  try {
    await esbuild.build({
      entryPoints: [path.resolve(process.cwd(), 'src/services/cognitoAuth.ts')],
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      outfile,
    });
    const mod = await import(pathToFileURL(outfile).href);

    // Mock browser storage
    const makeStore = () => {
      const m = new Map();
      return {
        getItem: (k) => (m.has(k) ? m.get(k) : null),
        setItem: (k, v) => m.set(k, String(v)),
        removeItem: (k) => m.delete(k),
      };
    };
    globalThis.sessionStorage = makeStore();
    globalThis.localStorage = makeStore();

    // 1. PKCE S256
    const { verifier, challenge } = await mod.createPkcePair();
    assert.ok(verifier.length >= 43 && challenge.length === 43 && verifier !== challenge);

    // 2. Claim validator enforces issuer, client_id, exp, and email_verified=true
    const mkJwt = (payload) => {
      const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
      return `${b64({ alg: 'RS256', kid: 'k1' })}.${b64(payload)}.sig`;
    };
    const iss = 'https://cognito-idp.ap-south-1.amazonaws.com/ap-south-1_TEST';
    const goodTok = mkJwt({
      iss,
      token_use: 'access',
      client_id: 'cid1',
      sub: '11111111-1111-4111-8111-111111111111',
      email: 'Leader@Example.com',
      email_verified: true,
      exp: Math.floor(Date.now() / 1000) + 3600,
    });
    assert.equal(mod.validateCognitoTokenClaims(goodTok, iss, 'cid1').ok, true);
    assert.equal(mod.validateCognitoTokenClaims(goodTok, 'https://evil.example', 'cid1').code, 'ISSUER_MISMATCH');
    const unverifiedTok = mkJwt({
      iss,
      token_use: 'access',
      client_id: 'cid1',
      sub: '11111111-1111-4111-8111-111111111111',
      email: 'leader@example.com',
      email_verified: false,
      exp: Math.floor(Date.now() / 1000) + 3600,
    });
    assert.equal(mod.validateCognitoTokenClaims(unverifiedTok, iss, 'cid1').code, 'EMAIL_NOT_VERIFIED');

    // 3. Callback CSRF state mismatch rejected
    const cfg = { domain: 'https://test.auth.ap-south-1.amazoncognito.com', clientId: 'cid1', issuer: iss, redirectUri: 'https://app.test/#team' };
    globalThis.sessionStorage.setItem('synora_cognito_oauth_state', 'expected-state');
    globalThis.sessionStorage.setItem('synora_cognito_pkce_verifier', 'v1');
    const badState = await mod.completeCognitoOAuthCallback('https://app.test/?code=abc&state=wrong', cfg, async () => {
      throw new Error('must not call token endpoint on state mismatch');
    });
    assert.equal(badState.code, 'STATE_MISMATCH');

    // 4. Valid callback succeeds once and rejects replay
    const fakeFetch = async () => ({ ok: true, status: 200, json: async () => ({ access_token: goodTok, refresh_token: 'rf1' }) });
    const okRes = await mod.completeCognitoOAuthCallback('https://app.test/?code=abc&state=expected-state', cfg, fakeFetch);
    assert.equal(okRes.ok, true);
    assert.equal(okRes.session.email, 'leader@example.com');
    const replay = await mod.completeCognitoOAuthCallback('https://app.test/?code=abc&state=expected-state', cfg, fakeFetch);
    assert.equal(replay.code, 'CODE_ALREADY_USED');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Edge Function verifyAuthJwt verifies real RS256 Cognito JWT via JWKS and falls back to Supabase Auth', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'synora-jwt-'));
  const outfile = path.join(tmpDir, 'verifyAuthJwt.mjs');
  const origFetch = globalThis.fetch;
  try {
    await esbuild.build({
      entryPoints: [path.resolve(process.cwd(), 'supabase/functions/_shared/verifyAuthJwt.ts')],
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      outfile,
    });
    const { verifyBearerJwt } = await import(pathToFileURL(outfile).href);

    const kp = await crypto.subtle.generateKey(
      { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
      true,
      ['sign', 'verify']
    );
    const pubJwk = await crypto.subtle.exportKey('jwk', kp.publicKey);
    const iss = 'https://cognito-idp.ap-south-1.amazonaws.com/ap-south-1_UNIT';
    const b64 = (buf) => Buffer.from(buf).toString('base64url');
    const signJwt = async (payload) => {
      const h = b64(JSON.stringify({ alg: 'RS256', kid: 'kid-1' }));
      const p = b64(JSON.stringify(payload));
      const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', kp.privateKey, new TextEncoder().encode(`${h}.${p}`));
      return `${h}.${p}.${b64(new Uint8Array(sig))}`;
    };

    globalThis.fetch = async (url) => {
      assert.equal(url, `${iss}/.well-known/jwks.json`);
      return { ok: true, status: 200, json: async () => ({ keys: [{ ...pubJwk, kid: 'kid-1', kty: 'RSA' }] }) };
    };

    const validJwt = await signJwt({
      iss,
      token_use: 'access',
      client_id: 'cid-1',
      sub: '22222222-2222-4222-8222-222222222222',
      email: 'verified@example.com',
      email_verified: true,
      exp: Math.floor(Date.now() / 1000) + 300,
    });
    const failClient = { auth: { getUser: async () => ({ data: { user: null }, error: new Error('should not be called') }) } };
    const u = await verifyBearerJwt(validJwt, failClient, { cognitoIssuerUrl: iss, cognitoClientId: 'cid-1' });
    assert.deepEqual(u, { id: '22222222-2222-4222-8222-222222222222', email: 'verified@example.com', provider: 'cognito' });

    // Tampered token rejected
    const tampered = validJwt.slice(0, -4) + 'AAAA';
    assert.equal(await verifyBearerJwt(tampered, failClient, { cognitoIssuerUrl: iss, cognitoClientId: 'cid-1' }), null);

    // Unverified email rejected
    const unverJwt = await signJwt({
      iss,
      token_use: 'access',
      client_id: 'cid-1',
      sub: '22222222-2222-4222-8222-222222222222',
      email: 'evil@example.com',
      email_verified: false,
      exp: Math.floor(Date.now() / 1000) + 300,
    });
    assert.equal(await verifyBearerJwt(unverJwt, failClient, { cognitoIssuerUrl: iss, cognitoClientId: 'cid-1' }), null);

    // Native Supabase fallback preserved
    const sbClient = { auth: { getUser: async () => ({ data: { user: { id: 'sb-1', email: 'sb@example.com' } }, error: null }) } };
    const sbRes = await verifyBearerJwt('a.b.c', sbClient, { cognitoIssuerUrl: iss });
    assert.deepEqual(sbRes, { id: 'sb-1', email: 'sb@example.com', provider: 'supabase' });
  } finally {
    globalThis.fetch = origFetch;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('supabaseClient keeps native Supabase Auth as default and lazy-loads Cognito only behind flag', () => {
  const src = readText('src/services/supabaseClient.ts');
  assert.match(src, /authProvider === 'cognito'/);
  assert.match(src, /await import\('\.\/cognitoAuth'\)/);
  assert.match(src, /flowType:\s*'pkce'/);
});

test('Migration 037 restores referential integrity via external_auth_identities, PK auth_has_role, and RLS InitPlan', () => {
  const sql = readText('supabase/migrations/037_rls_initplan_auth_identities_and_bootstrap_perf.sql');
  assert.match(sql, /create table if not exists public\.external_auth_identities/);
  assert.match(sql, /chk_external_auth_verified/);
  assert.match(sql, /enforce_external_auth_identity_link/);
  assert.match(sql, /errcode = '23503'/);
  assert.match(sql, /on delete cascade/);
  assert.match(sql, /on delete set null/);
  assert.match(sql, /where oa\.email = pg_catalog\.lower/);
  assert.match(sql, /\(SELECT public\.auth_has_role\(/);

  const rb = readText('supabase/rollbacks/037_rollback.sql');
  assert.match(rb, /drop table if exists public\.external_auth_identities/);
  assert.match(rb, /drop function if exists public\.enforce_external_auth_identity_link\(\)/);

  // All 4 Edge Functions use dual-mode verifyBearerJwt
  for (const fn of ['admin-comms', 'send-certificate-email', 'sync-worker', 'upload-registration-doc']) {
    const code = readText(`supabase/functions/${fn}/index.ts`);
    assert.match(code, /verifyBearerJwt\(/, `${fn} must use verifyBearerJwt`);
  }
});

test('cognitoAuth refresh retries transient network drops without retrying permanent invalid_grant rejections', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'synora-cog-rf-'));
  const outfile = path.join(tmpDir, 'cognitoAuth.mjs');
  try {
    await esbuild.build({
      entryPoints: [path.resolve(process.cwd(), 'src/services/cognitoAuth.ts')],
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      outfile,
    });
    const mod = await import(pathToFileURL(outfile).href);
    const store = new Map();
    globalThis.localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };
    globalThis.sessionStorage = {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    };
    const iss = 'https://cognito-idp.ap-south-1.amazonaws.com/ap-south-1_RF';
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const freshTok = `${b64({ alg: 'RS256', kid: 'k' })}.${b64({
      iss, token_use: 'access', client_id: 'c1',
      sub: '33333333-3333-4333-8333-333333333333',
      email: 'rf@example.com', email_verified: true,
      exp: Math.floor(Date.now() / 1000) + 3600,
    })}.sig`;
    const cfg = { domain: 'https://rf.auth.ap-south-1.amazoncognito.com', clientId: 'c1', issuer: iss, redirectUri: 'https://app.test/#team' };

    // Seed near-expiry session (expires in 10s -> triggers refresh)
    store.set('synora_cognito_session_v1', JSON.stringify({
      accessToken: 'old', refreshToken: 'rf-good', expiresAtMs: Date.now() + 10_000,
      sub: '33333333-3333-4333-8333-333333333333', email: 'rf@example.com',
    }));

    let calls = 0;
    const flakyFetch = async () => {
      calls++;
      if (calls === 1) throw new Error('network reset');
      return { ok: true, status: 200, json: async () => ({ access_token: freshTok, refresh_token: 'rf-2' }) };
    };
    const got = await mod.getValidCognitoAccessToken(cfg, flakyFetch, { maxRetries: 3, baseDelayMs: 50 });
    assert.equal(calls, 2);
    assert.equal(got, freshTok);

    // Permanent 400 invalid_grant MUST NOT retry and MUST clear session
    store.set('synora_cognito_session_v1', JSON.stringify({
      accessToken: 'old', refreshToken: 'rf-revoked', expiresAtMs: Date.now() + 10_000,
      sub: '33333333-3333-4333-8333-333333333333', email: 'rf@example.com',
    }));
    let permCalls = 0;
    const permFetch = async () => {
      permCalls++;
      return { ok: false, status: 400, headers: new Headers(), json: async () => ({ error: 'invalid_grant' }) };
    };
    const permRes = await mod.getValidCognitoAccessToken(cfg, permFetch, { maxRetries: 3, baseDelayMs: 50 });
    assert.equal(permCalls, 1);
    assert.equal(permRes, null);
    assert.equal(store.get('synora_cognito_session_v1'), undefined);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
