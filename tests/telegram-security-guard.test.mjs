import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const src = fs.readFileSync(
  path.resolve(process.cwd(), 'supabase/functions/telegram-security-guard/index.ts'),
  'utf8'
);

test('telegram-security-guard keeps secrets in env, enforces strict auth, redacts emails, and rate-limits spam', () => {
  // Never hardcode Telegram token or chat ID
  assert.doesNotMatch(src, /\b\d{8,12}:AA[A-Za-z0-9_-]{30,}/);
  assert.match(src, /Deno\.env\.get\('TELEGRAM_BOT_TOKEN'\)/);
  assert.match(src, /Deno\.env\.get\('TELEGRAM_CHAT_ID'\)/);
  assert.match(src, /Deno\.env\.get\('WEBHOOK_SECRET'\)/);

  // Constant-time secret check + live admin organizer_access check
  assert.match(src, /timingSafeEqual/);
  assert.match(src, /\.from\('organizer_access'\)/);
  assert.match(src, /=== 'admin'/);
  assert.match(src, /if \(!authorized\)/);

  // Redacts emails + anti-spam cooldown + critical bypass
  assert.match(src, /redactEmail/);
  assert.match(src, /escapeHtml/);
  assert.match(src, /NON_CRITICAL_COOLDOWN_MS\s*=\s*60_000/);
  assert.match(src, /if \(severity !== 'critical'\)/);
});
