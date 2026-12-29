/**
 * SYNORA-26 / CRISPR '26 — Encrypted Off-Site Backup & Staging Restore Utility
 *
 * Security invariants:
 *   - Uses Node.js built-in AES-256-GCM + scryptSync (random 16-byte salt, 12-byte IV).
 *   - ZERO external paid services, ZERO plaintext temp files, ZERO hardcoded secrets.
 *   - Refuses to write backup files inside the git repository, public/, or dist/.
 *   - Restore mode UNCONDITIONALLY refuses the production Supabase project ref.
 *
 * Usage:
 *   Export (encrypted backup of all critical tables + optional storage buckets):
 *     BACKUP_SUPABASE_URL="https://<ref>.supabase.co" \
 *     BACKUP_SERVICE_ROLE_KEY="<key>" \
 *     BACKUP_PASSPHRASE="<strong-24+-char-passphrase>" \
 *     node scripts/backup-encrypted.mjs export --out "C:\Users\ADMIN\SynoraBackups" --include-storage
 *
 *   Verify archive (decrypts in memory, checks GCM tag + SHA-256 manifest, prints counts):
 *     BACKUP_PASSPHRASE="<passphrase>" \
 *     node scripts/backup-encrypted.mjs verify --file "C:\Users\ADMIN\SynoraBackups\synora-backup-....enc"
 *
 *   Restore to ISOLATED STAGING ONLY:
 *     RESTORE_SUPABASE_URL="https://<staging-ref>.supabase.co" \
 *     RESTORE_SERVICE_ROLE_KEY="<staging-key>" \
 *     BACKUP_PASSPHRASE="<passphrase>" \
 *     node scripts/backup-encrypted.mjs restore-staging --file "<backup.enc>"
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

const PROD_REF = 'kkxhnsqtigeqgcbljniu';
const MAGIC = Buffer.from('SYNORA26BK1\n', 'utf8'); // 12 bytes
const CRITICAL_TABLES = [
  'event_config',
  'organizer_access',
  'external_auth_identities',
  'auth_onboarding_status',
  'problem_statements',
  'teams',
  'judge_scores',
  'multi_judge_scores',
  'judging_rubrics',
  'announcements',
  'mentor_requests',
  'event_feedback',
  'support_tickets',
  'email_dispatch_log',
  'registration_counters',
  'audit_logs',
  'security_alerts',
];
const STORAGE_BUCKETS = ['receipts', 'submissions', 'event-media'];
const PAGE_SIZE = 1000;

function parseArgs(argv) {
  const cmd = argv[0] || '';
  const opts = {};
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--include-storage') opts.includeStorage = true;
    else if (a === '--out' && argv[i + 1]) opts.out = argv[++i];
    else if (a === '--file' && argv[i + 1]) opts.file = argv[++i];
  }
  return { cmd, opts };
}

function assertNotInsideRepo(targetPath) {
  const resolved = path.resolve(targetPath);
  const cwd = path.resolve(process.cwd());
  const rel = path.relative(cwd, resolved);
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
    throw new Error('SECURITY_BLOCK: Backup directory must be OUTSIDE the git repository / public / dist folders.');
  }
}

export function encryptBuffer(plainBuf, passphrase) {
  if (!passphrase || passphrase.length < 16) {
    throw new Error('BACKUP_PASSPHRASE must be at least 16 characters.');
  }
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(passphrase, salt, 32, { N: 16384, r: 8, p: 1 });
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plainBuf), cipher.final()]);
  const tag = cipher.getAuthTag(); // 16 bytes
  return Buffer.concat([MAGIC, salt, iv, tag, ciphertext]);
}

export function decryptBuffer(encBuf, passphrase) {
  if (!passphrase || passphrase.length < 16) {
    throw new Error('BACKUP_PASSPHRASE must be at least 16 characters.');
  }
  const headerLen = MAGIC.length + 16 + 12 + 16;
  if (encBuf.length <= headerLen || !encBuf.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error('Invalid backup archive header.');
  }
  let offset = MAGIC.length;
  const salt = encBuf.subarray(offset, offset + 16); offset += 16;
  const iv = encBuf.subarray(offset, offset + 12); offset += 12;
  const tag = encBuf.subarray(offset, offset + 16); offset += 16;
  const ciphertext = encBuf.subarray(offset);
  const key = crypto.scryptSync(passphrase, salt, 32, { N: 16384, r: 8, p: 1 });
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

export function buildArchivePayload(tables, storage = {}) {
  const counts = {};
  for (const [k, rows] of Object.entries(tables)) counts[k] = Array.isArray(rows) ? rows.length : 0;
  const body = { createdAt: new Date().toISOString(), version: 1, counts, tables, storage };
  const bodyBytes = Buffer.from(JSON.stringify(body), 'utf8');
  const sha256 = crypto.createHash('sha256').update(bodyBytes).digest('hex');
  return Buffer.from(JSON.stringify({ sha256, payload: body }), 'utf8');
}

export function parseAndVerifyArchive(plainBuf) {
  const parsed = JSON.parse(plainBuf.toString('utf8'));
  const expected = crypto.createHash('sha256').update(Buffer.from(JSON.stringify(parsed.payload), 'utf8')).digest('hex');
  if (parsed.sha256 !== expected) {
    throw new Error('INTEGRITY_ERROR: SHA-256 manifest mismatch.');
  }
  return parsed.payload;
}

async function fetchTableAll(baseUrl, key, table) {
  const rows = [];
  for (let start = 0; ; start += PAGE_SIZE) {
    const end = start + PAGE_SIZE - 1;
    const res = await fetch(`${baseUrl}/rest/v1/${table}?select=*`, {
      headers: { apikey: key, Authorization: `Bearer ${key}`, Range: `${start}-${end}` },
    });
    if (res.status === 404) return []; // Optional migration table not yet present
    if (!res.ok) throw new Error(`Export failed for ${table}: HTTP ${res.status}`);
    const chunk = await res.json();
    if (!Array.isArray(chunk) || chunk.length === 0) break;
    rows.push(...chunk);
    if (chunk.length < PAGE_SIZE) break;
  }
  return rows;
}

async function exportStorageBuckets(baseUrl, key) {
  const out = {};
  for (const bucket of STORAGE_BUCKETS) {
    const files = [];
    const listRes = await fetch(`${baseUrl}/storage/v1/object/list/${bucket}`, {
      method: 'POST',
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prefix: '', limit: 1000, offset: 0 }),
    });
    if (!listRes.ok) { out[bucket] = { skipped: `HTTP ${listRes.status}`, files: [] }; continue; }
    const entries = await listRes.json();
    const walk = async (prefix, items) => {
      for (const item of items) {
        const fullPath = prefix ? `${prefix}/${item.name}` : item.name;
        if (item.id === null) {
          const subRes = await fetch(`${baseUrl}/storage/v1/object/list/${bucket}`, {
            method: 'POST',
            headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ prefix: fullPath, limit: 1000, offset: 0 }),
          });
          if (subRes.ok) await walk(fullPath, await subRes.json());
        } else {
          const dl = await fetch(`${baseUrl}/storage/v1/object/${bucket}/${encodeURI(fullPath)}`, {
            headers: { apikey: key, Authorization: `Bearer ${key}` },
          });
          if (dl.ok) {
            const b = Buffer.from(await dl.arrayBuffer());
            files.push({ path: fullPath, mime: dl.headers.get('content-type') || 'application/octet-stream', size: b.length, b64: b.toString('base64') });
          }
        }
      }
    };
    await walk('', Array.isArray(entries) ? entries : []);
    out[bucket] = { count: files.length, files };
  }
  return out;
}

async function main() {
  const { cmd, opts } = parseArgs(process.argv.slice(2));
  const passphrase = String(process.env.BACKUP_PASSPHRASE || '');

  if (cmd === 'export') {
    const baseUrl = String(process.env.BACKUP_SUPABASE_URL || '').replace(/\/+$/, '');
    const key = String(process.env.BACKUP_SERVICE_ROLE_KEY || '').trim();
    if (!baseUrl || !key || !opts.out) throw new Error('Set BACKUP_SUPABASE_URL, BACKUP_SERVICE_ROLE_KEY, BACKUP_PASSPHRASE, and --out <dir>.');
    assertNotInsideRepo(opts.out);
    fs.mkdirSync(opts.out, { recursive: true });

    const tables = {};
    for (const t of CRITICAL_TABLES) {
      tables[t] = await fetchTableAll(baseUrl, key, t);
    }
    const storage = opts.includeStorage ? await exportStorageBuckets(baseUrl, key) : {};
    const plain = buildArchivePayload(tables, storage);
    const enc = encryptBuffer(plain, passphrase);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const outFile = path.join(path.resolve(opts.out), `synora-backup-${stamp}.enc`);
    fs.writeFileSync(outFile, enc, { mode: 0o600 });
    console.log(JSON.stringify({ ok: true, outFile, bytes: enc.length, tables: Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, v.length])) }, null, 2));
    return;
  }

  if (cmd === 'verify') {
    if (!opts.file) throw new Error('Pass --file <backup.enc>.');
    const payload = parseAndVerifyArchive(decryptBuffer(fs.readFileSync(opts.file), passphrase));
    console.log(JSON.stringify({ ok: true, createdAt: payload.createdAt, counts: payload.counts, storageBuckets: Object.keys(payload.storage || {}) }, null, 2));
    return;
  }

  if (cmd === 'restore-staging') {
    const restoreUrl = String(process.env.RESTORE_SUPABASE_URL || '').replace(/\/+$/, '');
    const restoreKey = String(process.env.RESTORE_SERVICE_ROLE_KEY || '').trim();
    if (!restoreUrl || !restoreKey || !opts.file) throw new Error('Set RESTORE_SUPABASE_URL, RESTORE_SERVICE_ROLE_KEY, BACKUP_PASSPHRASE, and --file <backup.enc>.');
    if (restoreUrl.includes(PROD_REF)) {
      throw new Error('REFUSING_PROD_RESTORE: Never run automated restore against production!');
    }
    const payload = parseAndVerifyArchive(decryptBuffer(fs.readFileSync(opts.file), passphrase));
    const restored = {};
    for (const table of CRITICAL_TABLES) {
      const rows = payload.tables?.[table];
      if (!Array.isArray(rows) || rows.length === 0) { restored[table] = 0; continue; }
      for (let i = 0; i < rows.length; i += 250) {
        const chunk = rows.slice(i, i + 250);
        const res = await fetch(`${restoreUrl}/rest/v1/${table}`, {
          method: 'POST',
          headers: {
            apikey: restoreKey,
            Authorization: `Bearer ${restoreKey}`,
            'Content-Type': 'application/json',
            Prefer: 'resolution=merge-duplicates,return=minimal',
          },
          body: JSON.stringify(chunk),
        });
        if (!res.ok) throw new Error(`Restore failed for ${table}: HTTP ${res.status}`);
      }
      restored[table] = rows.length;
    }
    console.log(JSON.stringify({ ok: true, restoredTo: restoreUrl, restored }, null, 2));
    return;
  }

  console.error('Usage: node scripts/backup-encrypted.mjs <export|verify|restore-staging> [--out <dir>] [--file <enc>] [--include-storage]');
  process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error('BACKUP_ERROR:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
