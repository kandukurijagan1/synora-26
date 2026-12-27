# SYNORA-26 — Free-Tier Capacity Report (₹0 / Month Budget)

> **Honesty Commitment:** Software optimization eliminates waste, blocking waits, and duplicate traffic — it **cannot** bypass hard provider-enforced quotas. Below is the realistic mathematical capacity model on **₹0/month** infrastructure vs **500 / 750 / 1,000** concurrent active users.

---

## 1. Verified Free-Tier Provider Limits

| Layer | Free-Tier Allowance | Relevant Limit for Event Day | Source / Confidence |
|---|---|---|---|
| **Netlify Starter** | `100 GB`/mo bandwidth, `300` build min/mo | Global Edge CDN handles static JS/CSS/images easily | Published Netlify Free plan |
| **Supabase Free** | `500 MB` DB, `1 GB` Storage, `5 GB` cached/uncached egress/mo, `200` concurrent Realtime WS, `100` Realtime msg/s, `500K` Edge Fn invocations/mo, ~`60` direct PG conns (pooled via Supavisor), micro compute (shared vCPU / 1 GB RAM) | **Egress (`5 GB`/mo), Storage (`1 GB`), Realtime WS (`200`), Micro DB compute** | Published Supabase Free plan (live project telemetry NOT freshly queried post-restart) |
| **Google Apps Script (`Code.gs`)** | ~`30` simultaneous executions, `6 min` max run, `~100` emails/day (consumer Gmail) | Isolated off critical path via `registration_sync_queue` + `batchcheckin` | Published GAS quotas |
| **College Workspace (`CollegeMailer.gs`)** | ~`1,500` emails/day (Google Workspace MailApp) | 300 teams = 20% of daily quota; 500 teams = 33% of daily quota | Published Workspace quota |

---

## 2. Bandwidth, Storage & Request Budget Math

### A. Static Delivery (Netlify `100 GB`/mo)
- Landing initial JS/CSS (gzipped): `~265 KB` (`index` `97.6 KB` + `vendor` `45.4 KB` + `supabase` `59.1 KB` + `icons` `11.6 KB` + `css` `17.1 KB` + logo `24.1 KB`).
- `certificate-template.png` (`613 KB`): now cached at CDN & browser (`max-age=86400, stale-while-revalidate=604800`).
- **1,000 unique visitors loading landing + Digital Pass:** `~0.35 GB` (`0.35%` of Netlify Free `100 GB`/mo!).

### B. Supabase Database (`500 MB` Free)
- Slim team row (Base64 stripped to private Storage): `~2 KB` including indexes.
- `500` teams + `1,500` judge scores + `500` feedback + `500` sync queue + `1,000` background jobs + `2,000` audit logs: **`~15–25 MB`** total user data (`< 5%` of `500 MB` Free DB!).

### C. Supabase Storage (`1 GB` Free)
- Compressed receipt (`1024px @ 0.68` ≈ `90–160 KB`) + ID card (internal) + optional deck PDF (`~1–2 MB`).
- `500` external teams receipts only: `~50–80 MB` (`8%` of `1 GB`).
- **Risk:** If 400+ teams each upload `3–5 MB` project deck PDFs (`1.2–2.0 GB`), **Free Tier Storage (`1 GB`) overflows.** Enforce `≤ 2 MB` decks or external Google Drive links for large decks!

### D. Supabase Realtime WebSockets (`200` Free)
- Public / Registration / Digital Pass / Team Portal / Stage Leaderboard: **`0` WS** per user → **500 / 750 / 1,000 attendees consume `0` WS!**
- Authenticated Organizer / Judge tabs: `1–3` WS each → `20` staff/judges = **`20–60` WS** (`10%–30%` of `200` Free limit).

### E. Supabase Egress (`5 GB`/mo Free)
- Slim API JSON (`~0.3–1.5 KB` per RPC) with TTL/SWR caching + adaptive polling.
- 500 active users × 60 min × ~1 req/20s × ~1 KB = **`~90 MB`** per full-hour peak (`< 2%` of `5 GB`).
- **Risk:** Repeated un-cached organizer downloads of receipt images/PDF decks (`500` × `150 KB` × 20 staff reviews = `1.5 GB`).

### F. Database Connections & Compute (Primary Bottleneck Risk!)
- With Supavisor transaction pooling, 500 active browsing/polling users generate `~10–30 req/s` average (short `<10ms` queries using O(1) counters & indexes) — well inside pooled connections.
- **Unverified risk at 500–1,000 users:** Simultaneous heavy bursts (e.g., **300+ teams submitting registration or locking PS in the same 10-second window**) hit Postgres **micro compute CPU** and the short `event_config FOR NO KEY UPDATE` critical section. **Cannot be guaranteed without a real staging `k6` run.**

---

## 3. Verdict: Can ₹0 / Month Support 500 / 750 / 1,000 Concurrent Active Users?

| Target | Realistic ₹0/mo Verdict | Exact Bottleneck / Caveat |
|---|---|---|
| **500 concurrent active users** (mixed workload, `0` WS attendees) | **Likely feasible (architecture ready), UNVERIFIED until staging load test** | Primary risks: Postgres micro CPU on write bursts, `1 GB` Storage if big PDF decks uploaded, `5 GB` egress if receipts viewed repeatedly |
| **750 concurrent active users** (safety margin) | **Borderline / UNVERIFIED** | Likely sees elevated P95 latency during write bursts; client adaptive polling + SWR helps shed read load |
| **1,000 concurrent active users** (stress test) | **NOT guaranteed on Free tier** | Expected bottlenecks: Supabase micro compute CPU, Supavisor queueing, and `event_config` lock serialization during simultaneous registration bursts |

### Minimal Cost Upgrade Only If Staging Test Fails
- **Supabase Pro (`$25/mo`, ~₹2,100/mo — 1 event month only, cancel after):** `8 GB` DB, `100 GB` Storage, `250 GB` egress, `500` Realtime WS, `500` msg/s, dedicated compute headroom, daily backups, **no project auto-pause**. No other paid services (no Redis, no dedicated load balancer, no K8s) are needed!
