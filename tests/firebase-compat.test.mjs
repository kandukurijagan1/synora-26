import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import esbuild from 'esbuild';

const readText = (rel) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

test('Migration 039 allows firebase provider, labels Firebase issuer, checks verified email in auth_has_role, and tightens grants', () => {
  const sql = readText('supabase/migrations/039_firebase_complete_compat.sql');
  assert.match(sql, /array\['supabase'::text,\s*'cognito'::text,\s*'firebase'::text\]/);
  assert.match(sql, /https:\/\/securetoken\.google\.com\/%/);
  assert.match(sql, /then 'firebase'/);
  assert.match(sql, /public\.auth_email_is_verified\(\)\s+and exists/i);
  assert.match(sql, /revoke execute on function public\.safe_auth_uid\(\) from public, anon;/);
  assert.match(sql, /revoke execute on function public\.auth_email_is_verified\(\) from public, anon;/);
  assert.match(sql, /revoke execute on function public\.auth_has_role\(text\[\]\) from public, anon;/);

  const rb = readText('supabase/rollbacks/039_rollback.sql');
  assert.match(rb, /create or replace function public\.auth_has_role/);
  assert.match(rb, /create or replace function public\.enforce_external_auth_identity_link/);
});

test('verifyAuthJwt verifies real RS256 Firebase JWT via JWKS and rejects forged, expired, wrong-aud, wrong-iss, and unverified tokens', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'synora-fb-jwt-'));
  const outfile = path.join(tmpDir, 'verifyAuthJwt.mjs');
  try {
    await esbuild.build({
      entryPoints: [path.resolve(process.cwd(), 'supabase/functions/_shared/verifyAuthJwt.ts')],
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      outfile,
    });
    const mod = await import(pathToFileURL(outfile).href);

    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pubJwk = publicKey.export({ format: 'jwk' });
    const projectId = 'synora-test-proj';
    const iss = `https://securetoken.google.com/${projectId}`;

    const signJwt = (payload, kid = 'fb-key-1', priv = privateKey) => {
      const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid })).toString('base64url');
      const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
      const sig = crypto.sign('RSA-SHA256', Buffer.from(`${header}.${body}`), priv).toString('base64url');
      return `${header}.${body}.${sig}`;
    };

    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      assert.equal(String(url), 'https://mock-jwks.test/keys');
      return {
        ok: true,
        status: 200,
        json: async () => ({ keys: [{ kid: 'fb-key-1', kty: 'RSA', n: pubJwk.n, e: pubJwk.e, alg: 'RS256' }] }),
      };
    };

    try {
      const now = Math.floor(Date.now() / 1000);
      const validJwt = signJwt({
        iss,
        aud: projectId,
        sub: 'JVtthPiSySX0hSd38DZwcsR70HA2',
        email: 'Leader@Example.com',
        email_verified: true,
        name: 'Team Leader',
        iat: now - 10,
        auth_time: now - 10,
        exp: now + 3600,
      });

      const okUser = await mod.verifyFirebaseRs256(validJwt, projectId, 'https://mock-jwks.test/keys');
      assert.deepEqual(
        { id: okUser?.id, email: okUser?.email, name: okUser?.name, provider: okUser?.provider },
        { id: 'JVtthPiSySX0hSd38DZwcsR70HA2', email: 'leader@example.com', name: 'Team Leader', provider: 'firebase' }
      );

      // Wrong audience
      const wrongAud = signJwt({ iss, aud: 'other-proj', sub: 'abc123', email: 'a@b.co', email_verified: true, exp: now + 3600 });
      assert.equal(await mod.verifyFirebaseRs256(wrongAud, projectId, 'https://mock-jwks.test/keys'), null);

      // Wrong issuer
      const wrongIss = signJwt({ iss: 'https://evil.test/synora-test-proj', aud: projectId, sub: 'abc123', email: 'a@b.co', email_verified: true, exp: now + 3600 });
      assert.equal(await mod.verifyFirebaseRs256(wrongIss, projectId, 'https://mock-jwks.test/keys'), null);

      // Expired
      const expired = signJwt({ iss, aud: projectId, sub: 'abc123', email: 'a@b.co', email_verified: true, exp: now - 10 });
      assert.equal(await mod.verifyFirebaseRs256(expired, projectId, 'https://mock-jwks.test/keys'), null);

      // Unverified email
      const unverified = signJwt({ iss, aud: projectId, sub: 'abc123', email: 'a@b.co', email_verified: false, exp: now + 3600 });
      assert.equal(await mod.verifyFirebaseRs256(unverified, projectId, 'https://mock-jwks.test/keys'), null);

      // Forged signature (different private key)
      const { privateKey: evilKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
      const forged = signJwt({ iss, aud: projectId, sub: 'abc123', email: 'a@b.co', email_verified: true, exp: now + 3600 }, 'fb-key-1', evilKey);
      assert.equal(await mod.verifyFirebaseRs256(forged, projectId, 'https://mock-jwks.test/keys'), null);

      // verifyBearerJwt routes Firebase JWT without touching adminClient.auth.getUser
      const adminClient = {
        auth: {
          getUser: async () => {
            throw new Error('must not call Supabase auth.getUser for valid-issuer Firebase JWT');
          },
        },
      };
      const routed = await mod.verifyBearerJwt(validJwt, adminClient, {
        firebaseProjectId: projectId,
        firebaseJwksUrl: 'https://mock-jwks.test/keys',
      });
      assert.equal(routed?.provider, 'firebase');
      assert.equal(routed?.id, 'JVtthPiSySX0hSd38DZwcsR70HA2');
    } finally {
      globalThis.fetch = origFetch;
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('firebase-claim-role uses explicit CORS allowlist, fails closed on lookup error, checks disabled/verified, and sets only authenticated role', () => {
  const fn = readText('supabase/functions/firebase-claim-role/index.ts');
  assert.doesNotMatch(fn, /'Access-Control-Allow-Origin':\s*'\*'/);
  assert.match(fn, /verifyFirebaseRs256/);
  assert.match(fn, /if \(!lookupRes\.ok\)/);
  assert.match(fn, /userRecord\.disabled === true/);
  assert.match(fn, /userRecord\.emailVerified !== true/);
  assert.match(fn, /role:\s*'authenticated'/);
  assert.match(fn, /cachedGoogleToken/);
});

test('firebaseAuth, supabaseClient, public/_headers, netlify.toml, and sw.js are properly aligned', () => {
  const fb = readText('src/services/firebaseAuth.ts');
  assert.match(fb, /auth\.authStateReady\(\)/);
  assert.match(fb, /onIdTokenChanged/);
  assert.match(fb, /CLAIM_FAILURE_COOLDOWN_MS/);
  assert.match(fb, /getFirebaseSupabaseSession/);
  assert.match(fb, /subscribeFirebaseAsSupabaseAuth/);

  const client = readText('src/services/supabaseClient.ts');
  assert.match(client, /getFirebaseSupabaseSession/);
  assert.match(client, /subscribeFirebaseAsSupabaseAuth/);
  assert.match(client, /signInWithFirebaseGoogle/);
  assert.match(client, /signOutFirebase/);

  const indexHtml = readText('index.html');
  const headers = readText('public/_headers');
  const toml = readText('netlify.toml');
  for (const host of [
    'https://apis.google.com',
    'https://www.gstatic.com',
    'https://identitytoolkit.googleapis.com',
    'https://securetoken.googleapis.com',
    'https://accounts.google.com',
    'https://*.firebaseapp.com',
  ]) {
    assert.ok(indexHtml.includes(host), `index.html missing ${host}`);
    assert.ok(headers.includes(host), `public/_headers missing ${host}`);
    assert.ok(toml.includes(host), `netlify.toml missing ${host}`);
  }

  const sw = readText('public/sw.js');
  assert.match(sw, /firebaseapp\.com/);
  assert.match(sw, /accounts\.google\.com/);
  assert.match(sw, /gstatic\.com/);

  assert.match(headers, /Cross-Origin-Opener-Policy:\s*same-origin-allow-popups/);
  assert.match(toml, /Cross-Origin-Opener-Policy\s*=\s*"same-origin-allow-popups"/);

  const m040 = readText('supabase/migrations/040_bootstrap_raw_sub_identity.sql');
  assert.match(m040, /'rawSub',\s*v_raw_sub/);
  assert.match(m040, /revoke execute on function public\.get_team_portal_bootstrap\(\) from public, anon;/);
  assert.match(readText('supabase/rollbacks/040_rollback.sql'), /create or replace function public\.get_team_portal_bootstrap/);
});

test('loginBurstManager classifies Firebase popup cancel/errors as permanent (no 4x retry storm)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'synora-burst-fb-'));
  const outfile = path.join(tmpDir, 'loginBurstManager.mjs');
  try {
    await esbuild.build({
      entryPoints: [path.resolve(process.cwd(), 'src/utils/loginBurstManager.ts')],
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      outfile,
    });
    const mod = await import(pathToFileURL(outfile).href);
    assert.equal(mod.classifyLoginError({ code: 'CANCELLED', message: 'Sign-in cancelled.' }), 'permanent');
    assert.equal(mod.classifyLoginError({ code: 'auth/popup-closed-by-user' }), 'permanent');
    assert.equal(mod.classifyLoginError({ code: 'CLAIM_ROLE_FAILED' }), 'permanent');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
