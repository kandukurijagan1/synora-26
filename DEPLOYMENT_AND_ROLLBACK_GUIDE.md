# SYNORA-26 — Deployment & Rollback Guide

> **Safety Gate:** Do NOT deploy unverified changes or run destructive production SQL. Confirm `npm run typecheck`, `npm test`, `npm run build`, and `npm audit --omit=dev` all exit `0` first.

---

## 1. Deployment Sequence (Staging First → Production)

### Step A: Backup Production
1. Supabase Dashboard → **Database → Backups** (or export `public.teams`, `public.event_config`, `public.multi_judge_scores`, `public.event_feedback`).
2. Keep a copy of the Google Sheet (`Sheet1`, `Attendance_CRISPR26`) and record the current Netlify deploy ID (`4a1667a`).

### Step B: Apply SQL Migrations `030`, `031` & `032` (Additive & Idempotent)
Run in Supabase Dashboard → **SQL Editor**, in exact order:
1. [`supabase/migrations/030_scalability_queue_indexes_and_locks.sql`](./supabase/migrations/030_scalability_queue_indexes_and_locks.sql)
2. [`supabase/migrations/031_priority_background_queue_and_health.sql`](./supabase/migrations/031_priority_background_queue_and_health.sql)
3. [`supabase/migrations/032_team_portal_isolation_hardening.sql`](./supabase/migrations/032_team_portal_isolation_hardening.sql)

Verify:
```sql
select * from public.registration_counters;
select public.get_registration_gate_status();
select count(*) from public.registration_sync_queue;
select count(*) from public.background_jobs;
select proname, prosecdef, proconfig
from pg_proc
where pronamespace = 'public'::regnamespace
  and proname in ('get_my_leader_team', 'get_my_registered_team', 'get_my_leader_team_status', 'create_mentor_request_google');
```

*(Post-cleanup optional step: DO NOT run the commented `idx_teams_leader_email_unique` DDL in `030` until the 18 duplicate legacy test rows sharing `kandukurijagan7@gmail.com` are manually confirmed synthetic and deleted.)*

### Step C: Configure Edge Function Secrets & Deploy
Required secrets (Supabase Dashboard → Edge Functions → Secrets):
- `APPS_SCRIPT_URL` — Main `Code.gs` Web App `/exec` URL
- `APPS_SCRIPT_ADMIN_KEY` — Matches `ADMIN_PASSCODE` in `Code.gs` Script Properties
- `SYNC_WORKER_SECRET` — Random 32+ char string
- `COLLEGE_MAILER_URL` & `COLLEGE_MAILER_SECRET` — Certificate mailer only
- `ALLOWED_ORIGIN` — Set to `https://synorahackathon.netlify.app,https://kandukurijagan1.github.io` (important: default fallback in `admin-comms`, `send-certificate-email`, and `upload-registration-doc` omits Netlify unless this secret is set!)
- *(Optional backup)* `RESEND_API_KEY` or `BREVO_API_KEY` + `FROM_EMAIL`

Deploy:
```bash
supabase functions deploy sync-worker --no-verify-jwt
supabase functions deploy send-certificate-email --no-verify-jwt
supabase functions deploy admin-comms --no-verify-jwt
supabase functions deploy upload-registration-doc --no-verify-jwt
```

Schedule `sync-worker` every 1 minute (`pg_cron` + `pg_net` or external cron) sending `POST /functions/v1/sync-worker` with header `x-sync-worker-secret: <SYNC_WORKER_SECRET>` and JSON body `{"limit": 10}`.

Smoke check unauthenticated rejection:
- `POST /functions/v1/sync-worker` → `401`
- `POST /functions/v1/send-certificate-email` → `401`
- `POST /functions/v1/admin-comms` (`{"action":"reply_ticket"}` / `{"action":"notify_admin_event","eventType":"project_submitted"}` / `{"action":"resend_registration_email"}`) → `401` (`submit_ticket` is intentionally public + DB rate-limited)
- `POST /functions/v1/upload-registration-doc` (invalid/missing team secret or session) → `401`/`403`

### Step D: Redeploy Both Google Apps Script Web Apps
1. **Main Registration Script (`google-apps-script/Code.gs`)**
   - Includes Drive upload outside `ScriptLock`, bounded email batching/runtime/dead-letter, exponential lock backoff, `handleResendConfirmation` fallback, AND new POST-only **`batchcheckin`**.
   - **Manage deployments → Edit → Version: New version → Deploy**.
2. **Certificate Mailer (`google-apps-script/CollegeMailer.gs`)**
   - Includes `cm_idem_` 10-min dedup and explicit `rate_limited` status.
   - **Manage deployments → Edit → Version: New version → Deploy**.

### Step E: Deploy Frontend (Only After Approval)
- Push to `main` (only after explicit `"push"`) so Netlify deploys with updated [`netlify.toml`](./netlify.toml) and [`public/_headers`](./public/_headers) (`/*.png`, `/*.jpg`, `/*.ico` cached at edge).
- Confirm `#organizer` → **Live Users** displays **Live System Health & Traffic Control** panel for Chief Admin.

---

## 2. Rollback Procedures

| Component | Instant Rollback Action |
|---|---|
| **Netlify Frontend** | Netlify → Deploys → select previous deploy (`4a1667a`) → **Publish deploy** |
| **Edge Functions** | `git checkout 4a1667a -- supabase/functions/` and re-deploy (`sync-worker` can simply be unscheduled/deleted) |
| **Apps Script** | Manage deployments → Edit → select previous Version → **Deploy** |
| **Migration `030` / `031` / `032`** | Non-destructive & backwards-compatible with `4a1667a`. If needed, disable background triggers only: `drop trigger if exists trg_enqueue_registration_sync on public.teams; drop trigger if exists trg_enqueue_attendance_backup on public.teams;` Migration `032` strictly tightens `search_path`, `auth.uid()`, `upper(btrim(p_team_id))`, and `FOR UPDATE` locking — roll back only by re-applying `016` function definitions if a regression is ever observed. |
