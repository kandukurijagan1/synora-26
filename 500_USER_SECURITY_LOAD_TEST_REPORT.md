# SYNORA-26 — 500-User Security & Load Test Report

**Date:** 2027-01-02  
**Target Capacity:** `500` concurrent users (including `500`-login burst)  
**Overall Live Execution Status:** **`BLOCKED`** (no staging credentials, synthetic user JWT pool, or staging target configured in this runtime — **no destructive or burst traffic was sent to production**).

---

## Existing Harnesses Ready for Staging Execution

| Harness | Purpose | Production Safety Guard | Classification |
|---|---|---|---|
| [`scripts/load-test-500.mjs`](file:///c:/Users/ADMIN/Downloads/hackathon%20website/scripts/load-test-500.mjs) | Controlled ramp-up waves (`100`, `250`, `500` concurrent users), bounded concurrency, cooldowns, JSON validation | Refuses production `VITE_SUPABASE_URL` unless `ALLOW_PROD_READONLY_PROBE=true` | `VERIFIED — STATIC` |
| [`load-tests/run-staging-mixed.mjs`](file:///c:/Users/ADMIN/Downloads/hackathon%20website/load-tests/run-staging-mixed.mjs) | 8-phase mixed workload (`baseline`, `light`, `normal`, `medium`, `target`, `safety`, `stress`, `recovery`) up to `1,000` VUs | Refuses `kkxhnsqtigeqgcbljniu` | `VERIFIED — STATIC` |
| `load-tests/k6/synora-mixed-load.js` | k6 script (`54m` at `500` target VUs, ramp to `1,000`) | Refuses `kkxhnsqtigeqgcbljniu` | `VERIFIED — STATIC` |

## Security-Scalability Controls Audited (Static)
- **Campus Wi-Fi NAT safety:** `upload-registration-doc/index.ts` allows `120` uploads/min per IP while enforcing strict `10`/min per `teamId` plus ownership check (`VERIFIED — STATIC`).
- **Rate limits & anti-spam:** Persistent DB `consume_rate_limit` on uploads; Apps Script OTP `2/60s`, `>5/15m -> otp_locked 900s`, global `60/15m`; registration `80/min` global + `3/5m` per email; `send-certificate-email` `40/60s` per actor (`VERIFIED — STATIC`).
- **Bounded retries, timeouts & dedup:** `trafficController` P0–P3 queue + `apps_script` circuit breaker; in-flight ticket lookup dedup; `AbortController` timeouts (`4.5s`–`12s`); chunked `<=50` row atomic attendance batches matching Migration `044` guard (`VERIFIED — STATIC`).
- **Database hot paths & indexes:** Migration `034`/`037`/`042`/`045` O(1) `locked_count`, `registration_counters`, `idx_teams_active_not_deleted`, RLS InitPlan caching, and `record_attendance_atomic` row lock scoped strictly to single `team_id` PK (`VERIFIED — STATIC`).
- **Supabase Free Tier Reality Check:** Free-tier limits (connection pool size, Edge Function invocations, Realtime connections, egress, Auth rate limits, and `MailApp` daily quota) **cannot be confirmed adequate for a `500`-login burst without running the live staging benchmark below**.

## Commands to Run on Staging (`kiossshtvsrdmlbtqtez`)
```powershell
$env:STAGING_SUPABASE_URL = "https://kiossshtvsrdmlbtqtez.supabase.co"
$env:STAGING_SUPABASE_KEY = "<staging publishable key>"
$env:LOAD_TIERS = "100,250,500"
node scripts/load-test-500.mjs
```

## Measured Results Table (To Be Populated on Staging)

| Tier | Req/s | p50 | p95 | p99 | Error % | 429 % | DB Connections | Status |
|---|---|---|---|---|---|---|---|---|
| 100 VUs | — | — | — | — | — | — | — | `BLOCKED` |
| 250 VUs | — | — | — | — | — | — | — | `BLOCKED` |
| 500 VUs | — | — | — | — | — | — | — | `BLOCKED` |
| 500-Login Burst | — | — | — | — | — | — | — | `BLOCKED` |
