# SYNORA-26 — Load Test & Verification Report

## Production Capacity Declaration

> **STATUS: UNVERIFIED against live Supabase/Netlify staging infrastructure.**  
> No isolated staging Supabase project and no `k6` binary are present in this environment. Production (`kkxhnsqtigeqgcbljniu` and `https://synorahackathon.netlify.app`) was **intentionally NOT load-tested**.  
> **Do NOT treat local loopback mock numbers as proof of real 500-, 750-, or 1,000-user production capacity.**

---

## 1. Local 8-Phase In-Process Mock Benchmark (Actual Executed Output)

Command: `node load-tests/run-staging-mixed.mjs --mode=mock --profile=all-fast`  
Target: In-process synthetic HTTP server on `127.0.0.1` modeling the exact 500-user mixed workload weights (`30%` browse/config, `20%` team portal reads, `15%` pass lookup, `15%` announcements/rankings, `10%` registration writes w/ 15% replay dedup, `6%` participant checks, `4%` staff health reads).  
Result flag: `verifiedProductionCapacity: false`

| Phase | Active VUs | Duration | Total Reqs | Peak Sim. Reqs | Reg Writes | Valid 2xx | Conflicts (409/4xx) | Unexpected Failures | Success % | Routine P50 (ms) | Routine P95 (ms) | Routine P99 (ms) | Write P95 (ms) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `baseline` | 25 | 3s | 255 | 25 | 28 | 254 | 1 | 0 | 100.0% | 18.1 | 222.3 | 234.9 | 37.1 |
| `light` | 50 | 3s | 533 | 50 | 57 | 528 | 5 | 0 | 100.0% | 20.6 | 80.1 | 94.7 | 97.5 |
| `normal` | 100 | 3s | 959 | 100 | 108 | 948 | 11 | 0 | 100.0% | 33.5 | 161.8 | 176.6 | 176.6 |
| `medium` | 250 | 3s | 951 | 250 | 98 | 944 | 7 | 0 | 100.0% | 511.0 | 885.5 | 932.7 | 919.1 |
| `target` | 500 | 4s | 2,543 | 500 | 250 | 2,505 | 20 | 18 | 99.292% | 132.5 | 1,620.0 | 1,717.1 | 1,607.0 |
| `safety` | 750 | 4s | 4,109 | 750 | 394 | 4,029 | 44 | 36 | 99.124% | 496.1 | 576.7 | 730.7 | 644.2 |
| `stress` | 1,000 | 4s | 4,205 | 1,000 | 424 | 3,951 | 64 | 190 | 95.482% | 774.4 | 849.1 | 1,012.4 | 867.4 |
| `recovery` | 100 | 3s | 1,115 | 100 | 109 | 1,084 | 31 | 0 | 100.0% | 16.9 | 35.5 | 39.4 | 40.3 |

**Measured Root Cause of Unexpected Failures (`18`, `36`, `190` in earlier mock run):**
- Follow-up diagnostic benchmark (`undici_fetch_backlog511` vs `keepalive_agent_backlog1024`) proved **100% of failures were OS TCP loopback `ECONNREFUSED`** — zero HTTP 5xx, zero timeouts, zero application errors.
- `undici` cold connections against default backlog `511` at 500 / 750 / 1,000 VUs produced `344` (`10.23%`), `791` (`18.04%`), and `1,903` (`45.27%`) `ECONNREFUSED`s; switching to a keep-alive `http.Agent` + backlog `1024` dropped errors to **`24` (`0.36%` / `0.52%` / `0.49%`)** — all during initial cold SYN bursts on Windows loopback.
- During `recovery` (100 VUs), errors dropped straight back to **`0` (`100%` success, `35.5 ms` P95)**.
- **This is NOT a substitute for distributed `k6` load testing against real staging Supabase + Netlify.**

---

## 2. Real Staging 8-Phase Matrix (Ready to Execute)

| Phase | Concurrent Users | Duration | k6 Profile | Real Staging Status |
|---|---:|---:|---|---|
| Baseline | 25 | 2 min | `baseline` | **UNVERIFIED** |
| Light load | 50 | 5 min | `light` | **UNVERIFIED** |
| Normal load | 100 | 5 min | `normal` | **UNVERIFIED** |
| Medium load | 250 | 10 min | `medium` | **UNVERIFIED** |
| Target load | 500 | 60 min | `target` | **UNVERIFIED** |
| Safety margin | 750 | 15 min | `safety` | **UNVERIFIED** |
| Stress test | 1,000 | 5 min | `stress` | **UNVERIFIED** |
| Recovery | 100 | 10 min | `recovery` | **UNVERIFIED** |
| Registration burst | 50 → 500 | ~3 min | `reg_burst` | **UNVERIFIED** |
| Upload burst | 20 → 100 | ~3 min | `upload_burst` | **UNVERIFIED** |

Scripts: [load-tests/k6/synora-mixed-load.js](./load-tests/k6/synora-mixed-load.js), [load-tests/k6/README.md](./load-tests/k6/README.md), [load-tests/run-staging-mixed.mjs](./load-tests/run-staging-mixed.mjs).

---

## 3. Automated Regression & Build Verification

- `npm run typecheck`: **Exit `0`**
- `npm test`: **Exit `0` (`76/76` passed, `0` failed)** — consolidated across all audit passes (see [FINAL_RELEASE_VERIFICATION_REPORT.md](./FINAL_RELEASE_VERIFICATION_REPORT.md))
- `npm run build`: **Exit `0`** (`vite build` succeeded in `12.42s`)
- `npm audit --omit=dev --audit-level=moderate`: **Exit `0`** (`0 vulnerabilities`)
- `src/data/appsScriptSource.ts` byte-synced to `google-apps-script/Code.gs` (`230,599` bytes)
