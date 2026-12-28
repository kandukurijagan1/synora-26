# SYNORA-26 — Authentication Scalability Report

- **Project:** SYNORA-26 (`kkxhnsqtigeqgcbljniu` production — untouched · `kiossshtvsrdmlbtqtez` staging — tested)
- **Target:** `500` independent authenticated Team Leaders (`~1,500–2,000` participants), preferring **₹0/mo** infrastructure
- **Current Deployed Baseline:** `origin/main` @ `3fe9267` (Migrations `030`–`032`) · **Local Staged Candidate (Commit A):** Migrations `033`–`034` + `loginBurstManager.ts` + single-RPC bootstrap

---

## 1. Executive Summary

| Scenario | Provider | Default Free Limit | Measured / Calculated Result | Verdict |
|---|---|---|---|---|
| **100 team leaders in 5 min (1 shared IP)** | Supabase Auth (Free) | `150 req / 5m` (`0.50/s`), burst `30` | **`100 / 100` (`100.00%`), `0` `429`s, `241s`, P95 `286 ms`** (live staging) | **PASS** |
| **100 team leaders in 30s (1 shared IP)** | Supabase Auth (Free) | `150 req / 5m`, burst `30` | **`44 / 100` immediate, `57 / 100` eventual (`54s`, `207` `429`s w/ tuned backoff)** (live staging) | **FAIL** *(needs `~140s` on 1 IP)* |
| **500 team leaders in 30s (1 shared IP)** | Supabase Auth (Free) | `150 req / 5m`, burst `30` | **`44 / 500` (`8.79%`) HTTP `200`, `456 / 500` (`91.21%`) HTTP `429`** (`k6`, `29.3s`) | **FAIL** *(hard GoTrue limit)* |
| **500 team leaders in 5 min (1 shared IP)** | Supabase Auth (Free) | `150 req / 5m`, burst `30` | Max theoretical = **`180 / 500`** (`30 + 300 × 0.50/s`); full drain **`~15.7 min`** | **FAIL** *(hard GoTrue limit)* |
| **500 team leaders in 30s (500 distinct IPs)** | Supabase Auth (Free) | Per-IP bucket (`30` burst each) | No per-IP contention; micro CPU untested at 500 distributed IPs | **UNVERIFIED** |
| **500 team leaders in 30s (1 shared IP)** | Amazon Cognito (Essentials/Lite) + Supabase 3rd-Party Auth | `10,000` MAU (`₹0`), **`120` RPS (`3,600` in 30s)** default `UserAuthentication` quota | Architectural blueprint below (not yet provisioned/tested) | **UNVERIFIED (Recommended if 500-in-30s on 1 IP is mandatory)** |

**Key takeaway:** Post-login database & Team Portal RPCs are **not** the authentication bottleneck. On live staging, **GoTrue's per-IP `/auth/v1/token` token bucket (`burst = 30`, `refill = 0.50/s`, no `Retry-After` header)** is the sole blocker for fresh shared-IP bursts above 30–44 simultaneous logins.

---

## 2. Empirical Rate-Limit Investigation (`kiossshtvsrdmlbtqtez`)

1. **Initial `k6` `burst500` (`29.3s`, default `150/5m`):**
   - `44 / 500` HTTP `200`, `456 / 500` HTTP `429` (`30 + 0.50/s × 29.3s = 44.65` exact match).
   - `auth_token_duration_ms`: avg `230 ms`, P95 `571 ms`, max `839 ms`.
2. **Second run after staging Dashboard edit (`1800/5m` reported):**
   - Measured **`burst = 30`**, **`refill = 0.50/s` exact**: `0s` (`17 ok`), `1s` (`13 ok, 4 × 429`), then `1 ok` on **every even second** `2..60s` and `0 ok` on odd seconds.
   - `429` payload: `{"code":429,"error_code":"over_request_rate_limit","msg":"Request rate limit reached"}` with **`retry-after: null`**.
   - **Follow-up probe 20 minutes later (`45` simultaneous):** `ok = 30, 429 = 15`.
   - **Status: UNRESOLVED** — either Supabase Cloud GoTrue clamps burst at `30` regardless of `rate_limit_token_refresh`, or the Dashboard value was not saved on `kiossshtvsrdmlbtqtez`. Confirm via `kiossshtvsrdmlbtqtez/auth/rate-limits` screenshot or `GET /v1/projects/kiossshtvsrdmlbtqtez/config/auth` with a PAT.
3. **Token-Bucket Math for Shared Campus Wi-Fi:**
   - Completing **`500` fresh logins in `30s`** on 1 IP with `burst = 30` requires `R ≥ (500 - 30) / 30 × 300 = 4,700 req / 5 min` (unacceptably weakens password brute-force defense if left enabled).
   - Completing **`500` fresh logins in `5 min`** on 1 IP requires `R ≥ 500 req / 5 min` (`600/5m` → `~3.9 min` drain if GoTrue honors `R`).
   - **Never** route `/auth/v1/token` through a single-IP proxy/admission server — that funnels all mobile-data users onto 1 IP and worsens `429`s.

---

## 3. Application-Level Auth Optimizations Implemented (Commit A)

- **Single-RPC bootstrap (`033` + `034`):** Eliminated **7–11+ → 1 RPC** per login (`get_team_portal_bootstrap()`), cutting Auth-adjacent load and post-login round trips.
- **Deduplication (`TeamPortalView.tsx`):** `inFlightRestoreKeyRef` prevents double-running restore on mount + `onAuthStateChange('SIGNED_IN')`; `loginInFlightRef` + 3s web navigation lock stops rapid double-clicks; `nativeApp.ts` dedupes single-use PKCE `code` via `lastHandledCode`.
- **Bounded retry / backoff / waiting UX (`src/utils/loginBurstManager.ts`):**
  - Tuned `429` schedule: **`4s → 8s → 16s → 30s`** with decorrelated jitter, max `4` attempts, honoring `Retry-After` if present.
  - Measured impact on 100-in-30s burst: cut retry `429` noise **~19×** (`3,619 → 207` total `429`s).
  - Explicitly documented as **per-browser coordination only — NOT a global server-side limiter**.
  - Renders clear waiting status banner with countdown, Cancel, and Retry Now; never shows success before a valid session is established.
- **Dual Inactivity Policy (`src/App.tsx`):**
  - **Team Portal (`team` view / participants):** **`60 min`** idle timeout, warning banner at **`55 min`** with **Stay Signed In** / **Logout** (real user activity only; zero fake heartbeats) — eliminates synchronized 10-minute logout/re-login waves before PS lock!
  - **Organizer Desk / staff:** **`10 min`** idle timeout, warning at **`8 min`** preserved intact.
- **Background telemetry gated (`src/App.tsx`):** Skips non-essential `user_logged_in` admin notifications on `team` view and when `trafficController` enters `heavy` / `overloaded` mode (`-500` backend calls during a 500-login wave).
- **Single client & refresh hygiene (`src/services/supabaseClient.ts`):** `flowType: 'pkce'`, `persistSession: true`, `autoRefreshToken: true`; zero manual refresh storms; refresh-token rotation preserved (`HTTP 200`, rotated confirmed on staging).

---

## 4. Provider Comparison: ₹0/mo Free Tiers (Only Needed If 500-in-30s Shared-IP Is Mandatory)

| Dimension | **Supabase Auth (Current)** | **Firebase Auth (Spark / Blaze)** | **Amazon Cognito (Lite / Essentials)** |
|---|---|---|---|
| **Free Tier** | `50,000` MAU/mo (`₹0`, no card) | `3,000` DAU/day on Spark (`₹0`, no card); `50,000` MAU free on Blaze | **`10,000` MAU/mo** (`₹0`, direct + Google social login; *AWS card verification at signup*) |
| **Shared-IP Burst Limit** | **`150/5m` (`0.50/s`), burst `30`** (shared across OAuth, password, refresh) | **`100 new account creations / hr / IP`** (blocks 500 fresh signups on 1 campus IP unless console quota raised!) | **`120` RPS (`3,600` in 30s)** default regional `UserAuthentication` quota |
| **Supabase DB Integration** | Native | Supported via **Supabase Third-Party Auth** (`50,000` free 3rd-party MAU) | Supported via **Supabase Third-Party Auth** (OIDC/JWKS, `50,000` free 3rd-party MAU) |
| **Migration Risk** | Zero (already live) | Medium (rewrite login + email claims + console quota ticket) | Medium (AWS setup + Cognito Google IdP + JWKS link + RLS email claim mapping) |
| **Watch-out** | Fails 500-in-30s & 500-in-5m on 1 IP | `100/hr/IP` signup throttle on campus Wi-Fi; `3,000` DAU Spark ceiling | Enterprise SAML/OIDC is only `50` free MAUs (**consumer Google social login shares the `10,000` MAU pool!**) |

### Zero-Disruption Cognito + Supabase DB Blueprint (Optional — Not Implemented)
Only adopt if **500 fresh logins inside 30s on 1 shared campus IP** is a strict requirement:
1. Keep **all tables, RLS, RPCs, Edge Functions, and Storage on Supabase** (`₹0/mo`).
2. Provision AWS Cognito Essentials User Pool (`ap-south-1` Mumbai, `< 10,000` MAU = `$0/mo`) with Google as a **Social IdP**.
3. Enable **Supabase Third-Party Auth** pointing to Cognito's OIDC issuer / JWKS URL (`50,000` free 3rd-party MAUs).
4. Map `auth.jwt() ->> 'email'` in existing RLS/RPCs (verify `email_verified = true` claim + update `auth.uid()` ownership checks where `sub` changes format from UUID to Cognito `sub` — **requires schema review before cutover!**).
5. Preserve Organizer Desk on Supabase Auth or migrate staff with verified `role` claims; run full staging isolation suite before switching.

---

## 5. Honest Recommendation
- **Recommended path today (`₹0/mo`, zero card, zero rewrite):** Keep **Supabase Auth** + deploy Commit A (`033` + `034`). Have Team Leaders sign in on **mobile data or across a 10–15 min pre-event window** (`60-min` idle timeout keeps all 500 teams signed in until PS lock opens!).
- **Do NOT claim** default Supabase Free Auth can process `500` fresh shared-IP logins in `30s` or `5 min`.
- **Interactive Google OAuth browser login on staging:** **`UNVERIFIED`** (requires staging Google OAuth Client ID; password/JWT staging tests are not equivalent).
