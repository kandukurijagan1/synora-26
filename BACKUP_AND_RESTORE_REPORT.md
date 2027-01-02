# SYNORA-26 — Backup and Restore Report

**Date:** 2027-01-02  
**Utility:** [`scripts/backup-encrypted.mjs`](file:///c:/Users/ADMIN/Downloads/hackathon%20website/scripts/backup-encrypted.mjs) · Runbook: [`docs/BACKUP_AND_DISASTER_RECOVERY.md`](file:///c:/Users/ADMIN/Downloads/hackathon%20website/docs/BACKUP_AND_DISASTER_RECOVERY.md)  
**Overall Drill Status:** **`BLOCKED`** (requires `BACKUP_SERVICE_ROLE_KEY`, `RESTORE_SERVICE_ROLE_KEY` for staging, and owner-chosen 24+ char passphrase outside chat/AI logs).

---

## Implemented Backup & Recovery Safeguards (`VERIFIED — STATIC`)
- **Encryption:** Node.js built-in **AES-256-GCM + `scryptSync`** (random 16-byte salt, 12-byte IV, authenticated GCM tag, SHA-256 integrity manifest). Zero paid services, zero plaintext temp files.
- **Repository isolation:** Utility refuses to write backup archives inside the git repo, `public/`, or `dist/`.
- **Production protection:** `restore-staging` mode **unconditionally refuses** production ref `kkxhnsqtigeqgcbljniu`.
- **Tamper-evident audit logs & alerts:** `audit_logs`, `security_alerts`, and `email_dispatch_log` have `UPDATE`/`DELETE`/`TRUNCATE` immutability triggers live on staging & production (`VERIFIED — LIVE` for `audit_logs` & `security_alerts` via `verify-security-posture.sql`; `048` applied for `email_dispatch_log`).
- **Live Monitoring:** Supabase DB Webhook `security_alerts_to_telegram` POSTs `public.security_alerts` `INSERT` events to `telegram-security-guard` using `x-synora-webhook-secret` (`VERIFIED — LIVE` webhook wired).
- **Emergency Lockdown:** `set_security_lockdown(true, reason)` freezes non-admin writes across `teams`, `problem_statements`, `judge_scores`, `multi_judge_scores`, `announcements`, `mentor_requests` while preserving all data (`VERIFIED — LIVE` anon blocked `401`; `044` applied).

## Required Owner Execution — Real Staging Restore Drill (`BLOCKED`)
1. Export encrypted backup (tables + private storage buckets) to an off-repo folder:
   ```powershell
   $env:BACKUP_SUPABASE_URL = "https://kkxhnsqtigeqgcbljniu.supabase.co"
   $env:BACKUP_SERVICE_ROLE_KEY = "<prod service role key - DO NOT SHARE>"
   $env:BACKUP_PASSPHRASE = "<strong 24+ char passphrase>"
   node scripts/backup-encrypted.mjs export --out "C:\Users\ADMIN\SynoraBackups" --include-storage
   ```
2. Verify archive integrity (decrypts in memory, checks GCM tag + SHA-256 manifest):
   ```powershell
   node scripts/backup-encrypted.mjs verify --file "C:\Users\ADMIN\SynoraBackups\synora-backup-<timestamp>.enc"
   ```
3. Restore to isolated **staging** (`kiossshtvsrdmlbtqtez`) only:
   ```powershell
   $env:RESTORE_SUPABASE_URL = "https://kiossshtvsrdmlbtqtez.supabase.co"
   $env:RESTORE_SERVICE_ROLE_KEY = "<staging service role key>"
   node scripts/backup-encrypted.mjs restore-staging --file "C:\Users\ADMIN\SynoraBackups\synora-backup-<timestamp>.enc"
   ```
4. Confirm row counts match, private storage files download cleanly via signed URLs, and emergency lockdown toggle + recovery work cleanly.

## Event-Day Incident Response (Quick Reference)
1. **Suspected breach / spam / tampering:** Immediately toggle **Emergency Lockdown** from Organizer Desk (`set_security_lockdown(true, '<reason>')`) or set Apps Script Property `REGISTRATIONS_FORCE_CLOSED = true`.
2. **Compromised organizer account:** Delete row from `public.organizer_access` (blocks subsequent JWT calls immediately), revoke Google session, rotate `SESSION_SECRET` privately per `docs/SESSION_SECRET_ROTATION.md`.
3. **Compromised team QR pass:** Call `revoke_team_qr_pass('<TEAM_ID>')` and instruct leader to reopen Digital Pass for a freshly signed `SYN26Q3.*` token.
4. **Restore data:** Never overwrite prod blindly; restore to `kiossshtvsrdmlbtqtez`, inspect diff, then reconcile surgically.
5. **Post-incident:** Review immutable `security_alerts` and `audit_logs`, keep redacted tokens, rotate exposed provider keys privately.

> **Verification note:** `scripts/backup-encrypted.mjs` unit contract test passed (`tests/security-hardening-044-backup.test.mjs`), **but an actual end-to-end encrypted export + staging restore drill has NOT yet been executed (`BLOCKED`).**
