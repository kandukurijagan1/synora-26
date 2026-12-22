# CRISPR '26 — Unified Event, Judging & Certificate Platform

> Full-stack event portal built with **React 18 + TypeScript + Vite 6 + Tailwind CSS 3 + Supabase** (with Google Apps Script as secondary fallback), uniting registration, offline QR check-in, team portal, live mentor help queue, project submissions, multi-judge evaluation, live stage rankings, and winner-badged certificates.

## Routes
- **`/`** — Public landing page, live announcement banner, schedule & registration
- **`/#pass`** — Digital entry pass lookup, PDF badge, and calendar reminders
- **`/#team`** — Check-in-gated Team Portal (unique password `CR26-XXXXXX`, dynamic PS lock with quotas, project submissions, live mentor help requests, ZIP certificates)
- **`/#organizer`** — Role-scoped Organizer Desk (Attendance/QR scanner with `Ctrl+V`, Judge Evaluation Sheet, Multi-Judge Leaderboard, Certificates & Mail Hub with Winner Auto-Badges, Analytics + Judge Completion Matrix + Live Mentor Queue + Broadcast, Access Control, Event Setup + Database Health Check)
- **`/#stage`** — Fullscreen TV/projector live leaderboard with Freeze/Unfreeze toggle

## Setup & Deployment

### 1. Environment Variables
Copy `.env.example` to `.env`:
```env
VITE_SUPABASE_URL=https://your-project-id.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=your-publishable-key
```
*(Never place `sb_secret_...` / service role keys inside `.env` or any `VITE_*` variable.)*

### 2. Run Locally & Build
```powershell
npm install
npm run dev      # Dev server
npm run build    # Typecheck + production bundle
npm run preview  # Preview dist/
```

### 3. Supabase Database Migration
Run [supabase/migrations/001_production_upgrade.sql](supabase/migrations/001_production_upgrade.sql) in the Supabase SQL Editor to create/upgrade:
- `teams` (Storage URLs, project submissions, bcrypt password hash, `certificate_emailed_at`)
- `event_config`, `problem_statements` (with team quotas), `judging_rubrics`
- `multi_judge_scores`, `mentor_requests`, `email_dispatch_log`
- Storage buckets: `event-media` and `submissions`
- Server-side `SECURITY DEFINER` RPCs: `lock_team_problem_statement`, `verify_team_login`
- Commented **Strict Production RLS** block ready to enable once Google Auth is turned on in **Supabase → Authentication → Providers**

### 4. Scalable Email Edge Function (Optional, replaces 100/day Gmail limit)
Deploy [supabase/functions/send-certificate-email/index.ts](supabase/functions/send-certificate-email/index.ts):
```powershell
supabase functions deploy send-certificate-email
supabase secrets set RESEND_API_KEY=re_xxx FROM_EMAIL="CRISPR '26 <noreply@yourdomain.com>"
```
Supports **Resend** (`RESEND_API_KEY`) and **Brevo** (`BREVO_API_KEY`), with automatic fallback to Google Apps Script and batch-limit protection in the Certificates Hub.
