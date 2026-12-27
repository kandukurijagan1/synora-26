# SYNORA-26 — Intelligent Load Balancing & Traffic Management Architecture

**Design Goal:** Absorb **500 concurrent active users** (`750` safety margin, `1,000` stress test) at **₹0/month additional infrastructure cost** by optimizing the entire request lifecycle across Netlify CDN, the browser client, Supabase Postgres/Edge Functions, and isolated Google Apps Script workers — **without introducing an unnecessary dedicated load-balancer server, Redis instance, or Kubernetes cluster.**

---

## 1. Architecture Diagram

```mermaid
flowchart TD
    U["500-1000 Concurrent Active Users"] --> CDN["Netlify Edge CDN (Static SPA, Immutable /assets/*, Cached /*.png/*.jpg/*.ico)"]
    CDN --> B["Browser Client + TrafficController (src/utils/trafficController.ts)"]
    B -->|"P0 Critical: Auth, Reg, Check-In, PS Lock"| SB["Supabase PostgREST + Supavisor Pooler (Authoritative Postgres 17)"]
    B -->|"P1 Important: Team Portal, Submissions, Scores, Pass"| SB
    B -->|"P2 Normal: SWR Cache + Adaptive Poll (0 WS)"| SB
    B -->|"P3 Background (Circuit-Broken)"| GAS_CB["apps_script Circuit Breaker"]
    STAFF["Organizers / Judges (<= 20 Staff Tabs)"] -->|"Auth-Gated Filtered Realtime WS"| RT["Supabase Realtime (Free Cap: 200 WS)"]
    SB -->|"AFTER INSERT Trigger (Metadata Only)"| Q1["public.registration_sync_queue (Migration 030)"]
    SB -->|"AFTER UPDATE OF checked_in Trigger"| Q2["public.background_jobs Priority 0-3 (Migration 031)"]
    Q1 --> W["supabase/functions/sync-worker (Scheduled 1m, SKIP LOCKED)"]
    Q2 --> W
    W -->|"Sequential / Batched (batchcheckin)"| GAS["Google Apps Script Code.gs (Sheet1 + Attendance + Confirm Email)"]
    STAFF -->|"Cert ZIP Dispatch (2 Safe Workers + Idempotency)"| CERT["send-certificate-email Edge Function"]
    CERT --> CM["CollegeMailer.gs (Workspace 1,500/day)"]
```

## 2. Why No Dedicated Load Balancer / Redis Server?
1. **Netlify Edge CDN** already provides global Anycast load balancing, TLS termination, HTTP/2 multiplexing, and edge caching for all static bundles and images at **₹0/mo**.
2. **Supabase PostgREST + Supavisor** already provides connection pooling in front of PostgreSQL 17 so 500 concurrent active users share a small pool of reusable Postgres connections rather than opening 500 direct DB sockets.
3. Adding an extra free-tier reverse proxy or Redis would introduce a cold-start hop, new failure mode, extra secret management, and maintenance overhead **without increasing Postgres compute, Realtime WS, or Apps Script execution limits**.

## 3. Priority-Based Request Scheduling (`P0` → `P3`)
Implemented in [`src/utils/trafficController.ts`](./src/utils/trafficController.ts) and [`supabase/migrations/031_priority_background_queue_and_health.sql`](./supabase/migrations/031_priority_background_queue_and_health.sql):

| Priority | Operations | Queue Cap (Client) | Concurrency Cap (Normal → Overloaded) | Guarantee |
|---|---|---:|---|---|
| **P0 Critical** | Registration submit, payment check, auth, QR check-in, attendance, PS lock | 60 | `10` → `10` | Never paused, transactional DB integrity, zero stale cache auth |
| **P1 Important** | Team portal ops, submissions, judge scores, mentor requests, pass gen | 50 | `6` → `3` | High throughput, recovers cleanly on retry |
| **P2 Normal** | Leaderboard, announcements, event info, dashboard stats | 40 | `5` → `2` | SWR cache + adaptive jittered polling |
| **P3 Background** | Sheets mirror, confirmation email, receipts, attendance backup, certs | 40 | `2` → `0` (paused client-side; durable DB queue retains jobs) | **Aging promotion** after `15s` (client) / `10m` (Postgres) prevents starvation |

## 4. Adaptive Traffic State Machine
Derived strictly from measured rolling 60-second client telemetry (latency P95, error rate, HTTP 429 rate) — **zero extra DB queries**:

| Mode | Trigger Condition (Rolling 60s, ≥5 samples) | Polling Multiplier | Background Policy |
|---|---|---:|---|
| `normal` | Err `< 3%` and P95 `< 1,200 ms` | `1.0x` | Full P3 operation |
| `elevated` | Err `≥ 3%` or P95 `≥ 1,200 ms` | `1.5x` | Deduplicate + SWR favored |
| `heavy` | Err `≥ 10%` or 429 `≥ 5%` or P95 `≥ 2,500 ms` | `2.5x` | Pause nonessential client P3 |
| `overloaded` | Err `≥ 25%` or 429 `≥ 15%` or P95 `≥ 4,500 ms` | `3.5x` | Shed client P3; preserve P0/P1; rely on durable DB queue |

*(Note: Real production thresholds should be calibrated after running the staging `k6` sweep.)*

## 5. Circuit Breakers & Failure Isolation
| Dependency | Failure Threshold | Cooldown | Recovery | Failure Impact |
|---|---:|---:|---|---|
| `apps_script` | 3 consecutive failures | `60s` | Single `half_open` probe → `closed` on 2xx | **Zero loss:** Supabase commit succeeds; `registration_sync_queue` / `background_jobs` drain later |
| `realtime` | 3 disconnect/error events | `30s` | Exponential backoff reconnect (`1.5s..30s`) | Staff dashboards fall back to `30s` poll; public/team/stage unaffected (`0` WS) |
| `supabase_read` | 5 consecutive failures | `15s` | Single `half_open` probe | Never bypasses auth or fakes registration success; shows retry guidance |

## 6. Multi-Layer Caching Strategy (Strict Privacy & Auth Separation)

| Layer | Cached Data | TTL / Policy | Security Rule |
|---|---|---|---|
| **CDN (`/assets/*`)** | Hashed JS/CSS bundles | `public, max-age=31536000, immutable` | Safe (no PII) |
| **CDN (`/*.png`, `/*.jpg`, `/*.ico`)** | `certificate-template.png` (`613 KB`), QRs, logo | `max-age=86400, stale-while-revalidate=604800` | Cuts repeat egress drastically |
| **CDN (HTML/SW/manifest)** | `index.html`, `sw.js`, `pass.html`, `manifest.webmanifest` | `no-cache, no-store, must-revalidate` | Instant hotfixes |
| **App SWR Cache** | `eventConfig` (`120s/120s`), `problemStatements` (`60s/180s`), `psUsage` (`15s/30s`), `leaderboard` (`15s/45s`), `rubrics` (`60s/180s`) | In-memory TTL + SWR + in-flight coalescing | Public non-authoritative read-only ONLY |
| **App Strict Cache (NO SWR)** | `registrationGateCache` (`30s`, `swrMs=0`), `systemHealthCache` (`20s`, `swrMs=0`) | Never serves stale after TTL | Authoritative gate re-checked on submit AND enforced atomically in Postgres |
| **Never Shared-Cached** | Team rosters, passwords, receipts, ID cards, judge scores, auth JWTs | Direct authenticated queries only | Strict RLS + private Storage signed URLs |
