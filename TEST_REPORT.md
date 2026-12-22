# Test & Verification Report (`TEST_REPORT.md`)

**Date:** 2026-12-20  
**Workspace:** `c:\Users\ADMIN\Downloads\hackathon website`

---

## 1. Automated Tests (`npm test`)
Executed via Node.js built-in test runner (`node --test tests/*.test.mjs`).

- **Result:** **23 / 23 PASSED (0 failed, 0 cancelled, 0 skipped)**
- **Duration:** `1,129.7 ms`
- **Suites Verified:**
  - **Security & Contract Suite** (`tests/security-and-contracts.test.mjs` — 17 tests): zero hardcoded secrets, `.gitignore` rules, `Code.gs` JS syntax, Apps Script centralized auth middleware / exact email allowlist / no PIN leaks, `GOOGLE_APPS_SCRIPT_SOURCE` sync, `send-certificate-email` JWT/DB/XSS/MIME checks, `002_security_hardening.sql` strict RLS / `judge_scores` / `Public register pending team` / `get_public_pass` / functional indexes / `v_authenticated` fix / `verify_team_upload_secret` / `DROP POLICY IF EXISTS` parity for every `CREATE POLICY`, staging seed safety abort + RLS verification SQL + `upload-registration-doc` guards (ownership check, magic bytes, request size cap, `teamId` regex, orphan cleanup, `teamPassword` forwarding), `api.ts` `sessionToken` forwarding, JSONP regex, exact email match, URL scheme validation, HTML escaping, offline conflict check, `storageService.ts` rules, `localStorage` password removal, `platformService.ts` removal of client `bypassDeadline`/`editUnlocked`.
  - **PDF, QR, ZIP & Attachment Regression Suite** (`tests/pdf-certificate-regression.test.mjs` — 4 tests): real `qrcode` PNG generation (magic bytes verified), real **`jsPDF@4.2.1`** A4 Digital Pass PDF matching `DigitalPassView.tsx` calls with embedded QR image (`%PDF-1.` header verified), bulk multi-page PDF + `JSZip` archive (`PK` magic bytes & reload count verified), and attachment validation (count, MIME, filename sanitization, 5 MB limit).
  - **Controlled Load-Test Runner Suite** (`tests/load-test-runner.test.mjs` — 2 tests): verifies `scripts/load-test-500.mjs` refuses to run without explicit `STAGING_SUPABASE_URL`/`STAGING_SUPABASE_KEY`, and executes `100 / 250 / 500` ramp-up waves (`MAX_INFLIGHT=50`) with JSON validation and P50/P95/P99 reporting against an ephemeral local mock HTTP server (`0` external traffic, `100%` pass).

---

## 2. TypeScript Type Check & Production Build
- **`npm run typecheck` (`tsc --noEmit`):** **PASS** (`0` errors)
- **`npm run build` (`tsc && vite build`, `vite v6.4.6`):** **PASS** (exit `0`, `2,314` modules transformed, built in `10.03s`).
  - Note: `dist/assets/jspdf-*.js` (391.60 kB) and `dist/assets/purify.es-*.js` (32.02 kB) compiled cleanly on `jspdf@4.2.1` + `dompurify@3.5.1`.

---

## 3. Dependency Security Audit
- **`npm audit --omit=dev`:** **PASS — `found 0 vulnerabilities`**
- **`npm audit` (full, incl. devDependencies):** **PASS — `found 0 vulnerabilities`**
- **Upgrades Applied:**
  - `jspdf`: `2.5.2` → `4.2.1` (pulls `dompurify`: `2.5.9` → `3.5.1`, resolving the 2 production high/critical advisories)
  - `vite`: `6.4.3` → `6.4.6` (dev critical advisories resolved)
  - `source-map-js`: `1.2.1` → `1.3.0` (dev high advisory resolved)
  - `semver`: `6.3.1` → `6.3.2` (dev moderate advisory resolved)
  - `postcss-selector-parser`: `6.1.4` → `6.1.6` (dev moderate advisory resolved)

---

## 4. Load Testing Results & Bottleneck Analysis

### A. Historical Unstaged Probe (Baseline — Before Bottleneck Fix)
Before adding the staging-only safety guard, a non-destructive read-only back-to-back burst probe ran against `kkxhnsqtigeqgcbljniu` (no isolated staging project existed). Results showed severe timeouts (`>10s`) at higher bursts:

| Tier | Endpoint | AppOK | Timeouts (>10s) | P50 (ms) | P95 (ms) | P99 (ms) | Throughput |
|---:|---|---:|---:|---:|---:|---:|---:|
| 100 | `event_config` | 88/100 | 12 | 4,532 | 10,014 | 10,016 | 9.9 req/s |
| 100 | `problem_statements` | 92/100 | 8 | 1,100 | 10,008 | 10,016 | 9.9 req/s |
| 100 | `verify_team_login` | 90/100 | 10 | 838 | 10,006 | 10,013 | 10.0 req/s |
| 250 | `event_config` | 233/250 | 17 | 1,461 | 10,005 | 10,014 | 24.3 req/s |
| 250 | `problem_statements` | 223/250 | 27 | 1,671 | 10,006 | 10,014 | 24.6 req/s |
| 250 | `verify_team_login` | 220/250 | 30 | 2,597 | 10,005 | 10,012 | 24.9 req/s |
| 500 | `event_config` | 56/500 | 444 | 10,010 | 10,035 | 10,040 | 48.8 req/s |
| 500 | `problem_statements` | 0/500 | 500 | 10,007 | 10,014 | 10,014 | 48.8 req/s |
| 500 | `verify_team_login` | 0/500 | 500 | 10,006 | 10,009 | 10,011 | 49.7 req/s |

*(0 HTTP 4xx/5xx, 0 DB JSON errors; 1,548 client-side timeouts.)*

### B. Root Causes Identified & Fixed
1. **Unbounded burst waves:** Old script fired 100/250/500 sockets instantaneously back-to-back with 0 cooldown from a single Node.js client, saturating TLS/connection pooling. → Fixed with gradual ramp-up (`MAX_INFLIGHT=50`, `RAMP_STEP_MS=250`, `TIER_COOLDOWN_MS=2500`).
2. **Sequential scans & bcrypt in `ORDER BY`:** `verify_team_login` ran `crypt()` inside `ORDER BY` before `LIMIT 1` without functional indexes for `upper(team_id)`, `lower(team_name)`, or last-10 phone digits. → Fixed in `002_security_hardening.sql` with 5 functional/partial indexes and single-pass `crypt()` verification on up to 3 indexed candidates.
3. **Synchronized retry storms:** `runWithTimeoutAndRetry` used a fixed `200ms` retry delay. → Upgraded to jittered backoff (`150–400ms`).
4. **External infrastructure limit:** Public reads hitting Supabase directly without CDN/Edge caching on Free/Nano compute tier still require an isolated staging test on target compute tier.

### C. Live Isolated Staging Load Test Status
- **Status:** **NOT YET EXECUTED against a real staging Supabase project** because `.env.staging` / `STAGING_SUPABASE_URL` / `STAGING_SUPABASE_KEY` are not provisioned in this environment.
- **500 concurrent real users remain UNPROVEN until run on isolated staging** using `node scripts/load-test-500.mjs` after configuring `.env.staging` and seeding `supabase/seeds/staging_test_data.sql`. *(Local mock harness results verify script behavior only, not Supabase cloud capacity.)*

---

## 5. Other Tests Not Yet Executed Against Live Runtime
- `supabase/tests/verify_security_and_rls.sql` (must be executed in staging SQL Editor after applying `002_security_hardening.sql` and `staging_test_data.sql`).
- Live Google Apps Script route-auth tests (`test_sync.js`, `test_checkin.js`) after redeploying `Code.gs`.
- Live `send-certificate-email` JWT test and live `upload-registration-doc` upload test after deploying both Edge Functions with provider secrets.
- Visual inspection of downloaded PDFs/certificates inside a real browser (Chromium/Safari/mobile).
