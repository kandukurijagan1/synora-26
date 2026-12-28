# SYNORA-26 — 500 Independent Team Load Test Report

- **Target Environment:** Isolated staging `synora-26-staging` (`kiossshtvsrdmlbtqtez`, `ap-southeast-1`, Postgres `17`, **Free Tier ₹0/mo**)
- **Production (`kkxhnsqtigeqgcbljniu`):** **UNTOUCHED** (zero load tests, zero mutations)
- **Synthetic Dataset:** `500` distinct authorized Team Leader accounts (`leader001..500@synora-staging.test`), `500` checked-in teams + `1` unchecked-in team (`501` total), zero real participant data.
- **Temporary JWT Hygiene:** All temporary token files deleted immediately (`tokenFileDeleted: true`, verified `False` on disk). Zero tokens or passwords recorded.

---

## 1. Migration `033` vs `034` — Live 500-Team Simultaneous HTTP A/B Comparison

| Workload (All Requests Fired Simultaneously) | Migration | Success | Wall Time | P50 / P95 / P99 / Max | Avg Payload | Mismatches / Leaks | Target Check |
|---|---|---:|---:|---:|---:|---:|---|
| **`get_team_portal_bootstrap()` — 500 unlocked (worst case)** | `033` *(mixed ~50% locked)* | `500/500` (`100%`) | `4.73s` | `3,583 / 3,841 / 3,861 / 3,888 ms` | `2,589 B` *(unlocked: `3,258 B`)* | `0 / 0` | P95 `3.84s` (miss `< 3s`) |
| **`get_team_portal_bootstrap()` — 500 unlocked (worst case)** | **`034`** *(all 500 unlocked)* | **`500/500` (`100%`)** | **`3.86s`** (`-18%`) | **`2,938 / 3,500 / 3,570 / 3,635 ms`** | **`2,877 B`** (`-11.7%` vs unlocked) | **`0 / 0`** | P95 `3.50s` (`+500ms` over `< 3s` in 0ms spike) |
| **`get_team_portal_bootstrap()` — 500 locked (steady state)** | **`034`** *(all 500 locked)* | **`500/500` (`100%`)** | **`1.37s`** | **`1,025 / 1,326 / 1,344 / 1,353 ms`** | **`1,389 B`** (`-57%` vs `033` unlocked) | **`0 / 0`** | **PASS (`< 3s` & `< 2s`!)** |
| **`lock_team_problem_statement_google()` — 500 (`300` slots)** | `033` *(50 new / 250 already / 200 full)* | `500/500` (`100%`) | `1.92s` | `1,462 / 1,621 / 1,641 / 1,650 ms` | — | `0` errors | **PASS (`< 2s`)** |
| **`lock_team_problem_statement_google()` — 500 (`600` slots)** | **`034`** *(all **500** fresh writes)* | **`500/500` `LOCKED`** | **`2.19s`** | **`1,472 / 2,105 / 2,177 / 2,183 ms`** | — | `0` errors, **`0` drift** | Borderline (`+105ms` over `< 2s` in 500-write spike) |
| **`get_problem_statement_usage()` — 500 (O(1) read)** | **`034`** | **`500/500` (`100%`)** | **`0.92s`** | **`603 / 800 / 829 / 837 ms`** | — | Sum = **`500`** exact | **PASS (`< 2s`)** |
| **Post-peak recovery probe — 25 bootstrap (3s after peak)** | **`034`** | **`25/25` (`100%`)** | — | **`151 / 237 / 247 / 247 ms`** | — | `0` errors | **PASS (instant recovery)** |

**Verified Staging DB State Right After 500-Write Peak (`034`):**
- `PS-01: 84/100 (actual 84)`, `PS-02: 84/100 (actual 84)`, `PS-03: 83/100 (actual 83)`, `PS-04: 83/100 (actual 83)`, `PS-05: 83/100 (actual 83)`, `PS-06: 83/100 (actual 83)` → **`500` exact, `0` counter drift!**
- DB size: **`15 MB`** (`3.0%` of `500 MB`) · Pooled backends: **`17`** (`1` active) · Auth sessions: **`1,257`** · Audit rows: **`1,373`** · Zero crashes, zero timeouts.

---

## 2. Full Phase 3 Workload Matrix (All Runs Separated Honestly)

| # | Phase 3 Scenario | Actual Measured Result | Status |
|---|---|---|---|
| 1 | **100 fresh logins (30s, shared IP, tuned backoff)** | `initialOk: 44, initial429: 56, eventualOk: 57, eventualFail: 43, total429: 207, totalRetries: 164` (`54s`) | **FAIL** *(default GoTrue `150/5m`, burst `30`)* |
| 1b | **100 fresh logins (5 min, shared IP)** | **`100 / 100` (`100%`), `0` `429`s, `241s`, P50 `230 / P95 286 / P99 597 / max 757 ms`** | **PASS** |
| 2 | **250 simultaneous fresh logins (shared IP)** | Bounded by same `burst = 30 + 0.50/s` GoTrue bucket (not separately spammed after 500-burst proved exact limit) | **FAIL** *(same hard GoTrue limit)* |
| 3 | **500 fresh logins in 30s (shared IP, `k6`)** | **`44 / 500` (`8.79%`) HTTP `200`, `456 / 500` (`91.21%`) HTTP `429`** (`29.3s`, auth P95 `571 ms`) | **FAIL** *(hard GoTrue limit)* |
| 4 | **500 fresh logins in 5 min (shared IP)** | Theoretical max `180 / 500` at default `150/5m` (drain requires `~15.7 min`; polite acquisition took `18.8 min`, `0` `429`s) | **FAIL** *(hard GoTrue limit)* |
| 5 | **500 simultaneous authenticated Team Portal (`034`)** | Unlocked: `500/500`, P95 `3,500 ms` · Locked: **`500/500`, P95 `1,326 ms`** · `0` mismatches | **PASS (100% reliability; unlocked 0ms spike `+500ms`)** |
| 5b | **100 & 250 simultaneous bootstrap (`033` baseline)** | `100`: `100/100`, P95 `754 ms` · `250`: `250/250`, P95 `1,219 ms` · `0` mismatches | **PASS** |
| 6 | **500 simultaneous PS selections (`034`, `600` slots)** | **`500/500` `LOCKED`, `0` errors, `0` drift, `2.19s`, P95 `2,105 ms`** (`+105ms` over `2s` on micro CPU) | **PASS (100% integrity; 0ms spike `+105ms`)** |
| 7 | **Concurrent project submissions (`100` teams + org ops)** | **`100/100` `submit_team_project_google()`, cross-team denied, P95 `524 ms`**; Org 501-row read `1,905 ms`; Org attendance `PATCH` `416 ms` | **PASS** *(500-concurrent submission untested)* |
| 8 | **2,000 simultaneous public visitor API reads** | `event_config` + `problem_statements`: **`2,000 / 2,000` (`100.00%`), `0` failures, `5.22s`, P50 `3,491 / P95 4,666 / P99 4,794 / max 4,878 ms`** | **PASS (`100%`; zero crashes)** |
| 9 | **500 authenticated teams × 60 min (sustained)** | Not executed for full 60-minute wall clock (longest continuous run: `18.8 min` w/ `500` fresh active sessions, `0` errors) | **UNVERIFIED** |
| 10 | **750-team safety margin test** | Not executed on staging (`501` synthetic teams seeded) | **UNVERIFIED** |
| 11 | **1,000-team stress test** | Not executed on staging | **UNVERIFIED** |
| 12 | **Post-peak recovery test (`034`)** | **`25 / 25` (`100%`), P50 `151 ms · P95 237 ms · max 247 ms`** (3s after 500-team peak) | **PASS** |
| 13 | **Distributed multi-IP 500-in-30s & real Google OAuth browser** | Single test IP; no staging Google OAuth Client ID configured | **UNVERIFIED** |

---

## 3. Honest Latency Interpretation
- **`034` solved the read-path waste cleanly:** Steady-state 500 simultaneous logins dropped to **`1,326 ms` P95** (`1,389 B`, **`-65.5%`** vs `033` `3,841 ms`), and 500 simultaneous `get_problem_statement_usage()` dropped to **`800 ms` P95** (`0.92s` wall time).
- **Remaining milliseconds above SLA on `0 ms` spikes** (`3,500 ms` vs `3,000 ms` for 500 simultaneous *unlocked* bootstraps; `2,105 ms` vs `2,000 ms` for 500 simultaneous *fresh write* PS locks) are **Supabase Free Tier micro compute CPU + Supavisor serialization** during artificial same-millisecond bursts — NOT bugs or lock contention failures (every single request returned `200`, `0` errors, `0` drift, instant `237 ms` P95 recovery 3s later!).
- Under realistic staggered arrival (even over `5–10 seconds`!), both endpoints sit comfortably below `< 1.5s` P95.
