# Security Architecture & Operations Guide (`SECURITY.md`)

## 1. Secrets Management
- **Frontend bundle (`VITE_*`):** Only public configuration values live in `.env` (`VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_PRIMARY_ADMIN_EMAIL`, `VITE_APPS_SCRIPT_URL`). Never prefix private secrets, service-role keys, SMTP keys, or admin passcodes with `VITE_`.
- **Google Apps Script Properties:** Secrets (`PRIMARY_ADMIN_EMAIL`, `AUTHORIZED_ADMIN_EMAILS`, `SESSION_SECRET`, and optional `ADMIN_PASSCODE` for CLI staging scripts only) are read strictly via `PropertiesService.getScriptProperties()`. Telegram connectivity and all hardcoded credentials/fallbacks have been removed from `google-apps-script/Code.gs`.
- **Supabase Edge Functions:** Configure `RESEND_API_KEY` (or `BREVO_API_KEY`), `FROM_EMAIL`, and optionally `ALLOWED_ORIGIN` via `supabase secrets set`. Never deploy `send-certificate-email` with `--no-verify-jwt`.
- **Git hygiene:** `.gitignore` ignores `.env` and `.env.*` (except `.env.example`). Never include `.env` or `.git` directories with legacy history in external ZIP archives.

## 2. Authentication & Session Architecture
- **Primary identity provider:** Supabase Auth (Google OAuth) paired with `public.organizer_access` role lookup via `public.auth_has_role(text[])`.
- **Client helper (`src/utils/security.ts`):**
  - Hardcoded master passcode hash directories and static signing salts have been removed.
  - `restoreSupabaseOrganizerSession()` validates active Supabase Auth JWT sessions and reads the authoritative role row from `organizer_access`.
  - Passcode logins (`authenticatePasscode`) validate exclusively against the backend `adminlogin` endpoint.
- **OTP verification (`SEC-005`):**
  - OTPs are generated server-side inside Google Apps Script (`handleSendAdminOtp`), salted + SHA-256 hashed, stored in `CacheService` with a 5-minute TTL, rate-limited (5 requests / 15 min per email), and capped at 5 verification attempts (`handleVerifyAdminOtp`).
  - OTP values are never returned to the browser, never stored in `sessionStorage`, and never logged to Telegram.
  - Authorized email allowlist checks use strict exact match (`===`), eliminating `startsWith()` prefix spoofing.

## 3. Role-Based Authorization (Backend Enforced)
- **Google Apps Script middleware (`requireAuthorizedRequest`):**
  - Public routes: health ping, `register` (POST), `getticket` / `pass` (data-minimized public view unless authenticated staff), `sendadminotp`, `verifyadminotp`, `adminlogin`, `verifyevaluatorlogin`.
  - Staff routes (`superadmin`, `admin`, `coordinator`, `reception`, `verifier`, `judge`): `getallteams`, `getattendance`, `getstats`.
  - Check-in routes (`superadmin`, `admin`, `coordinator`, `reception`): `checkin`.
  - Admin routes (`superadmin`, `admin`): `uncheck`, `processemails`, `repairsheet`, `recalculaterounds`, `getevaluators`, `addevaluator`, `deleteevaluator`.
  - Certificate mail (`superadmin`, `admin`, `verifier`): `sendemail`.
  - Judging (`judge`, `admin`, `superadmin`): `submitevaluation` derives `judgeId` and `judgeName` strictly from the verified server session token and recomputes totals server-side (0–25 per criterion). `getevaluations` scopes judges strictly to their own rows.
- **Evaluator credentials:** PINs are stored as salted SHA-256 hashes (`sha256$<salt>$<hash>`) and never returned in `handleGetEvaluators`. Failed logins are rate-limited (5 attempts / 10 min per judge ID).

## 4. Database Security (PostgreSQL + RLS)
Migration `supabase/migrations/002_security_hardening.sql`:
- Revokes public `INSERT` / `UPDATE` / `DELETE` privileges from `anon` and drops legacy permissive `FOR ALL` policies.
- Grants `anon` `SELECT` only on active `announcements`, `event_config`, active `problem_statements`, and active `judging_rubrics`.
- Enforces separate `SELECT`, `INSERT`, `UPDATE`, `DELETE` policies for `authenticated` staff checked via `public.auth_has_role(...)`.
- Revokes `EXECUTE` on `auth_has_role(text[])` and `sync_team_password_hash()` from `public` / `anon`.
- Adds immutable `public.audit_logs` (read-only for admins; written by `SECURITY DEFINER` RPCs).
- **Concurrency-safe RPCs:**
  - `lock_team_problem_statement_verified`: verifies team ownership (bcrypt Entry Ref) or admin role, locks both `teams` and `problem_statements` rows (`pg_advisory_xact_lock` + `FOR UPDATE`), and logs to `audit_logs`.
  - `submit_team_project`: verifies ownership, check-in, PS lock, one-time submission lock, `submission_edit_unlocked`, server-side deadline (`event_config.submission_deadline`), and `http(s)://` URL schemes. Client-supplied `bypassDeadline` / `editUnlocked` flags are completely ignored/removed.
  - `create_mentor_request_verified`: validates checked-in team ownership and caps open requests at 3 per team.

## 5. Team Passwords & Participant Data Minimization
- `sync_team_password_hash()` hashes `team_password` with bcrypt (`pgcrypto` in `extensions` schema) and clears the plaintext column (`NEW.team_password := NULL`).
- `verify_team_login` verifies exclusively against `team_password_hash` and strips both `team_password` and `team_password_hash` from returned JSON.
- `src/services/supabaseApi.ts` no longer stores plaintext team passwords in `localStorage` and actively clears any legacy `synora_team_passwords_v1` entry.
- `src/components/team/TeamPortalView.tsx` strips `teamPassword` before persisting the UI session snapshot to `localStorage`.
- Public Apps Script pass endpoints return masked email/phone fields without payment receipts, transaction IDs, or member contact PII.

## 6. Storage Security
- `receipts` (private, 5 MB max: PNG/JPEG/WebP/PDF) — stores payment screenshots & ID cards.
- `submissions` (private, 10 MB max: PDF/PNG/JPEG) — stores pitch decks & submission assets.
- `event-media` (public read, admin write, 5 MB max: PNG/JPEG/WebP) — public banners & templates only.
- `src/services/storageService.ts` validates MIME type, size, sanitized filenames, prevents overwrites (`upsert: false`), and issues signed URLs (`getSignedStorageUrl`) for private buckets.

## 7. API, JSONP & Email Security
- **JSONP (`SEC-017`):** Callbacks must match `/^[a-zA-Z_$][a-zA-Z0-9_$.]{0,60}$/`; invalid callbacks are rejected with JSON error.
- **Database RPCs & Data Minimization:**
  - `get_public_pass(p_query)`: read-only `SECURITY DEFINER` RPC returning masked email/phone digital pass fields under strict RLS (no `txn_id`, receipts, `team_password`, or `team_password_hash`).
  - `verify_team_login`: index-backed lookup (`idx_teams_team_id_upper`, `idx_teams_team_name_lower`, `idx_teams_leader_phone_last10`) that evaluates bcrypt once per matched candidate (up to 3) instead of running `crypt()` inside `ORDER BY`.
- **Registration Document Upload Edge Function (`upload-registration-doc`):**
  - Intentionally public (`--no-verify-jwt`) for anonymous registration uploads, strictly guarded by:
    - bcrypt team ownership verification via `service_role`-only RPC `public.verify_team_upload_secret(p_team_id, p_team_password)` (blocks first-write hijacking of pending teams).
    - `teamId` regex allowlist (`/^[A-Z0-9-]{4,32}$/`), raw request size cap (`8 MB`), decoded size cap (`5 MB`), MIME allowlist (`image/png`, `image/jpeg`, `image/webp`, `application/pdf`), and decoded magic-byte header verification.
    - Atomic conditional DB update (`checked_in = false` and target URL column `IS NULL`) with `upsert: false` and automatic Storage orphan cleanup if a concurrent update loses the race.
- **Certificate Edge Function (`send-certificate-email`):**
  - Verifies real Supabase Auth Bearer JWT (`auth.getUser(jwt)`) and rejects publishable/anon keys.
  - Confirms caller role in `organizer_access` (`admin`, `verifier`, `coordinator`).
  - Fetches authoritative `leader_email`, `team_name`, `leader_name`, and eligibility (`checked_in`, `problem_statement_locked`, `certificate_status = 'issued'`) directly from Postgres.
  - Validates attachment count (max 10), MIME allowlist (PDF/PNG/JPEG), single size (5 MB), total size (12 MB), HTML-escapes all email body fields, enforces a 2-minute anti-duplicate dispatch window, and returns generic public errors.

## 8. Incident Response (Required Manual Rotation Checklist)
Because historical credentials appeared in earlier source files / chat / Git commits, **rotate/revoke immediately**:
1. Revoke and regenerate the Telegram Bot token via `@BotFather`, then update `TELEGRAM_BOT_TOKEN` in Apps Script Properties.
2. Change the Google Apps Script admin password, `ADMIN_PASSCODE`, and `SESSION_SECRET` inside Script Properties.
3. Rotate any exposed Supabase secret API key (`sb_secret_...`) in Supabase Dashboard -> Project Settings -> API Keys.
4. Reset any organizer/evaluator PINs created prior to hashed PIN storage.
5. Do not share `.git` archives containing exposed commits; consider scrubbing history only after coordinating with all collaborators.
