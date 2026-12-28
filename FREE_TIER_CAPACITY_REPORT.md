# SYNORA-26 — Free-Tier Capacity Report (₹0 / Month Budget)

> **Honesty Commitment:** Software optimization eliminates waste, blocking waits, and duplicate traffic — it **cannot** bypass hard provider-enforced quotas. Updated **`2026-12-28`** with **live measured production snapshots (`kkxhnsqtigeqgcbljniu`)** and **real staging 500-team / 2,000-visitor benchmarks (`kiossshtvsrdmlbtqtez`)**.

---

## 1. Live Production Footprint & Free-Tier Headroom (`kkxhnsqtigeqgcbljniu`, Read-Only)

| Resource | Free-Tier Allowance | Live Production Usage | Staging Usage After 500-Team Peak | Status |
|---|---|---|---|---|
| **Supabase DB Size** | `500 MB` | **`16 MB`** (`3.2%`) | **`15 MB`** (`3.0%`, `501` teams + `1,257` sessions + `1,373` audit rows) | **Massive headroom** |
| **Supabase Storage** | `1 GB` | **`895 KB`** (`0.09%`; `4` receipts avg `25.4 KB`, `2` submissions avg `397 KB`) | — | **Watch deck PDF sizes at 500 teams!** |
| **Supabase Pooled Connections** | `~60` direct / Supavisor pool | Low idle | **`17` pooled (`1` active)** post-500-burst | **Zero exhaustion** |
| **Supabase Auth MAU** | `50,000` MAU/mo | Low | `503` synthetic users | **Massive headroom** |
| **Supabase Auth `/auth/v1/token` Rate** | **`150 req / 5m` (`0.50/s`), burst `30` per IP** | Default (`150/5m`) | Measured exact **`burst = 30, 0.50/s`** (`no Retry-After`) | **HARD SHARED-IP BOTTLENECK** |
| **Supabase Realtime WS** | `200` concurrent WS | `0` WS attendees / `1–3` WS staff | `0` WS Team Portal | **Safe** (staff only: `≤ 60` WS) |
| **Supabase Egress** | `5 GB` / mo | Low | Slim `034` bootstrap: **`1,389 B` locked / `2,877 B` unlocked** | **Safe for API; watch receipt downloads!** |
| **Netlify Starter CDN** | `100 GB` / mo bandwidth | Low | Landing `~265 KB` gzipped | **1,000 visits ≈ `0.35 GB` (`0.35%`)** |
| **Google Workspace Mailer** | `~1,500` emails / day | Monitored in Cert Hub | — | `500` teams = `33%` of 1 daily quota |
| **Google Apps Script (`Code.gs`)** | `~30` concurrent, `6 min`/run | Off critical path (`registration_sync_queue`) | — | Isolated from registrations & Team Portal |

---

## 2. Live Measured Capacity vs Targets (₹0 / Month)

| Target Workload | Measured Staging Evidence (`kiossshtvsrdmlbtqtez`) | Honest ₹0/mo Verdict | Exact Bottleneck / Action |
|---|---|---|---|
| **80–100 teams (`~500` participants)** | `100/100` logins in `5m` (`0` `429`s, P95 `286 ms`); `100` sim bootstrap P95 `754 ms` (`1,845 ms` w/ Org read); `100` sim PS lock P95 `555 ms`; `100` sim submission P95 `524 ms` | **PASS** | Easily fits ₹0/mo even on **1 shared IP** over 5 min! |
| **500 independent teams — Post-Login App** | `034`: `500/500` locked bootstrap **`1.37s`, P95 `1,326 ms`, `1,389 B`** · `500/500` unlocked **`3.86s`, P95 `3,500 ms`** · `500/500` PS lock **`2.19s`, P95 `2,105 ms`** · `500/500` PS usage **`0.92s`, P95 `800 ms`** · recovery **`25/25`, P95 `237 ms`** | **PASS (`100%` reliability; micro CPU adds `105–500 ms` on artificial 0ms spikes)** | Zero errors, zero drift, instant recovery! |
| **2,000 simultaneous public visitor API reads** | `event_config` + `problem_statements`: **`2,000 / 2,000` (`100%`), `5.22s`, P95 `4,666 ms`** | **PASS (`100%`, zero crashes)** | Static assets served separately by Netlify CDN |
| **500 fresh logins in `30s` or `5m` (1 shared IP)** | **`44 / 500` (`8.79%`) in `29.3s`**; `180 / 500` max theoretical in `5m` (`~15.7 min` drain) | **FAIL (Default Supabase Free Auth)** | Use mobile data / 10–15 min arrival window (`60m` idle timeout), OR switch Auth only to **Amazon Cognito Essentials** (`₹0/mo`, `10,000` MAU, `120` RPS) |
| **750 teams (safety) / 1,000 teams (stress) / 60-min sustained** | Not executed on staging | **UNVERIFIED** | Do not claim readiness until separately tested |

---

## 3. Storage & Egress Math for 500 Independent Teams
- **DB:** `500` teams + `1,500` judge scores + `500` feedback + queues + audits ≈ **`15–25 MB`** (`3%–5%` of `500 MB`).
- **Storage:** `500` receipts @ `~25–150 KB` = **`13–75 MB`**. **Risk:** If 500 teams upload `3–5 MB` project deck PDFs (`1.5–2.5 GB`), **Free Tier Storage (`1 GB`) overflows.** Keep deck uploads `≤ 1.5 MB` or collect Google Drive/GitHub links!
- **PS Capacity:** Ensure active `problem_statements.max_teams` sum on production `kkxhnsqtigeqgcbljniu` is `≥ 500` before opening a 500-team event *(currently `7` PSs = **`200` total slots** on prod!)*.
- **Egress:** `500` locked bootstraps × `1,389 B` = **`0.69 MB`** per full-wave reload (`0.01%` of `5 GB`). Watch organizer receipt downloads (cache thumbnails / avoid bulk re-downloads).

---

## 4. Zero-Cost vs Minimal Paid Upgrade Options
1. **₹0/mo — Recommended Today (Keep Supabase Free):** Deploy Commit A (`033` + `034`), raise prod `problem_statements.max_teams` if hosting > 200 teams, and instruct Team Leaders to log in over **10–15 minutes or via mobile data**. `60-min` idle timeout keeps everyone logged in until PS lock.
2. **₹0/mo — Only If 500-in-30s on 1 Shared IP Is Mandatory:** Add **Amazon Cognito Essentials** (`ap-south-1`, `10,000` MAU free incl. Google social login, **`120` RPS** default) via **Supabase Third-Party Auth** (`50,000` free 3rd-party MAU). *Requires AWS account card verification and RLS/claim migration review.* (Firebase Auth Spark has `3,000` DAU free, **but** enforces `100` new account creations/hr/IP.)
3. **$25/mo (~₹2,100, 1 event month only) — Only If Dedicated Compute / `> 1 GB` Storage / No Auto-Pause Needed:** **Supabase Pro** (`8 GB` DB, `100 GB` Storage, `250 GB` egress, `500` Realtime WS, daily backups, no auto-pause). No Redis, Kubernetes, or dedicated load balancer needed.
