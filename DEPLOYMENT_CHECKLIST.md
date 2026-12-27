# SYNORA-26 — Deployment & Rollback Checklist

> **DO NOT deploy automatically or run destructive SQL on production.** Follow each step in order, verify before proceeding, and keep rollback commands ready.

---

## 1. Pre-Deployment Verification
- [ ] Confirm `npm run typecheck`, `npm test`, `npm run build`, and `npm audit --omit=dev` all exit `0`.
- [ ] Review diff and confirm NO secrets, service keys, tokens, or test data exist in tracked files.
- [ ] Export a fresh backup of Supabase `public.teams`, `public.event_config`, `public.multi_judge_scores`, and `public.event_feedback` (Supabase Dashboard → Database → Backups or `pg_dump`).
- [ ] Confirm Google Sheets test data backup is accessible before cleanup.

## 2. Apply Database Migrations `030`, `031` & `032`
Files (apply in exact order):
- [030_scalability_queue_indexes_and_locks.sql](./supabase/migrations/030_scalability_queue_indexes_and_locks.sql)
- [031_priority_background_queue_and_health.sql](./supabase/migrations/031_priority_background_queue_and_health.sql)
- [032_team_portal_isolation_hardening.sql](./supabase/migrations/032_team_portal_isolation_hardening.sql)

- [ ] Open Supabase Dashboard → **SQL Editor** (run on **staging first** if available, then production during low traffic).
- [ ] Execute `030`, `031`, and `032` in full (additive, idempotent, zero table drops).
- [ ] Verify tables, counters, and hardened Team Portal RPCs:
  ```sql
  select * from public.registration_counters;
  select count(*) as queued from public.registration_sync_queue;
  select count(*) as bg_queued from public.background_jobs;
  select public.get_registration_gate_status();
  select proname, proconfig from pg_proc
  where pronamespace = 'public'::regnamespace
    and proname in ('get_my_leader_team', 'get_my_registered_team', 'get_my_leader_team_status', 'create_mentor_request_google');
  ```
- [ ] Verify dropped redundant indexes & new indexes:
  ```sql
  select indexname from pg_indexes
  where schemaname = 'public'
    and indexname in (
      'idx_teams_idempotency_key_unique',
      'idx_reg_sync_queue_claim',
      'idx_email_log_status_created',
      'idx_audit_logs_action_created'
    );
  ```

### Optional Post-Test-Cleanup Step (Run ONLY After Deleting Duplicate Test Rows!)
Do **NOT** run while legacy test teams share `leader_email`:
```sql
create unique index concurrently if not exists idx_teams_leader_email_unique
  on public.teams (pg_catalog.lower(pg_catalog.btrim(coalesce(leader_email, ''))))
  where leader_email is not null and pg_catalog.btrim(leader_email) <> '';
```

## 3. Deploy & Configure Edge Functions
Ensure the following Edge Function Secrets are set (Dashboard → Edge Functions → Secrets):
- `APPS_SCRIPT_URL` — Main `Code.gs` Web App `/exec` URL
- `APPS_SCRIPT_ADMIN_KEY` — Matches `ADMIN_PASSCODE` in `Code.gs` Script Properties
- `SYNC_WORKER_SECRET` — New random 32+ char secret (for scheduled `sync-worker` invocations)
- `COLLEGE_MAILER_URL` & `COLLEGE_MAILER_SECRET` — Already configured for certificate ZIPs
- `ALLOWED_ORIGIN` — Set to `https://synorahackathon.netlify.app,https://kandukurijagan1.github.io` (required for Netlify origin on `admin-comms`, `send-certificate-email`, and `upload-registration-doc`)
- *(Optional backup)* `RESEND_API_KEY` or `BREVO_API_KEY` + `FROM_EMAIL`

Deploy updated + new Edge Functions (`--no-verify-jwt` because each enforces internal JWT/secret RBAC):
```bash
supabase functions deploy sync-worker --no-verify-jwt
supabase functions deploy send-certificate-email --no-verify-jwt
supabase functions deploy admin-comms --no-verify-jwt
supabase functions deploy upload-registration-doc --no-verify-jwt
```

Schedule `sync-worker` every 1 minute (choose ONE):
- **Option A (Recommended — Supabase `pg_cron` + `pg_net`):** call `POST https://<project-ref>.supabase.co/functions/v1/sync-worker` with header `x-sync-worker-secret: <SYNC_WORKER_SECRET>` and JSON body `{"limit": 10}`.
- **Option B (External cron / GitHub Actions):** run every 1–2 minutes hitting the same endpoint with `x-sync-worker-secret`.

Smoke-check (read-only / auth rejection):
- Unauthenticated `POST /functions/v1/sync-worker` → must return `401`.
- Unauthenticated `POST /functions/v1/send-certificate-email` → must return `401`.
- Unauthenticated `POST /functions/v1/admin-comms` (`reply_ticket` / `notify_admin_event` / `resend_registration_email`) → must return `401` (`submit_ticket` is intentionally public + rate-limited).
- Invalid/unauthenticated `POST /functions/v1/upload-registration-doc` → must return `401`/`403`.

## 4. Redeploy Google Apps Script Web Apps
1. **Main Registration Script (`google-apps-script/Code.gs`)**
   - Paste updated `google-apps-script/Code.gs` into the Apps Script project (`Copy of Untitled project`).
   - **Manage deployments → Edit → Version: New version → Deploy** (keeps same `/exec` URL!).
   - Verify `GET /exec` returns `200` and unauthenticated `POST action=getallteams` is rejected.
   - Verify the 1-minute time-based trigger for `processPendingRegistrationEmails` is active.
2. **Certificate Mailer Script (`google-apps-script/CollegeMailer.gs`)**
   - Paste updated `google-apps-script/CollegeMailer.gs` into the College Workspace project.
   - **Manage deployments → Edit → Version: New version → Deploy** (keeps same `/exec` URL!).
   - Verify `GET /exec` returns `200` `college-certificate-mailer` ready.

## 5. Deploy Frontend (Only After User Approval)
- Push to `main` (only after explicit `"push"` instruction) so Netlify rebuilds with `netlify.toml` cache headers (`immutable` `/assets/*`, `no-store` HTML/SW).
- Note: `.github/workflows/static.yml` deploys to GitHub Pages which ignores `netlify.toml`; use Netlify (`synorahackathon.netlify.app`) as the primary production origin for full CSP & cache headers.
- Clear Service Worker / hard-refresh one browser tab and verify:
  - `#` landing loads cleanly (no 401 console errors).
  - `#register` shows gate status cleanly and prevents double-click submit.
  - `#pass` loads only `qr-gen` (NOT `qr-scan`).
  - `#organizer` opens `0` Realtime WebSockets until signed in, and all 10 tabs lazy-load smoothly.

## 6. Recommended Pre-Event Staging Load Test
Before opening registrations to 300+ participants, provision an isolated staging Supabase project with `001`–`032` applied and run:
```bash
k6 run -e TEST_PROFILE=required \
  -e SUPABASE_URL=https://<staging-ref>.supabase.co \
  -e SUPABASE_ANON_KEY=<staging-anon-key> \
  load-tests/k6/synora-mixed-load.js
```
Confirm P95 < 2s, P99 < 5s, unexpected failure rate < 0.1%. Consider **Supabase Pro (\$25/mo)** before event day if approaching connection, storage, egress, or Realtime caps.

## 7. Rollback Plan
- **Frontend:** Netlify → Deploys → click the previous known-good deploy (`4a1667a`) → **Publish deploy**.
- **Edge Functions:** Re-deploy previous git commit (`git checkout 4a1667a -- supabase/functions/... && supabase functions deploy ...`).
- **Google Apps Script:** Manage deployments → Edit → select the previous Version number → **Deploy**.
- **Database Migrations `030`, `031` & `032`:** Non-destructive and backwards-compatible with `4a1667a` (old frontend/edge code continues working with `idempotency_key` nullable and `registration_counters` maintained automatically; `032` strictly hardens RPC `search_path`, `auth.uid()`, `upper(btrim(p_team_id))`, and `FOR UPDATE` mentor locking). If you ever need to disable only the background triggers:
  ```sql
  drop trigger if exists trg_enqueue_registration_sync on public.teams;
  drop trigger if exists trg_enqueue_attendance_backup on public.teams;
  ```
