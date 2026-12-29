# Encrypted Off-Site Backup & Disaster Recovery Runbook (₹0/mo)

## What Is Backed Up
- **PostgreSQL tables (`17` critical tables, paginated in `1,000`-row chunks):** `event_config`, `organizer_access`, `external_auth_identities`, `auth_onboarding_status`, `problem_statements`, `teams`, `judge_scores`, `multi_judge_scores`, `judging_rubrics`, `announcements`, `mentor_requests`, `event_feedback`, `support_tickets`, `email_dispatch_log`, `registration_counters`, `audit_logs`, `security_alerts`.
- **Uploaded Storage buckets (with `--include-storage`):** `receipts` (private), `submissions` (private), and `event-media` (public).
- **Encryption:** AES-256-GCM authenticated encryption with `scryptSync` (`N=16384, r=8, p=1`), random 16-byte salt, random 12-byte IV, 16-byte GCM auth tag, plus inner SHA-256 manifest verification.
- **Off-site rule:** `scripts/backup-encrypted.mjs` **refuses** any `--out` path inside the git repository, `public/`, or `dist/`. Store `.enc` archives in a private off-site folder (e.g., encrypted local folder synced to a private Google Drive account with 2-Step Verification). **Never** upload backups to GitHub, Netlify, or public Storage buckets.

## Free-Tier Automated Schedule
- **Event day (every 30–60 minutes):** Windows Task Scheduler (or cron) runs `scripts/backup-encrypted.mjs export --out "C:\Users\ADMIN\SynoraBackups" --include-storage` using environment variables stored outside Git.
- **RPO (Potential Data Loss):** `≤ 60 minutes` on event day (or `24 hours` with daily pre-event schedule). Note: Supabase Free Tier does **not** include Point-in-Time Recovery (PITR) or automated daily snapshots.
- **RTO (Measured Target Recovery Time):** `10–25 minutes` for 500 teams (`~20–30 MB` DB + Storage) restoring via `restore-staging` or SQL/Dashboard.

## Commands
```powershell
# 1. Encrypted backup (sets 0600 mode, refuses paths inside repo)
$env:BACKUP_SUPABASE_URL = "https://<project-ref>.supabase.co"
$env:BACKUP_SERVICE_ROLE_KEY = "<server-only-service-role-key>"
$env:BACKUP_PASSPHRASE = "<24+-char-passphrase-stored-in-password-manager>"
node scripts/backup-encrypted.mjs export --out "C:\Users\ADMIN\SynoraBackups" --include-storage

# 2. Verify archive integrity (decrypts in memory only)
node scripts/backup-encrypted.mjs verify --file "C:\Users\ADMIN\SynoraBackups\synora-backup-<timestamp>.enc"

# 3. Restore test to ISOLATED STAGING ONLY (unconditionally refuses production ref!)
$env:RESTORE_SUPABASE_URL = "https://kiossshtvsrdmlbtqtez.supabase.co"
$env:RESTORE_SERVICE_ROLE_KEY = "<staging-service-role-key>"
node scripts/backup-encrypted.mjs restore-staging --file "C:\Users\ADMIN\SynoraBackups\synora-backup-<timestamp>.enc"
```

## Verification Status
- **Encryption / tamper-detection / SHA-256 / repo-path-block unit tests:** `PASS` (automated in `tests/security-hardening-044-backup.test.mjs`).
- **Live production export + staging DB restore drill:** `UNVERIFIED` (requires owner-supplied `BACKUP_SERVICE_ROLE_KEY` and `RESTORE_SERVICE_ROLE_KEY` outside chat; never paste service-role keys into prompts or Git).
