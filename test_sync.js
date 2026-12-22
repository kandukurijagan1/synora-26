// Staging-only API Contract Test Script (no hardcoded credentials or production URLs)
// Usage:
//   ALLOW_STAGING_TEST=true APPS_SCRIPT_URL=https://... ADMIN_PASSCODE=... node test_sync.js

const API_URL = process.env.APPS_SCRIPT_URL;
const ADMIN_KEY = process.env.ADMIN_PASSCODE;

if (process.env.ALLOW_STAGING_TEST !== 'true' || !API_URL || !ADMIN_KEY) {
  console.error(
    'Blocked: set ALLOW_STAGING_TEST=true, APPS_SCRIPT_URL, and ADMIN_PASSCODE pointing to a staging deployment.'
  );
  process.exit(1);
}

async function callApi(action, payload) {
  const body = JSON.stringify({ action, ...payload });
  console.log(`[>>] POST ${action}`);

  const res = await fetch(API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body,
  });

  const text = await res.text();
  console.log(`[<<] ${res.status}`);

  try {
    return JSON.parse(text);
  } catch {
    return { status: 'error', message: 'Invalid JSON response' };
  }
}

async function runTests() {
  console.log('=== STARTING STAGING API CONTRACT TESTS ===');

  const resAuth = await callApi('getallteams', { adminKey: 'invalid-test-key' });
  if (resAuth.status === 'unauthorized' || resAuth.status === 'error') {
    console.log('PASS: Unauthorized getallteams blocked.');
  } else {
    console.error('FAIL: Unauthorized getallteams was allowed!');
    process.exitCode = 1;
  }

  const resList = await callApi('getallteams', { adminKey: ADMIN_KEY });
  if (resList.status === 'success' && Array.isArray(resList.data)) {
    console.log(`PASS: Authorized getallteams returned ${resList.data.length} teams.`);
  } else {
    console.error('FAIL: Authorized getallteams failed.', resList.message);
    process.exitCode = 1;
  }

  console.log('=== TESTS COMPLETE (non-destructive mode) ===');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
