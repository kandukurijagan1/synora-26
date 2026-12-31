import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = process.cwd();
const portalSrc = fs.readFileSync(path.join(root, 'src/components/organizer/OrganizerPortal.tsx'), 'utf8');
const sbApiSrc = fs.readFileSync(path.join(root, 'src/services/supabaseApi.ts'), 'utf8');

test('FINDING-001: OrganizerPortal cancels stale async session restoration on unmount and SIGNED_OUT', () => {
  assert.match(portalSrc, /let authMountCancelled = false;/);
  assert.match(portalSrc, /if \(authMountCancelled\) return;/);
  assert.match(portalSrc, /terminateSession\('Signed out\.'\);/);
  assert.match(portalSrc, /setTeams\(\[\]\);/);
});

test('FINDING-001: OrganizerPortal enforces exact active identity match on SIGNED_IN', () => {
  assert.match(
    portalSrc,
    /sbSession && \(sbSession\.email \|\| ''\)\.toLowerCase\(\) === authSession\.user\.email\?\.toLowerCase\(\)/
  );
});

test('Teams cache TTL is 60s and exposes explicit invalidation helper', () => {
  assert.match(sbApiSrc, /const TEAMS_CACHE_TTL_MS = 60_000;/);
  assert.match(sbApiSrc, /teamsCacheTs = 0;/);
});
