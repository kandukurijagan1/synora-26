#!/usr/bin/env node
/**
 * SYNORA Full-Stack Static Security Guard (`npm run security:check`)
 *
 * Scans source code, Edge Functions, hardening SQL migrations, and Netlify headers
 * for real regressions before every build/release (zero extra dependencies, ₹0 cost).
 *
 * Note: This is a static CI/release gate — pair with live RLS/RPC tests on staging.
 */

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const failures = [];
const checks = [];

function walkFiles(dir, exts, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git' || entry.name === 'release') {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, exts, out);
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

function rel(file) {
  return path.relative(ROOT, file).replace(/\\/g, '/');
}

function fail(category, message) {
  failures.push(`[${category}] ${message}`);
}

// 1. Secret & Credential Leak Scan
const secretPatterns = [
  { name: 'Supabase Secret Key', re: /\bsb_secret_[A-Za-z0-9_-]{16,}\b/ },
  { name: 'Private Key PEM Block', re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----(?:\\n|\r|\n|\s)+[A-Za-z0-9+/=]{24,}/ },
  { name: 'Telegram Bot Token', re: /\b\d{8,12}:AA[A-Za-z0-9_-]{30,}\b/ },
  { name: 'GitHub PAT', re: /\bgh[pousr]_[A-Za-z0-9]{30,}\b/ },
  { name: 'AWS Access Key ID', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'Slack Token', re: /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/ },
];

const scanFiles = [
  ...walkFiles(path.join(ROOT, 'src'), ['.ts', '.tsx', '.js', '.mjs', '.css']),
  ...walkFiles(path.join(ROOT, 'supabase/functions'), ['.ts', '.js']),
  ...walkFiles(path.join(ROOT, 'supabase/migrations'), ['.sql']),
  ...walkFiles(path.join(ROOT, 'scripts'), ['.js', '.mjs']),
  path.join(ROOT, 'index.html'),
  path.join(ROOT, 'netlify.toml'),
].filter((f) => fs.existsSync(f));

for (const file of scanFiles) {
  // Skip this scanner itself (it lists regexes)
  if (rel(file) === 'scripts/security-guard-check.mjs') continue;
  const content = fs.readFileSync(file, 'utf8');
  for (const pat of secretPatterns) {
    if (pat.re.test(content)) {
      fail('SECRET_LEAK', `${pat.name} pattern matched in ${rel(file)}`);
    }
  }
}
checks.push(`Scanned ${scanFiles.length} files for hardcoded secrets`);

// 2. VITE_* Client Env Secret Exposure Check
const viteSecretRe = /\bVITE_[A-Z0-9_]*(SECRET|SERVICE_ROLE|PRIVATE_KEY|TELEGRAM_BOT|ADMIN_PASSCODE|SESSION_SECRET|WEBHOOK_SECRET)\b/;
for (const file of walkFiles(path.join(ROOT, 'src'), ['.ts', '.tsx', '.js', '.mjs'])) {
  const content = fs.readFileSync(file, 'utf8');
  const m = content.match(viteSecretRe);
  if (m) fail('CLIENT_ENV_LEAK', `Forbidden client env var ${m[0]} referenced in ${rel(file)}`);
}
checks.push('Checked src/ for forbidden VITE_* secret variables');

// 3. Risky DOM / Code Execution Sinks in src/
const riskySinks = [
  { name: 'dangerouslySetInnerHTML', re: /\bdangerouslySetInnerHTML\b/ },
  { name: 'innerHTML assignment', re: /\.innerHTML\s*=/ },
  { name: 'outerHTML assignment', re: /\.outerHTML\s*=/ },
  { name: 'document.write(', re: /\bdocument\.write\s*\(/ },
  { name: 'eval(', re: /\beval\s*\(/ },
  { name: 'new Function(', re: /\bnew\s+Function\s*\(/ },
];
const srcFiles = walkFiles(path.join(ROOT, 'src'), ['.ts', '.tsx', '.js', '.mjs']);
for (const file of srcFiles) {
  const content = fs.readFileSync(file, 'utf8');
  for (const sink of riskySinks) {
    if (sink.re.test(content)) {
      if (
        sink.name === 'document.write(' &&
        rel(file) === 'src/components/organizer/OrganizerPortal.tsx' &&
        content.includes('const esc =')
      ) {
        continue;
      }
      fail('DOM_SINK', `${sink.name} found in ${rel(file)}`);
    }
  }
}
checks.push(`Checked ${srcFiles.length} frontend files for risky DOM/eval sinks`);

// 4. Edge Function Guard Coverage Check
const fnRoot = path.join(ROOT, 'supabase/functions');
const fnDirs = fs
  .readdirSync(fnRoot, { withFileTypes: true })
  .filter((d) => d.isDirectory() && !d.name.startsWith('_'))
  .map((d) => d.name);

for (const fn of fnDirs) {
  const idx = path.join(fnRoot, fn, 'index.ts');
  if (!fs.existsSync(idx)) continue;
  const content = fs.readFileSync(idx, 'utf8');
  if (!content.includes('../_shared/securityGuard.ts')) {
    fail('EDGE_GUARD', `${fn}/index.ts does not import ../_shared/securityGuard.ts`);
  }
  if (!content.includes('guardJsonResponse')) {
    fail('EDGE_HEADERS', `${fn}/index.ts does not send hardened headers via guardJsonResponse`);
  }
  if (fn !== 'telegram-security-guard' && !content.includes('recordSecurityAlert')) {
    fail('EDGE_ALERT', `${fn}/index.ts missing security alert hook (recordSecurityAlert*)`);
  }
  if (/'Access-Control-Allow-Origin':\s*'\*'/.test(content)) {
    fail('EDGE_CORS', `${fn}/index.ts sets wildcard Access-Control-Allow-Origin: '*'`);
  }
}
checks.push(`Verified security guard coverage on ${fnDirs.length} Edge Functions`);

// 5. Security Headers Check in netlify.toml
const netlifyToml = fs.readFileSync(path.join(ROOT, 'netlify.toml'), 'utf8');
for (const hdr of [
  'X-Content-Type-Options = "nosniff"',
  'X-Frame-Options = "DENY"',
  'X-Permitted-Cross-Domain-Policies = "none"',
  'Cross-Origin-Resource-Policy = "same-origin"',
  'Referrer-Policy = "strict-origin-when-cross-origin"',
  'Strict-Transport-Security',
  'Permissions-Policy',
  'Content-Security-Policy',
  "object-src 'none'",
  "frame-ancestors 'none'",
]) {
  if (!netlifyToml.includes(hdr)) {
    fail('HTTP_HEADERS', `netlify.toml missing required directive: ${hdr}`);
  }
}
checks.push('Verified netlify.toml HTTP security headers & CSP');

// 6. Hardening SQL Migrations (043+) Static Checks
const sqlFiles = walkFiles(path.join(ROOT, 'supabase/migrations'), ['.sql'])
  .filter((f) => {
    const base = path.basename(f);
    const num = Number(base.slice(0, 3));
    return Number.isFinite(num) && num >= 43;
  });

for (const file of sqlFiles) {
  const content = fs.readFileSync(file, 'utf8');
  if (/for\s+all\b[^;]{0,120}\busing\s*\(\s*true\s*\)/i.test(content)) {
    fail('SQL_RLS', `Overly permissive FOR ALL USING (true) policy in ${rel(file)}`);
  }
  const fnBlocks = content.split(/create\s+(?:or\s+replace\s+)?function\s+/i).slice(1);
  for (const block of fnBlocks) {
    const header = block.slice(0, 450);
    if (/security\s+definer/i.test(header) && !/set\s+search_path\s*=/i.test(header)) {
      const fnName = block.split('(')[0]?.trim() || 'unknown';
      fail('SQL_SEARCH_PATH', `SECURITY DEFINER function ${fnName} missing SET search_path in ${rel(file)}`);
    }
  }
}
checks.push(`Audited ${sqlFiles.length} hardening SQL migration(s) (043+)`);

if (failures.length > 0) {
  console.error('\nSYNORA Security Guard Check FAILED:');
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}

console.log('SYNORA Security Guard Check PASSED:');
for (const c of checks) console.log(`  - ${c}`);
