# FIREBASE 500 / 750 / 1,000 CONCURRENT LOGIN REPORT

**Date:** 2026-12-28  
**Environment:** Isolated staging (`synora-26-c826f` Spark Plan + Supabase `kiossshtvsrdmlbtqtez` Free Tier)  
**Auth Method Disclosure:**  
- Returning-user waves (`25`–`1,000`) used **1,000 distinct synthetic Firebase accounts** with real `createCustomToken(uid, { role: 'authenticated' })` → real Firebase REST `accounts:signInWithCustomToken` → real Supabase Staging `POST /rest/v1/rpc/get_team_portal_bootstrap`.
- Scenario A used **25 distinct brand-new no-claim Firebase accounts** → real `firebase-claim-role` Edge Function → real `securetoken.googleapis.com/v1/token` refresh → real `get_team_portal_bootstrap`.
- **500 simultaneous real interactive Google OAuth browser popups:** **UNVERIFIED** (cannot be automated without 500 real Google accounts).

## Measured Returning-User Waves (All Distinct Accounts, 0 Errors)

| Wave | Users | Window | Wall Time | OK | 429/401/403/5xx | Exact Identity Matches | Mismatches | Token P50 / P95 / Max | Bootstrap P50 / P95 / Max | E2E P50 / P95 / Max | Status |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `baseline_25_immediate` | 25 | 0 s | 1.30 s | 25/25 | 0 | 25/25 | 0 | 409 / 470 / 471 ms | 847 / 931 / 935 ms | 1,275 / 1,286 / 1,295 ms | **PASS** |
| `normal_100_30s` | 100 | 30 s | 30.15 s | 100/100 | 0 | 100/100 | 0 | 292 / 306 / 330 ms | 150 / 171 / 212 ms | 442 / 470 / 503 ms | **PASS** |
| `medium_250_30s` | 250 | 30 s | 30.37 s | 250/250 | 0 | 250/250 | 0 | 281 / 318 / 589 ms | 148 / 170 / 230 ms | 433 / 496 / 730 ms | **PASS** |
| **`target_500_30s`** | **500** | **30 s** | **30.41 s** | **500/500** | **0** | **500/500** | **0** | **281 / 353 / 1,008 ms** | **150 / 213 / 445 ms** | **433 / 521 / 1,187 ms** | **PASS** |
| `burst_500_instant_wave1` | 500 | 0 s | 3.71 s | 500/500 | 0 | 500/500 | 0 | 1,625 / 1,973 / 2,038 ms | 1,627 / 1,993 / 2,205 ms | 3,382 / 3,673 / 3,704 ms | **PASS** |
| `burst_500_instant_wave2` | 500 | 0 s | 1.86 s | 500/500 | 0 | 500/500 | 0 | 472 / 605 / 1,179 ms | 964 / 1,282 / 1,390 ms | 1,434 / 1,811 / 1,853 ms | **PASS** |
| `burst_500_instant_wave3` | 500 | 0 s | 1.58 s | 500/500 | 0 | 500/500 | 0 | 450 / 521 / 535 ms | 724 / 1,072 / 1,129 ms | 1,173 / 1,552 / 1,570 ms | **PASS** |
| **`safety_750_30s`** | **750** | **30 s** | **30.42 s** | **750/750** | **0** | **750/750** | **0** | **279 / 343 / 1,378 ms** | **149 / 192 / 265 ms** | **431 / 504 / 1,524 ms** | **PASS** |
| **`stress_1000_60s`** | **1,000** | **60 s** | **60.40 s** | **1,000/1,000** | **0** | **1,000/1,000** | **0** | **280 / 334 / 1,336 ms** | **152 / 2,943 / 6,516 ms** | **434 / 3,216 / 6,793 ms** | **PASS (graceful tail latency)** |
| `recovery_100_post_peak` | 100 | 0 s | 0.89 s | 100/100 | 0 | 100/100 | 0 | 478 / 602 / 610 ms | 231 / 300 / 315 ms | 776 / 878 / 884 ms | **PASS** |

## First-Time Onboarding Quota Discovery (CRITICAL)
- **25 concurrent first-time no-claim users:** `25/25` **PASS** in `4.81 s` (`firebase-claim-role` P95 `2,302 ms`, refresh P95 `429 ms`, bootstrap P95 `1,671 ms`, idempotent re-check P95 `86 ms`).
- **50 immediate parallel `accounts:update` (`setCustomUserClaims`) calls immediately after those 25:** **FAIL (`HTTP 400 QUOTA_EXCEEDED: Exceeded quota for updating account information.`)**.
- **Operational Requirement:** 500 **returning** users easily authenticate in 30 s (even in 3.71 s all at once!). 500 **brand-new** users must NOT all trigger `accounts:update` in the same 30 s burst — team leaders should sign in once during registration or before event day so their `role: 'authenticated'` claim is already assigned.

## Distributed-IP Note
- All load-generator requests originated from **one shared public IP** (strictly harder than distributed mobile IPs). Distributed multi-IP testing: **UNVERIFIED**.
- Cleanup: `1,027 / 1,027` synthetic Firebase users deleted (`0` errors).
