# Production Deployment Guide (`DEPLOYMENT.md`)

## 1. Prerequisites
- Node.js 20+ (tested on Windows with Node built-in test runner `node:test`)
- Supabase project (Postgres 17+ with `pgcrypto` in `extensions` schema)
- Google Account owning the Registration & Evaluation Google Sheet + Apps Script Web App
- Resend or Brevo account (for certificate email dispatch Edge Function)
- Static host (Netlify / Vercel / Cloudflare Pages)

## 2. Environment Setup
1. Copy `.env.example` to `.env`:
   - `VITE_SUPABASE_URL` — your Supabase project URL
   - `VITE_SUPABASE_PUBLISHABLE_KEY` — publishable/anon key (safe for frontend once strict RLS is applied)
   - `VITE_PRIMARY_ADMIN_EMAIL` — primary superadmin Google email
   - `VITE_APPS_SCRIPT_URL` — deployed Apps Script Web App `/exec` URL
2. Do **not** add `RESEND_API_KEY`, `BREVO_API_KEY`, `ADMIN_PASSCODE`, `COLLEGE_MAILER_SECRET`, or `SUPABASE_SERVICE_ROLE_KEY` to `.env` or static-host client variables.

## 3. Supabase Configuration & Database Migrations
1. Run `supabase/schema.sql` (fresh project only) OR `supabase/migrations/001_production_upgrade.sql` (if upgrading an older schema).
2. Enable **Google OAuth** in Supabase Dashboard → Authentication → Providers → Google, and add your production origin (`https://your-domain.com/#organizer`) to Redirect URLs.
3. Ensure your primary admin email exists in `public.organizer_access` with `role = 'admin'`.
4. Run **`supabase/migrations/002_security_hardening.sql`** in Supabase SQL Editor.
   - Verify all existing teams remain intact and have `team_password_hash` populated before optionally running the commented `UPDATE public.teams SET team_password = NULL WHERE team_password_hash IS NOT NULL;`.
   - Public Digital Pass lookup works under strict RLS via the data-minimized `public.get_public_pass(text)` RPC (`fetchPublicPassFromSupabase` fallback wired in `src/services/supabaseApi.ts`).
   - Anonymous registration receipt/ID-card uploads work securely under strict RLS via `upload-registration-doc` Edge Function into the private `receipts` bucket (otherwise fall back to Base64 columns).
5. Note on event dates: update `event_date`, `date_formatted`, and `submission_deadline` inside `public.event_config` (or Event Setup tab in Organizer Desk) before launching a new edition.

## 3B. Isolated Staging Environment Setup
1. Create a **separate** Supabase project dedicated to staging (never share production credentials or real participant data).
2. Copy `.env.staging.example` to `.env.staging` (gitignored) and fill `STAGING_SUPABASE_URL` and `STAGING_SUPABASE_KEY`.
3. Run on staging in order:
   - `supabase/schema.sql` (or `001_production_upgrade.sql`)
   - `supabase/migrations/002_security_hardening.sql`
   - `supabase/seeds/staging_test_data.sql` (synthetic teams `SYN26-STG1-0001`..`0005`; safety-guarded to abort if >100 teams exist)
   - `supabase/tests/verify_security_and_rls.sql` (verifies RLS on all 11 tables, zero `anon` `FOR ALL` policies, indexes, password clearing trigger, `get_public_pass` masking, ownership checks, URL validation, private buckets, and simulated `anon` denials inside a rolled-back block).

## 4. Supabase Edge Functions
Configure secrets:
```bash
supabase secrets set RESEND_API_KEY=re_xxxxxxxxx
supabase secrets set FROM_EMAIL="CRISPR '26 <noreply@your-verified-domain.com>"
supabase secrets set ALLOWED_ORIGIN="https://your-production-domain.com"
```
Deploy `send-certificate-email` **with JWT verification enabled** (default), and deploy `upload-registration-doc` for anonymous pending registration uploads into the private `receipts` bucket:
```bash
supabase functions deploy send-certificate-email
supabase functions deploy upload-registration-doc --no-verify-jwt
```

## 5. Google Apps Script Deployment
1. Open the Apps Script Editor bound to your spreadsheet.
2. Replace the script code with the latest `google-apps-script/Code.gs`.
3. Open **Project Settings → Script Properties** (or run `setupScriptProperties(...)` once from the editor without saving secrets in code) and set:
   - `PRIMARY_ADMIN_EMAIL`
   - `AUTHORIZED_ADMIN_EMAILS` (comma-separated organizer Google emails)
   - `SESSION_SECRET` (random strong string)
   - `ADMIN_PASSCODE` *(optional — only needed if running CLI staging scripts `test_sync.js` / `test_checkin.js`; Organizer Desk uses Google Sign-In or Email OTP!)*
4. Click **Deploy → Manage deployments → Edit → New version → Deploy** so the updated routes and authorization middleware go live.

## 6. Clean Build & Automated Verification
```bash
npm ci
npm run typecheck
npm test
npm run build
```

## 7. Frontend Hosting (Netlify)
- Build command: `npm run build`
- Publish directory: `dist`
- Environment variables: `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_PRIMARY_ADMIN_EMAIL`, `VITE_APPS_SCRIPT_URL`
- SPA redirect rule is provided in `_redirects`.

## 8. Staging Tests (Never Run Against Production Attendance Data)
```bash
ALLOW_STAGING_TEST=true APPS_SCRIPT_URL=https://.../exec ADMIN_PASSCODE=... node test_sync.js
ALLOW_STAGING_TEST=true APPS_SCRIPT_URL=https://.../exec ADMIN_PASSCODE=... TEST_TEAM_ID=SYN26-TEST-0001 node test_checkin.js
STAGING_SUPABASE_URL=https://... STAGING_SUPABASE_KEY=... LOAD_TIERS=100,250,500 node scripts/load-test-500.mjs
```
