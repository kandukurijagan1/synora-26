# SYNORA-26 — Final 500-Team Production Readiness Report

- **Acceptance Target:** **`500` independent authenticated teams** (`~1,500–2,000` participants), each with its own Team Leader account & Team Portal. *(NOT 80–100 teams, NOT 500 participants.)*
- **Base Repo:** `origin/main` @ `3fe9267` + local staged changes (`Migrations 033–036`, `loginBurstManager.ts`, optional `cognitoAuth.ts` behind env flag, PS tracker fixes)
- **Production (`kkxhnsqtigeqgcbljniu`):** **UNTOUCHED** (`0` writes, `0` migrations, `0` Auth changes, `0` load tests, `0` commits pushed).
- **Android `v1.0.2` (Commit B):** **HELD LOCALLY** (untouched, excluded from website deployment).
- **Isolated Staging (`kiossshtvsrdmlbtqtez`, ₹0 Free Tier):** `1,001` synthetic teams (`1,000` checked-in + `1` unchecked-in), `1,004` confirmed Auth users, `1,200` PS slots (`200 × 6`), Migrations `032`–`036` applied, **`0` real participant data**.
- **Automated Verification:** `npm run typecheck` (`0` errors) · **`npm test` (`95 / 95` PASS, `1.79s`)** · `vite build` (`12.99s`; `cognitoAuth` lazy chunk `2.93 kB` / `1.35 kB` gzip).

---

## 1. Real Live Staging Evidence (`kiossshtvsrdmlbtqtez`, Migrations `035` + `036`, Free Tier Micro Compute)

### A. Stage 1 — 1,000 Distinct Team Leader Logins (Polite `1.78s` Pacing)
- **`1,000 / 1,000` (`100.00%`)**, **`0` HTTP `429`s**, **`0` failures**, `1,985s` (`33.1 min`), `adminAcquired: true`.
- ClickHouse `auth_logs`: `0` new `429`s across all `1,000` logins + `978` rolling refreshes (`4,322` historical `429`s are solely from prior burst tests).

### B. Stage 2 — 500 Concurrent Independent Teams Mixed Workload (With Concurrent Organizer `1,000`-Row Reads & Attendance `PATCH`)
| Operation (Simultaneous) | Success | Wall Time | P50 / P95 / P99 / Max | Side-by-Side Organizer Op | Security / Integrity |
|---|---:|---:|---:|---|---|
| **500 unlocked `get_team_portal_bootstrap()`** *(`036` + `1,001` rows)* | `499 / 500` (`99.8%`, `1` timeout) | `60.52s` | `9,294 / 13,827 / 17,528 / 60,208 ms` | `GET /teams` `1,000` rows: `200` (`13.5s`) · `PATCH` att: `204` (`12.9s`) | **`0` mismatches, `0` leaks** |
| **500 fresh `lock_team_problem_statement_google()`** | **`500 / 500` `LOCKED`** | `5.63s` | `1,604 / 5,317 / 5,449 / 5,499 ms` | `PATCH` att: `204` (`5.1s`) | **`0` HTTP errors** |
| **500 fresh `submit_team_project_google()` (`035` PK scan!)** | **`500 / 500` `OK`** | **`3.09s`** | **`1,371 / 2,792 / 2,849 / 2,907 ms`** | `GET /teams`: `200` (`2.7s`) · `PATCH` att: `204` (`2.5s`) | **Cross-team `FORBIDDEN`** |
| **500 steady-state locked+submitted bootstrap** | **`500 / 500` (`100%`)** | **`2.33s`** | **`1,258 / 2,019 / 2,058 / 2,078 ms`** (`1,515 B`) | — | **`0` mismatches, `0` leaks** |

*(Prior isolated `034` 500-team run w/o concurrent Org 1,000-row read & w/o `036` `auth.users` subquery: unlocked **`500/500`, `3.86s`, P95 `3,500 ms`** · locked **`500/500`, `1.37s`, P95 `1,326 ms`** · PS lock **`500/500`, `2.19s`, P95 `2,105 ms`** · PS usage **`500/500`, `0.92s`, P95 `800 ms`**.)*

### C. Stage 3 — 750-Team Safety Margin Test
- **`750` simultaneous bootstrap:** **`750 / 750` (`100%`)**, `0` mismatches, `0` leaks, `9.55s`, **`P50 4,245 / P95 6,433 / max 9,310 ms`**, `2,031 B`.
- **`750` simultaneous PS lock:** **`750 / 750`** (`500 ALREADY_LOCKED + 250 LOCKED`), `0` HTTP errors, `9.80s`, **`P50 5,549 / P95 8,214 ms`**.
- **`250` fresh submissions (`501..750`):** **`250 / 250` (`100%`)**, **`1.22s`**, **`P50 673 / P95 1,070 / max 1,203 ms`**.

### D. Stage 4 — 1,000-Team Stress Test (Free Tier Micro Compute Limits Exposed Honestly!)
- **`1,000` simultaneous bootstrap:** **`981 / 1,000` (`98.1%`)** (`9` socket hang up + `10` timeout), **`0` mismatches, `0` leaks**, `61.9s`, `P50 10,191 / P95 15,570 ms`.
- **`1,000` simultaneous PS lock:** **`801 / 1,000` (`80.1%`)** (`693 ALREADY_LOCKED + 108 LOCKED`; **`199` TLS/socket drops**: `115` TLS disconnect + `79` socket hang up + `5` ECONNRESET) — **zero DB corruption or over-allocation!**
- **`1,000` simultaneous mixed submissions:** **`1,000 / 1,000` HTTP `200` (`0` HTTP errors!)**: `750 SUBMISSION_LOCKED + 108 OK + 142 PRECONDITION_FAILED` *(exact 142 teams whose PS lock dropped TLS!)*, `14.8s`, `P50 13,690 / P95 14,345 ms`.
- **`1,000` simultaneous O(1) `get_problem_statement_usage()`:** **`1,000 / 1,000` (`100%`)**, sum = **`858` exact**, `10.89s`, `P50 10,382 / P95 10,653 ms`.

### E. Stage 5 & 6 — 2,000 Concurrent Public Visitors & Post-1,000 Recovery Probe
- **`2,000` simultaneous public visitor API reads** (`event_config`, `problem_statements`, `get_problem_statement_usage`): **`2,000 / 2,000` (`100.00%`), `0` errors**, `20.24s`, `P50 17,823 / P95 19,006 ms` *(cold earlier 2-endpoint read: `2,000/2,000`, `5.22s`, P95 `4,666 ms`)*.
- **Post-`1,000` recovery probe (3s later, `50` bootstrap):** **`50 / 50` (`100.00%`)**, **`P50 151 ms · P95 190 ms`** (`1` cold `6,401 ms` reconnect).

### F. Stage 7 — Full 60-Minute Sustained 500-Team Workload (`30 × 2-min` Windows)
- **Overall Totals:** `28,690` team ops · **`27,089` OK (`94.42%`)** · `1,601` failed · **`0` HTTP `429`s** · **`0` identity mismatches** · `978 / 1,001` token refreshes OK (`0` `429`s) · `112 / 117` Organizer reads OK · `56 / 59` Organizer attendance toggles OK.
- **Healthy Steady-State Windows (16 of 30 windows — `W1–W8, W10–W12, W15–W18, W30`):** **`100.00%` success (`0` fails!)**, typical **`P50 156–187 ms · P95 204–759 ms`** *(burst spikes inside `W3`/`W4` stayed `100%` OK; `W30` finished `954/954`, P95 `1,804 ms`)*.
- **Transparent Incident Breakdown:**
  - **`W13–W14` (`26–28 min`):** A ~2.5-minute local network/ISP blip caused **`856 + 369 = 1,225` failures** AND failed **`11 + 11 = 22` unretried single-use `refresh_token` rotations**.
  - **`W19–W28` (`38–56 min`):** Those exact `~20–22` teams hit 60-minute JWT expiry, causing `20–32` `401`s/window (**`0` `429`s**!) until pass 2 finished. **`W30` returned to `954 / 954` (`100.00%`).**
  - *Engineering lesson:* Our test script did not retry failed `refresh_token` calls; **production clients MUST retry transient refresh drops safely** (Supabase JS `autoRefreshToken` handles retries automatically, plus `loginBurstManager`).

### G. Final Staging Database State (Zero Corruption, Zero Drift)
- `total_teams: 1001`, `locked_teams: 858`, `submitted_teams: 858`, **`sum_locked_count: 858`**, **`drifted_ps: 0`**.
- `unck_state: false` (restored), `db_size: 19 MB` (`3.8%` of `500 MB`), `total_conns: 8`, `auth_sessions: 3,540`, `audit_rows: 3,089`. Zero crashes, zero tokens written to disk.

---

## 2. Final Acceptance Criteria Matrix (`500` Independent Teams)

| # | Requirement | Status | Measured Evidence / Exact Reason |
|---|---|---|---|
| 1 | **500 fresh logins in `30s` (shared IP)** | **FAIL** *(Supabase Free Auth)* | **`44 / 500` (`8.79%`)** (`k6`, `456 × 429`). Requires **Amazon Cognito Essentials** (`₹0/mo`, `120` RPS) — **UNVERIFIED live** pending AWS account + Google OAuth Client ID. |
| 2 | **500 fresh logins in `5 min` (shared IP)** | **FAIL** *(Supabase Free Auth)* | Max **`180 / 500`** (`~15.7 min` drain). Requires Cognito or `15–20 min` arrival / mobile data. |
| 3 | **500 simultaneous PS locks** | **PASS (integrity) / PARTIAL (latency)** | **`500 / 500` `LOCKED`, `0` drift** (`034`: `2.19s`, P95 `2.1s`; `036`+Org: `5.63s`, P95 `5.3s`). Production PS slots currently **`200`** — **must raise to `≥ 500`!** |
| 4 | **500 simultaneous project submissions (`035` PK fix)** | **PASS (`100%`)** | **`500 / 500` `OK`, `3.09s`, P95 `2,792 ms`**, cross-team **`FORBIDDEN`**. (`46.6×` faster lookup: `10.07 ms` Seq Scan → `0.216 ms` PK scan!) |
| 5 | **500 simultaneous Team Portal + Organizer ops** | **PASS (identity/integrity) / PARTIAL (0ms latency)** | Steady-state locked+submitted **`500/500`, P95 `2,019 ms`**; unlocked w/ Org `1,000`-row read **`499/500`, `1` timeout, P95 `13.8s`** (micro CPU contention; `0` mismatches). |
| 6 | **60-minute sustained `500`-team workload** | **PARTIAL PASS** | Full **`60:00`** completed (`28,690` ops, **`0` `429`s, `0` mismatches**; `16/30` clean windows = **`100%`, P95 `204–759 ms`**; `W13–W14` network blip broke `22` unretried refreshes). |
| 7 | **2,000 concurrent public visitors (API)** | **PASS (`100%` reliability)** | **`2,000 / 2,000`, `0` errors** (`5.22s` cold P95 `4.67s`; `20.24s` post-1k P95 `19.0s`). Static assets served by Netlify CDN. |
| 8 | **750-team safety test** | **PASS (`100%` reliability)** | Bootstrap **`750/750`** (P95 `6.43s`), PS lock **`750/750`** (P95 `8.21s`), `250` submissions **`250/250`** (**P95 `1.07s`**). |
| 9 | **1,000-team stress test** | **PARTIAL (TLS ceiling on Free micro)** | Bootstrap `981/1,000`, PS lock `801/1,000` (`199` TLS/socket drops), submissions `1,000/1,000` HTTP `200`, PS usage **`1,000/1,000`**, **`0` DB drift**, recovery **`50/50` (`P95 190 ms`)**. |
| 10 | **Identity isolation & zero leakage** | **PASS** | **`0` mismatches** across `> 33,000` live requests; **`0` leaked sensitive fields**; `EMAIL_NOT_VERIFIED`, `FORBIDDEN`, `TEAMMATE_NOT_ALLOWED`, `CHECKIN_REQUIRED`, `NOT_FOUND`, `401` all enforced. |
| 11 | **Real interactive Google OAuth browser & Google federation quota** | **UNVERIFIED** | Requires staging Google OAuth Client ID + human account; Cognito live test requires AWS account. |
| 12 | **Migration `034`–`036` rollbacks** | **PASS (contract) / `033` live-tested** | `034_rollback.sql` now **100% self-contained**; `035_rollback.sql` restores verbatim prod `submit_team_project_google`; `036_rollback.sql` restores FKs `NOT VALID` + drops helper. |

---

## 3. Confirmed Remaining Bottlenecks & Honest Verdict
**Is SYNORA-26 ready RIGHT NOW to accept 500 independent teams simultaneously logging in within 30s on 1 shared campus IP on ₹0 Supabase Free Tier?** **NO — honestly NOT yet.**
1. **Auth bottleneck (`FAIL` on default Supabase Free Auth):** Shared-IP `150/5m`, burst `30` rejects `91%` of a 30s burst. Fix options:
   - **`₹0/mo` operational:** Stagger check-in over **15–20 min** or mobile data (`60-min` idle timeout keeps everyone logged in).
   - **`₹0/mo` architectural:** Provision **Amazon Cognito Essentials** (`ap-south-1`, `10k` MAU, `120` RPS) + **Supabase Third-Party Auth** using our implemented blueprint + `036`. *(Requires AWS account + staging Google OAuth Client ID.)*
2. **Free Tier micro CPU latency on 0ms spikes (`PARTIAL`):** Sustained 500-team polling is blazing fast (`P95 204–759 ms`), **but** 500–1,000 simultaneous 0ms writes/reads hit micro CPU queuing (`5–19s` P95; `199` TLS drops at `1,000`). Fix if `< 2s` P95 on 0ms spikes is required: **Supabase Pro (`$25/mo`, ~₹2,100 for 1 event month only)**.
3. **Production PS slots (`200` currently):** Must be raised to **`≥ 500`** before opening a 500-team event.
4. **Live `036` `auth.users` lookup note:** Native Supabase password JWTs lack top-level `email_verified`, hitting the `auth.users` PK lookup inside `auth_email_is_verified()`. **Google OAuth** JWTs include `user_metadata.email_verified = true` (short-circuits without hitting `auth.users`!).
5. **Production Deployment / Pending Approvals:**
   - Apply Migrations **`033` + `034` + `035`** (and optionally **`036`**) to `kkxhnsqtigeqgcbljniu` + push **Commit A** (excluding Android `v1.0.2` Commit B files!).
   - Provide AWS + staging Google OAuth credentials if you want live Cognito testing.
   - Approve optional cleanup of `SYN26-RLCH-LG2G` & `14` empty `kandukurijagan99@gmail.com` duplicate rows.
   - Upload `release/crispr26.apk` (`v1.0.2`) to GitHub Releases before pushing Commit B.

*See companion report:* [FINAL_AUTH_PROVIDER_COMPARISON.md](./FINAL_AUTH_PROVIDER_COMPARISON.md)
