# SYNORA-26 — Final Authentication Provider Comparison (500 Independent Teams)

- **Target:** **`500` independent authenticated Team Leaders** (`~1,500–2,000` participants), retaining **Netlify + Supabase PostgreSQL + Storage + RPCs + Google Apps Script**.
- **Scope Status:** **Live staging (`kiossshtvsrdmlbtqtez`) tested on Supabase Auth (`033`–`036`).** **Live AWS Cognito provisioning is `UNVERIFIED`** from this machine (`aws` CLI not installed, no `~/.aws/credentials`, no staging Google OAuth Client ID/Secret). Complete optional Cognito client/Lambda/SQL/Edge-Function compatibility code is implemented and unit-tested locally (`95/95` passing).

---

## 1. Head-to-Head Provider Comparison

| Dimension | **Supabase Auth (Free — Currently Live)** | **Amazon Cognito Essentials + Supabase 3rd-Party Auth (Optional, Flagged)** | **Firebase Auth (Spark / Blaze)** | **Supabase Google `signInWithIdToken`** |
|---|---|---|---|---|
| **Recurring Cost (< 10k MAU)** | **`₹0 / mo`** (`50,000` MAU, no card) | **`₹0 / mo`** (`10,000` MAU incl. Google social IdP + `1M` Lambda/mo; *card verification at AWS signup*) | `₹0 / mo` Spark (`3,000` DAU; `50k` MAU on Blaze) | **`₹0 / mo`** |
| **Shared-IP Fresh Logins in `30s`** | **Measured FAIL: `44 / 500` (`8.79%`)** (`456 × HTTP 429`, `burst = 30`, `0.50/s`) | **Published quota: `120` RPS (`3,600` / 30s)** regional (`7.2×` headroom; **live test `UNVERIFIED`**) | Blocked by **`100` new accounts / hr / IP** on shared campus Wi-Fi | **Same GoTrue `/auth/v1/token` bucket (`150/5m`, burst `30`)** |
| **Shared-IP Fresh Logins in `5 min`** | **Max `180 / 500`** (`~15.7 min` theoretical drain; measured `1,000` polite logins = `33.1 min`, `0` `429`s) | **Published quota: `36,000` / 5 min** (independent of client IP; **live test `UNVERIFIED`**) | Same `100/hr/IP` signup ceiling | Same `150/5m` limit |
| **Measured Auth P95 Latency** | **`286 ms`** (100/5m) · **`571 ms`** (500 burst, 44 succeeded) | **UNVERIFIED** (expects ~`150–400 ms` `ap-south-1` Mumbai + Google federation RTT) | Not tested | Same as Supabase Auth |
| **Throttling / Retry Header** | `HTTP 429` `over_request_rate_limit` · **`retry-after: null`** | `TooManyRequestsException` / `429` (Provisioned Limits available if > `120` RPS needed, paid add-on) | `auth/quota-exceeded` | Same as Supabase Auth |
| **Google Federation Quota Separation** | Shares `/auth/v1/token` bucket with password, refresh & ID-token grants | **Separate:** Google OAuth consent/token (`oauth2.googleapis.com/token`) is called **server-side by Cognito**, subject to Google's project OAuth quotas (separate from Cognito `UserAuthentication` `120` RPS & from Supabase PostgREST!). **Live Google federation quota usage: `UNVERIFIED`** (requires real Google OAuth Client ID + staging pool). | Shares Firebase project quotas | Calls Google client-side, still hits GoTrue `/token` |
| **UUID `auth.uid()` Compatibility** | Native UUID (30 SQL call sites) | **Native UUID `sub`** — works with all 30 `uuid := auth.uid()` sites! | **Non-UUID `sub`** — breaks 30 `uuid := auth.uid()` sites | Native UUID |
| **Schema / Edge Function Gaps Found** | None | **Fixed in repo:** (1) `4` `auth.users` FKs dropped via **Migration `036`** (`0` remaining on staging); (2) **`auth_email_is_verified()`** fail-closed helper; (3) **Edge Functions** need `_shared/verifyAuthJwt.ts` (RS256 JWKS) instead of `auth.getUser(jwt)`; (4) **Lambda V2** injects `role`, `email`, `email_verified`, `name`, `user_metadata` | Requires schema rewrite + `100/hr/IP` quota ticket | None |
| **Rollback Effort** | Current production default | **1 env var (`VITE_AUTH_PROVIDER=supabase`)**; native Supabase Auth untouched | Heavy rewrite | N/A |
| **Production Security** | Strong brute-force defense (`150/5m` default) | Strong (fail-closed Lambda V2 `email_verified` + RS256 JWKS + SQL `auth_email_is_verified()` + CSPRNG PKCE S256 `state` check + zero `admin`/`service_role` claims in token) | Good, but incompatible ID shape | Same as Supabase Auth |

> **Critical distinction:** Client-side retry backoff (`loginBurstManager.ts`) cuts `429` retry noise **`~19×`** (`3,619 → 207`), **NOT** raw authentication throughput. Do not treat backoff as increased Auth capacity.

---

## 2. Real Evidence Measured on Isolated Staging (`kiossshtvsrdmlbtqtez`)

- **Server-side ClickHouse `auth_logs` (`/token`):** `4,322` HTTP `429` (`over_request_rate_limit`) from earlier burst tests · **`4,522` HTTP `200`** · **`1` HTTP `400`** · **`0` HTTP `500`**.
- **Polite `1,000`-leader acquisition (`1.78s` pacing):** **`1,000 / 1,000` (`100.00%`), `0` `429`s, `0` failures, `1,985s` (`33.1 min`)**.
- **60-minute rolling refresh (`978` refreshes, `3.2s` pacing = `0.31/s`):** **`0` HTTP `429`s** (`23` failed during the `W13–W14` local network drop and `W29` spike, **zero** rate-limit rejections!).
- **Migration `036` Cognito SQL Compatibility (live staging `kiossshtvsrdmlbtqtez`):**
  - `remaining_auth_users_fks`: **`0`** (dropped `active_sessions`, `user_ping_dismissals`, `support_tickets`, `event_feedback` FKs referencing `auth.users(id)` while preserving `uuid` types & RLS).
  - Unverified Cognito JWT (`email_verified: false`): **`EMAIL_NOT_VERIFIED`** (blocked).
  - Verified Cognito-shaped JWT (`email_verified: true`, UUID not in `auth.users`): **`SYN26-ST00-0001`** (`ok: true`).
  - *(Explicit caveat: SQL claim test verifies DB compatibility only — NOT a live AWS Cognito RS256 exchange.)*
- **Optional Code Implemented & Unit-Tested (`95 / 95` PASS):**
  - [cognitoAuth.ts](file:///c:/Users/ADMIN/Downloads/hackathon%20website/src/services/cognitoAuth.ts) (`2.93 kB` / `1.35 kB` gzip lazy chunk — `0 B` on default Supabase builds): PKCE S256, CSPRNG `state` CSRF check, single-use code replay guard, `email_verified === true` defense-in-depth, single-flight refresh.
  - [supabaseClient.ts](file:///c:/Users/ADMIN/Downloads/hackathon%20website/src/services/supabaseClient.ts): feature-flagged via `VITE_AUTH_PROVIDER=cognito`.
  - [pre-token-generation-v2.mjs](file:///c:/Users/ADMIN/Downloads/hackathon%20website/supabase/cognito-auth-blueprint/pre-token-generation-v2.mjs): fail-closed Lambda V2 trigger.
  - [verifyAuthJwt.ts](file:///c:/Users/ADMIN/Downloads/hackathon%20website/supabase/functions/_shared/verifyAuthJwt.ts): real Web Crypto RS256 JWKS verifier + fallback to native Supabase `auth.getUser(jwt)`.

---

## 3. Exact Prerequisites Missing to Run Live Cognito Staging Burst Tests
1. AWS account (`ap-south-1` Mumbai, Essentials User Pool, `$1` AWS Budgets alarm — `$0.00/mo` < 10,000 MAUs).
2. Staging Google Cloud OAuth Client ID & Secret (with Cognito `/oauth2/idpresponse` redirect URI).
3. `aws` CLI or Console setup + `VITE_COGNITO_DOMAIN`, `VITE_COGNITO_CLIENT_ID`, `VITE_COGNITO_ISSUER`, and enabling **Supabase Third-Party Auth** on staging `kiossshtvsrdmlbtqtez` ONLY.
4. *(Note on Google federation quota test)*: Once connected, measure **native Cognito `InitiateAuth` (`UserAuthentication` `120` RPS)** separately from **Google federated `/oauth2/idpresponse`** so Google OAuth throttling is isolated from Cognito capacity!

---

## 4. Minimum-Cost Architecture Recommendation
| Requirement | Recommended Architecture | Monthly Cost |
|---|---|---|
| **500 independent teams, staggered 15–20 min check-in (or mobile data)** | Keep **Supabase Auth (Free)** + Migrations `033`–`035` (`60-min` idle timeout keeps all 500 teams signed in!) | **`₹0 / mo`** |
| **500 independent teams, simultaneous FRESH login in `30s` or `5 min` on 1 shared campus IP** | Add **Amazon Cognito Essentials** (`ap-south-1`, `10k` MAU, `120` RPS) + **Supabase Third-Party Auth** + Migration **`036`** | **`₹0 / mo`** *(AWS card verification only)* |
| **Guaranteed `< 2s` P95 during artificial 0ms 500–1,000 spikes / `> 1 GB` Storage / no auto-pause** | Upgrade DB compute ONLY to **Supabase Pro** for **1 event month** (cancel afterward) | **`$25 / mo` (~₹2,100)** |
