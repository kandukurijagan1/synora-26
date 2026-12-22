// Staging-only Check-in Endpoint Verification Script
// Usage:
//   ALLOW_STAGING_TEST=true APPS_SCRIPT_URL=https://... ADMIN_PASSCODE=... TEST_TEAM_ID=SYN26-XXXX-YYYY node test_checkin.js

const API_URL = process.env.APPS_SCRIPT_URL;
const ADMIN_KEY = process.env.ADMIN_PASSCODE;
const TEST_TEAM_ID = process.env.TEST_TEAM_ID;

if (process.env.ALLOW_STAGING_TEST !== 'true' || !API_URL || !ADMIN_KEY || !TEST_TEAM_ID) {
  console.error(
    'Blocked: set ALLOW_STAGING_TEST=true, APPS_SCRIPT_URL, ADMIN_PASSCODE, and TEST_TEAM_ID (staging only).'
  );
  process.exit(1);
}

async function test() {
  const res = await fetch(API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify({
      action: 'checkin',
      adminKey: ADMIN_KEY,
      teamId: TEST_TEAM_ID,
      organizerName: 'StagingSmokeTest',
    }),
  });
  const text = await res.text();
  console.log('Status:', res.status, 'Body:', text);
}

test().catch((err) => {
  console.error('Error:', err.message || err);
  process.exit(1);
});
