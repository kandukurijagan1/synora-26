# Security Architecture & Operations Guide (`SECURITY.md`)

**Last Updated:** 2026-12-22 (Branch: `security/complete-remediation`)

## 1. Secrets Management
- **Frontend bundle (`VITE_*`):** Only public config values live in `.env` (`VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_PRIMARY_ADMIN_EMAIL`, `VITE_APPS_SCRIPT_URL`). Never prefix private secrets, service-role keys, SMTP keys, or admin passcodes with `VITE_`.
- **Google Apps Script Properties:** Read strictly from `PropertiesService.getScriptProperties()` (`PRIMARY_ADMIN_EMAIL`, `AUTHORIZED_ADMIN_EMAILS`, `SESSION_SECRET`, optional `ADMIN_PASSCODE`, optional `ADMIN_USERNAME` / `ADMIN_PASSWORD`, `RECEIPT_FOLDER_ID`). Hardcoded personal email fallbacks have been removed from `google-apps-script/Code.gs`.
- **College Mailer Script Properties:** `MAILER_SECRET` (minimum 16 chars; 32+ random chars recommended).
- **Supabase Edge Functions:** `COLLEGE_MAILER_URL`, `COLLEGE_MAILER_SECRET`, `RESEND_API_KEY` (or `BREVO_API_KEY`), `FROM_EMAIL`, `ALLOWED_ORIGIN` (comma-separated origin allowlist). Never deploy `send-certificate-email` with `--no-verify-jwt`.
- **Git hygiene:** `.gitignore` excludes `.env` and `.env.*` (except `.env.example`). `.github/dependabot.yml` schedules weekly npm and GitHub Actions security updates.

## 2. Authentication, OTP & Session Security
- **Primary identity:** Supabase Auth (Google OAuth, PKCE flow) backed by `public.organizer_access` and `public.auth_has_role(text[])` (hits `organizer_access_pkey` with InitPlan-cached `(select auth.jwt())`).
- **Apps Script OTP (`handleSendAdminOtp` / `handleVerifyAdminOtp`):**
  - Generated server-side via `Utilities.getUuid()` + HMAC-SHA256 (`SESSION_SECRET`) with rejection sampling — **no `Math.random()`** and no modulo bias.
  - Stored salted + SHA-256-hashed (peppered with `SESSION_SECRET`) in `CacheService` for 5 minutes; max 5 verification attempts; prior OTP invalidated on re-issue; consumed immediately on success.
  - User-enumeration protection: returns the exact same neutral message for authorized and unauthorized emails.
  - Rate limits: 60s per-email cooldown, 5 requests / 15 min per email, and 60 requests / 15 min global cap.
- **Apps Script Admin Login (`handleAdminLogin`):**
  - Rate-limited (5 failed attempts / 15 min per account + 30 global / 15 min).
  - Issues short-lived session tokens (2h admin/staff, 4h judge) stored hashed in `CacheService`.
- **Evaluator PIN Authentication (`verifyEvaluatorPinHash` / `handleVerifyEvaluatorLogin`):**
  - **Plaintext AND legacy fast `sha256$` PINs removed/rejected** — only RFC-2898 **PBKDF2-HMAC-SHA256** (`pbkdf2-sha256$10000$<salt>$<hex>`, peppered with `SESSION_SECRET`) is accepted. *(Apps Script has no native Argon2id/bcrypt primitive.)*
  - **`ADMIN_PASSCODE` impersonation override removed** from evaluator login.
  - Minimum evaluator PIN length raised to 6 characters; auto-IDs use `Utilities.getUuid()` instead of `Math.random()`.
  - Updating or deleting an evaluator rotates `eval_ver_<hash>` in `ScriptProperties`, immediately invalidating active sessions for that judge.
  - Legacy plaintext rows can be upgraded via `migrateLegacyEvaluatorPins()`; legacy fast `sha256$` rows (irreversible) and short rows are flagged `RESET_REQUIRED` + `REVOKED` for admin reset.

## 3. Google Drive Receipt Storage
- `DriveApp.Access.ANYONE_WITH_LINK` has been **completely removed** from `setup()` and `saveReceiptToDrive()`.
- `DriveApp.getRootFolder()` fallback has been **completely removed** — uploads fail closed if the private folder is unavailable.
- Both folder and every uploaded file are explicitly set to `DriveApp.Access.PRIVATE, DriveApp.Permission.NONE`.
- `saveReceiptToDrive()` enforces: 5 MB max decoded size, magic-byte file signature check (`PNG`, `JPEG`, `WebP`, `PDF`), declared-vs-detected MIME match, sanitized random UUID filename, and Sheet formula-injection neutralization (`sanitizeSheetCell()`).
- **Required one-time manual action for existing Drive files:** Run `lockDownExistingReceiptsFolder()` in the Apps Script Editor to recursively audit subfolders, revoke `ANYONE_WITH_LINK` / non-private access, and remove explicit non-owner viewers/editors across all existing receipt files.

## 4. Supabase Database & RLS
- **Applied live on `kkxhnsqtigeqgcbljniu` through migration `016_db_speed_and_security_hardening.sql`:**
  - RLS enabled on all `public` tables; `active_sessions`, `user_pings`, `user_ping_dismissals` have zero direct Data API grants.
  - `team_password` plaintext column cleared (`0` live rows) and forced `NULL` by `sync_team_password_hash()` (bcrypt `team_password_hash` retained).
  - `TRUNCATE`, `TRIGGER`, `REFERENCES` revoked from `anon, authenticated`; `INSERT`/`UPDATE`/`DELETE` revoked from `anon`.
  - Trigger functions (`enforce_registration_open`, `prevent_duplicate_utr`, `sync_team_password_hash`) and legacy password RPCs (`verify_team_login`, `create_mentor_request_verified`, `lock_team_problem_statement_verified`, `submit_team_project`) revoked from `PUBLIC, anon, authenticated`.
  - `check_utr_available()` restricted to signed-in `authenticated` users only (`auth.uid() is not null`).
  - `normalize_utr()` and `extract_lower_emails()` pinned to `SET search_path = pg_catalog`.
  - All 5 `auth_rls_initplan` warnings, 1 `multiple_permissive_policies` warning, and 1 `unindexed_foreign_keys` notice fixed.
- **Staged (NOT yet applied to prod):** `supabase/migrations/017_security_remediation_hardening.sql` adds:
  - Append-only `trg_immutable_audit_logs` trigger.
  - `total_score` bounds check constraints (`0..400`, `NOT VALID`).
  - `security_rate_limits` table + `service_role`-only `consume_rate_limit()` RPC.
  - Tighter `get_public_pass(p_query)` (min 6 chars, removes trivial `team_name` enumeration, preserves Pass ID and exact Leader Email lookup).

## 5. Edge Functions & Mailer
- `supabase/functions/send-certificate-email/index.ts`:
  - Null-safe `if (accessErr || !accessRow)` check before reading `accessRow.role` (fixes 500 crash).
  - Validates magic bytes for **all 4** MIME types (`ZIP`, `PDF`, `PNG`, `JPEG`).
  - Enforces body size limit on **actual `req.text()` length** (blocks missing `content-length` bypass).
  - Uses explicit CORS origin allowlist (`ALLOWED_ORIGIN` or built-in defaults) + `X-Content-Type-Options: nosniff`.
  - Sanitizes upstream provider errors (logged server-side only).
- `supabase/functions/upload-registration-doc/index.ts`:
  - Enforces actual `req.text()` size limit, magic-byte check, bcrypt `verify_team_upload_secret`, atomic conditional DB update + orphan cleanup, CORS allowlist, and per-IP / per-team rate limit (10/min).
- `google-apps-script/CollegeMailer.gs`:
  - Enforces raw body (22 MB) and combined attachment (15 MB) caps, magic-byte verification for all 4 MIME types, and strips `\r`/`\n` from `to`, `subject`, and `senderName`.

## 6. Frontend & HTTP Security Headers
- `src/services/api.ts`: `setScriptUrl()` accepts only `https://script.google.com/macros/s/<id>/exec`; `generateSecureTeamId()` throws if Web Crypto is unavailable (no `Math.random()` fallback).
- `src/services/storageService.ts`: async magic-byte signature verification before upload; Web Crypto random suffixes only.
- `src/services/supabaseApi.ts`: Web Crypto only for `createOperationId()` and `generateTeamPassword()`; `team_password` omitted from roster queries; micro-caches + in-flight deduplication on `listTeamsFromSupabase`, `fetchAccessList`, and `fetchMyRegisteredTeamFromSupabase`.
- Headers configured in `public/_headers`, `netlify.toml`, and `index.html` (`Content-Security-Policy`, `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`).

## 7. Required Manual Incident Response & Rollout Checklist
1. **Rotate historically exposed credentials** found in Git history (values redacted): Telegram Bot Token (`7bdf344`, `0e49567`, `fff6c67`, `1ff82c9`, `fe70b97`), legacy Apps Script passcodes/session secret, and any legacy evaluator PINs.
2. **Redeploy `google-apps-script/Code.gs` and `CollegeMailer.gs`** as new Web App versions; set `PRIMARY_ADMIN_EMAIL`, `AUTHORIZED_ADMIN_EMAILS`, `SESSION_SECRET`, `RECEIPT_FOLDER_ID`.
3. **Run `lockDownExistingReceiptsFolder()`** and **`migrateLegacyEvaluatorPins()`** once inside the Apps Script Editor.
4. **Provision staging Supabase**, apply `017_security_remediation_hardening.sql`, run `supabase/tests/verify_security_and_rls.sql`, then approve prod rollout.
5. **Redeploy both Edge Functions** with `ALLOWED_ORIGIN` set (`send-certificate-email` with JWT verification ON; `upload-registration-doc --no-verify-jwt`).
6. **Optional:** Enable Leaked Password Protection in Supabase Auth dashboard; enable GitHub Secret Scanning / Push Protection in repository Settings.
7. **Git history rewrite:** Only consider scrubbing history with `git filter-repo` AFTER all exposed credentials have been revoked/rotated and collaborators are notified.
