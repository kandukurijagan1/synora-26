# PERFORMANCE AND LATENCY REPORT

**Date:** 2026-12-28  
**Environment:** Isolated staging (`synora-26-c826f` + Supabase `kiossshtvsrdmlbtqtez`, Free Tier)

## Acceptance Criteria Comparison (Measured)

| Metric | Target | Measured Result | Status |
|---|---|---|---|
| 500 returning-user fresh logins (over 30 s) | `500/500` within `30 s` | `500/500` in `30.41 s` (`0.41 s` tail after 30 s pacing), `0` errors | **PASS** |
| Authentication backend P95 (returning users, 500/30s) | `< 2,000 ms` | **`353 ms`** (P50 `281 ms`, Max `1,008 ms`) | **PASS** |
| Team Portal bootstrap P95 (500/30s) | `< 2,000 ms` | **`213 ms`** (P50 `150 ms`, Max `445 ms`) | **PASS** |
| Team Portal bootstrap P95 (500 instant, Wave 1 / 2 / 3) | `< 2,000 ms` | **`1,993 / 1,282 / 1,072 ms`** | **PASS** |
| Team Portal bootstrap P95 (750/30s) | `< 2,000 ms` | **`192 ms`** (`750/750`, `0` errors) | **PASS** |
| Team Portal bootstrap P95 (1,000/60s) | Graceful degradation | **`2,943 ms`** (`1,000/1,000`, `0` errors, Max `6,516 ms`) | **PASS (tail > 2s at 2x load)** |
| PS allocation P95 (500 simultaneous writes) | `< 2,000 ms` | **`3,453 ms`** (wall `3.52 s`, `500/500` exact, `0` over-alloc) | **FAIL (latency target)** — intentional `pg_advisory_xact_lock('ps_quota_' \|\| code)` serialization for 50 teams/PS; 100% ACID-accurate |
| Project submission P95 (500 simultaneous writes) | `< 2,000 ms` | **`1,532 ms`** (wall `1.58 s`, `500/500` saved) | **PASS** |
| Post-peak recovery (100 immediate) | Fast recovery | `100/100` in `885 ms` (E2E P95 `878 ms`, bootstrap P95 `300 ms`) | **PASS** |
| First-time onboarding (`firebase-claim-role`, 25 users) | Measure separately | P95 `2,302 ms` (`accounts:lookup` + `accounts:update` + cold/warm Edge); idempotent bypass P95 `86 ms` | **PASS (small batch)** |
| Token refresh (`securetoken.googleapis.com/v1/token`) | Measure separately | `360–429 ms` | **PASS** |
| Production bundle build | Clean build | `npm run build`: `7.97 s` (`firebaseAuth` lazy chunk `176.64 kB` / `37.70 kB` gzip; `supabase` `60.58 kB` gzip; `index` `114.01 kB` gzip) | **PASS** |

## Confirmed Bottlenecks & Optimization Notes
1. **Firebase `accounts:update` (`setCustomUserClaims`) burst quota:** 50 parallel calls immediately after 25 updates hit `HTTP 400 QUOTA_EXCEEDED`. Mitigated operationally by pre-event/registration-time onboarding so `firebase-claim-role` is bypassed on event day (`alreadyAssigned`, P95 `86 ms`).
2. **PS allocation advisory lock serialization:** When 50 teams hit the exact same PS simultaneously, `pg_advisory_xact_lock` serializes them safely, giving P95 `3.45 s` (3.52 s wall time for all 500 teams). Using more PS statements or accepting a 3.5 s worst-case burst preserves 0 over-allocation with zero added complexity.
3. **1,000-user tail latency:** At 1,000 distinct users over 60 s, Supabase Free Tier held `1,000/1,000` (`0` errors) with P50 `152 ms` and P95 `2,943 ms`.
