# SYNORA-26 — Event-Day Monitoring & Recovery Guide

Keep this guide open alongside the **Supabase Dashboard** and **Organizer Desk** during peak traffic (registration rush, morning QR check-in, PS lock window, judging, and certificate release).

> **Privacy Rule:** Never paste participant emails, phone numbers, auth tokens, passwords, or receipt URLs into public chat, screenshots, or unencrypted logs.

---

## 1. Key Dashboards to Watch

| Area | Where to Check | Healthy Range | Action Threshold |
|---|---|---|---|
| **API Latency & 5xx Errors** | Supabase → Logs → API / Edge Functions | P95 < 2s, 5xx < 0.1% | > 1% 5xx or sustained P95 > 2s |
| **DB CPU, Memory, Connections** | Supabase → Reports → Database | CPU < 70%, connections < 80% of pool | CPU > 85% or `remaining connection slots` errors |
| **Realtime Connections** | Supabase → Reports → Realtime | ≤ 60 WS (staff tabs only) | > 150 WS on Free tier (limit 200) |
| **Storage & Egress** | Supabase → Reports → Usage | < 80% of 1 GB storage / 5 GB egress | > 85% → pause non-essential uploads / upgrade |
| **Background Sync Queue** | Organizer Desk amber `Retry Sync (N)` button OR SQL below | `pending < 20`, `dead_letter = 0` | `dead_letter > 0` or oldest pending > 10 min |
| **Email Quota Left** | Organizer Desk → Certificates Hub (live counter) | > 100 emails left | `0` left → pause batch & switch to backup key |
| **Apps Script Executions** | Apps Script → Executions | Green completions < 15s | Repeated `"Exceeded maximum execution time"` / lock busy |
| **Auth `/auth/v1/token` 429s** | Supabase → Logs → Auth | `0`–`5` transient 429s/min | Sustained 429 spikes → instruct leaders to switch to mobile data or stagger 5–10 min |
| **PS Counter Sanity (`034`)** | SQL below (`locked_count` vs `teams`) | `0` drift on all rows | Any mismatch → backfill immediately before opening PS window |

> **Pre-event 500-team check-in tip (₹0/mo Supabase Free):** Have Team Leaders sign into `#team` over a **10–15 minute arrival window** (or on mobile data instead of 1 shared campus Wi-Fi IP). Because Team Portal idle timeout is **60 minutes** (warning at **55 minutes**), leaders stay logged in cleanly until Problem Statement locking opens — avoiding synchronized login bursts!

---

## 2. Live Diagnostic SQL Queries (Run Read-Only in Supabase SQL Editor)

### A. Connection Pool & Active Queries
```sql
select
  count(*) as total_conns,
  count(*) filter (where state = 'active') as active,
  count(*) filter (where state = 'idle in transaction') as idle_in_tx,
  current_setting('max_connections') as max_conns
from pg_stat_activity
where datname = current_database();

select pid, now() - query_start as age, state, wait_event_type, left(query, 120) as query_preview
from pg_stat_activity
where datname = current_database()
  and state <> 'idle'
order by age desc
limit 15;
```

### B. Registration Sync Queue Health & Recent Failures
```sql
select status, count(*) as jobs,
  max(extract(epoch from (now() - created_at)))::int as oldest_age_sec
from public.registration_sync_queue
group by status
order by status;

select team_id, status, attempts, max_attempts, last_error_class, last_error, next_retry_at
from public.registration_sync_queue
where status in ('failed_retryable', 'dead_letter')
order by updated_at desc
limit 20;
```

### C. O(1) Counter Sanity Check vs Authoritative Table
```sql
select
  rc.total_teams as counter_teams,
  (select count(*) from public.teams) as actual_teams,
  rc.total_delegates as counter_delegates,
  (select coalesce(sum(1 + greatest(
     case when jsonb_typeof(members)='array' then jsonb_array_length(members) else 0 end,
     case when jsonb_typeof(member_details)='array' then jsonb_array_length(member_details) else 0 end
   )), 0) from public.teams) as actual_delegates
from public.registration_counters rc
where rc.id = 'default';
```

### C2. Migration `034` O(1) Problem Statement Counter Sanity Check
```sql
select
  ps.code,
  ps.max_teams,
  ps.locked_count,
  (select count(*)::int from public.teams t
   where t.problem_statement_locked = true
     and upper(btrim(coalesce(t.problem_statement_code, ''))) = upper(btrim(ps.code))) as actual_locked
from public.problem_statements ps
order by ps.code;
```
If any row drifts, backfill immediately:
```sql
update public.problem_statements ps
set locked_count = (
  select count(*)::int from public.teams t
  where t.problem_statement_locked = true
    and upper(btrim(coalesce(t.problem_statement_code, ''))) = upper(btrim(ps.code))
);
```

### C3. Auth HTTP 429 & Rollback Triggers
- **Watch:** Supabase → Logs → Auth for `over_request_rate_limit` (`429`). On Supabase Free Tier default (`150/5m`, burst `30` per IP), one campus Wi-Fi IP allows ~`44` logins in `30s` and ~`180` logins in `5m`.
- **Event-day action:** Keep leaders signed in early (`60-min` Team Portal idle timeout, warning at `55 min`). If shared Wi-Fi triggers `429`, tell waiting leaders to keep the page open (bounded `4s→8s→16s→30s` backoff banner) or switch to mobile data.
- **Immediate rollback triggers:** Any `5xx` spike > `1%`, any `IDENTITY_MISMATCH` report, or `get_team_portal_bootstrap()` errors after deploy → execute `supabase/rollbacks/034_rollback.sql` followed immediately by `supabase/migrations/033_team_portal_bootstrap_and_burst_hardening.sql` (or `033_rollback.sql` to return to `032`).

### D. Duplicate Registration / UTR / Email Integrity Check
```sql
select lower(btrim(leader_email)) as norm_email, count(*) as cnt
from public.teams
where leader_email is not null and btrim(leader_email) <> ''
group by 1
having count(*) > 1;

select public.normalize_utr(txn_id) as norm_utr, count(*) as cnt
from public.teams
where coalesce(college_type, 'external') <> 'internal'
  and coalesce(payment_status, 'pending') <> 'rejected'
  and txn_id is not null and length(public.normalize_utr(txn_id)) >= 6
group by 1
having count(*) > 1;
```

### E. Email Dispatch Failure Summary (Last 24h)
```sql
select provider, status, count(*) as total
from public.email_dispatch_log
where created_at >= now() - interval '24 hours'
group by provider, status
order by provider, status;
```

### F. Storage Footprint & Table Sizes
```sql
select
  pg_size_pretty(pg_total_relation_size('public.teams')) as teams_total,
  pg_size_pretty(pg_total_relation_size('public.audit_logs')) as audit_total,
  pg_size_pretty(pg_total_relation_size('public.registration_sync_queue')) as queue_total,
  pg_size_pretty(pg_database_size(current_database())) as db_total;
```

### G. Key Query Plan Check (Confirm Index Scans, No Seq Scan on Hot Tables)
```sql
explain analyze select team_id, team_name, checked_in from public.teams where team_id = 'SYN26-TEST-0001';
explain analyze select 1 from public.teams where problem_statement_locked = true and problem_statement_code = 'PS-01';
```

---

## 3. Incident Playbooks

### Scenario 1: Google Apps Script Outage / Slowdown / Quota Hit
- **Impact:** Primary registrations **continue succeeding** in Supabase! Only Google Sheets backup rows & confirmation emails queue up.
- **Action:**
  1. Do **NOT** close registrations unless Supabase itself is degraded.
  2. Let `registration_sync_queue` hold pending jobs safely (exponential backoff retries automatically).
  3. Once Apps Script recovers, click **Retry Sync (N)** in the Organizer Desk header (or run `select public.requeue_failed_sync_jobs();` as Admin) and trigger `sync-worker`.

### Scenario 2: Stuck `registration_counters` Drift
If counter sanity query (Section 2C) ever shows a mismatch:
```sql
insert into public.registration_counters (id, total_teams, total_delegates, updated_at)
select
  'default',
  count(*)::int,
  coalesce(sum(1 + greatest(
    case when jsonb_typeof(members)='array' then jsonb_array_length(members) else 0 end,
    case when jsonb_typeof(member_details)='array' then jsonb_array_length(member_details) else 0 end
  )), 0)::int,
  now()
from public.teams
on conflict (id) do update set
  total_teams = excluded.total_teams,
  total_delegates = excluded.total_delegates,
  updated_at = excluded.updated_at;
```

### Scenario 3: Supabase Realtime WS Limit Hit (200 on Free Tier)
- Ask judges/organizers to close duplicate browser tabs (each authenticated staff tab uses 1–3 WS).
- `JudgingLeaderboard` automatically switches to a 30s fallback poll when WS disconnects — judging continues without losing scores.
- Public/team/stage views use **0 WS** and are unaffected.

### Scenario 4: Certificate Bulk Email Quota Exhausted or Interrupted
- `CollegeMailer.gs` stops cleanly at `remainingQuota = 0` and `send-certificate-email` reverts the 2-minute atomic claim via `finally`.
- Remaining teams stay unsent and safe to retry once daily Workspace quota resets — or configure `RESEND_API_KEY` / `BREVO_API_KEY` in Edge Function Secrets for automatic fallback.

### Scenario 5: Emergency Registration Freeze
- Organizer Desk → **Event Setup → Registration Lock Mode → Emergency Lock** (or direct SQL):
  ```sql
  update public.event_config set registration_open = false, registration_lock_mode = 'emergency_lock' where id = 'default';
  ```
- Takes effect immediately on Postgres `enforce_registration_open()` even for cached browser tabs or direct API calls.

### Scenario 6: Stale `"Sending"` Rows in Google Sheet Email Queue
- `Code.gs` automatically recovers `"Sending"` rows older than 10 minutes on the next 1-minute trigger run.
- To inspect manually, filter Sheet1 `ConfirmationEmailStatus` for `Failed` (dead-lettered after 5 attempts) and fix invalid email addresses before resetting to `Pending`.

---

## 4. Live System Health Panel & `background_jobs` SQL (Migration `031`)
Chief Admin can open **Organizer Desk → Live Users** to inspect the embedded **Live System Health & Traffic Control** panel ([`SystemHealthPanel.tsx`](./src/components/organizer/SystemHealthPanel.tsx)), which strictly separates:
- **Client-Measured** (rolling 60s API latency P50/P95, success %, 429 count, traffic mode, polling multiplier, P0–P3 queue depth, circuit breakers, this-tab WS status)
- **Server-Measured** (`get_system_health_snapshot()`: `registration_counters`, `registration_sync_queue`, `background_jobs`, 24h `email_dispatch_log`, DB/Storage usage)
- **Unavailable in Browser** (Postgres CPU/RAM, Supavisor active pool connections, global Realtime WS count, CDN egress — check **Supabase Dashboard → Reports** and **Netlify → Usage**).

```sql
-- Check generalized priority background_jobs queue
select job_type, priority, status, count(*) as jobs,
  max(extract(epoch from (now() - created_at)))::int as oldest_age_sec
from public.background_jobs
group by job_type, priority, status
order by priority asc, job_type, status;

-- Inspect recent dead-letter / retryable jobs
select id, job_type, priority, team_id, attempts, max_attempts, last_error_class, last_error, next_retry_at
from public.background_jobs
where status in ('failed_retryable', 'dead_letter')
order by updated_at desc
limit 20;
```
