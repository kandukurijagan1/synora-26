# SYNORA-26 — 500-User Login Burst Test Report

> **Honesty Commitment:** Zero synthetic numbers are fabricated. Live production (`kkxhnsqtigeqgcbljniu`, `synorahackathon.netlify.app`) was **NOT** load-tested. Real staging tests require an isolated staging Supabase project seeded with synthetic team-leader accounts.

## Automated Local Verification (Executed)

| Suite | Result | Details |
|---|---|---|
| `npm run typecheck` | **PASS** | `tsc --noEmit` exit `0` |
| `npm test` | **PASS** | **`86/86` passed, `0` failed** (`1,679.95 ms`) |
| `npm run build` | **PASS** | `2,348` modules built in `10.04s` |
| Local mock 500-participant isolation harness (`team-portal-500-isolation.mjs`) | **PASS** *(mock only)* | Passed inside `npm test` |

## Required Real Staging Workloads (`load-tests/k6/login-500-burst.js`)

| Scenario | Workload | Status | Reason / Prerequisite |
|---|---|---|---|
| Baseline | 50 logins in 30s | **UNVERIFIED** | Requires isolated staging Supabase project + synthetic accounts JSON |
| Medium | 100 logins in 30s | **UNVERIFIED** | Requires isolated staging Supabase project |
| High | 250 logins in 30s | **UNVERIFIED** | Requires isolated staging Supabase project |
| Required burst | 500 logins in 30s | **UNVERIFIED** | Requires isolated staging Supabase project |
| Shared-IP scenario | 500 logins from 1 IP | **UNVERIFIED** | Expect HTTP `429` under default `150/5min` until staging rate limit raised |
| Mixed-network scenario | Separate network conditions | **UNVERIFIED** | Requires staging project + distributed runner |
| Sustained sessions | 500 users × 60 min | **UNVERIFIED** | Requires staging project (`SCENARIO=sustained500`) |
| PS allocation burst | 300 simultaneous PS locks | **UNVERIFIED** | Requires staging project (`SCENARIO=ps_burst`) |
| Idle session test | 15, 30, 45 min wait | **PASS (unit/contract)** / **UNVERIFIED (live browser)** | Policy updated to 60 min Team Portal / 10 min Organizer Desk |
| Account switching | Shared browser / cross-tab | **PASS (unit/contract)** / **UNVERIFIED (live OAuth)** | UID-scoped cache + epoch + `storage` listener verified by tests |
| Recovery | 429 / timeout / transient 5xx | **PASS (unit/contract)** / **UNVERIFIED (live staging)** | Bounded exponential backoff + jitter + Cancel/Retry UI implemented |

## How to Execute Staging Tests
```bash
# 1. Create an isolated FREE staging Supabase project (never use kkxhnsqtigeqgcbljniu)
# 2. Apply migrations 001..033 to staging and seed synthetic accounts JSON:
#    [{ "email": "...", "password": "...", "expectedTeamId": "SYN26-...", "psCode": "PS1", "psLabel": "PS1: ..." }]
# 3. Run k6 (refuses production URLs automatically):
k6 run -e STAGING_SUPABASE_URL=https://<staging-ref>.supabase.co \
  -e STAGING_SUPABASE_ANON_KEY=<staging-anon-key> \
  -e SYNTHETIC_ACCOUNTS_JSON=./synthetic-accounts.json \
  -e SCENARIO=burst500 load-tests/k6/login-500-burst.js
```
*(Distinguish Google interactive OAuth latency from app-controlled `/auth/v1/token` + `get_team_portal_bootstrap` latency when reporting staging results.)*
