# Amazon Cognito + Supabase Third-Party Auth Blueprint (Optional — ₹0/mo)

> **When you need this:** Only if **500 distinct Team Leaders must perform a FRESH login within 30 seconds or 5 minutes from 1 shared campus Wi-Fi IP** (where Supabase Free Auth's default `/auth/v1/token` limit of `150 req / 5 min`, burst `30` rejects `91%` of a 30s burst and `64%` of a 5m burst).
>
> **Why NOT Firebase Auth:** Spark tier caps at `3,000` DAU, enforces **`100` new account creations/hr/IP** (breaks 500 fresh signups on campus Wi-Fi unless console quota is raised), and issues **non-UUID `sub` claims** (incompatible with `v_uid uuid := auth.uid()` across **30** sites in SYNORA-26's SQL migrations).
>
> **Why NOT Google `signInWithIdToken`:** Still executes `POST /auth/v1/token?grant_type=id_token` on Supabase GoTrue — **shares the exact same `150/5m` per-IP bucket**.
>
> **Why Amazon Cognito Essentials (Retaining Supabase PostgreSQL & Netlify):**
> - **Free tier:** `10,000` MAUs/month (**`₹0/mo`** — direct sign-ups + Google social IdP share the 10k MAU pool; only enterprise SAML/OIDC is limited to 50 free MAUs).
> - **Default regional throughput:** **`120` RPS (`3,600` requests / 30s)** on `UserAuthentication` — **7.2× headroom** above 500 logins in 30s, **even from 1 shared public IP!**
> - **Native UUID `sub`:** Matches `v_uid uuid := auth.uid()` across all 30 call sites in Migrations `001`–`035` without schema rewrites.
> - **Supabase Third-Party Auth:** `50,000` free 3rd-party MAUs/mo; verifies Cognito RS256 JWTs directly via JWKS endpoint.
> - **Account requirement:** AWS account requires a payment card on file for verification (actual monthly bill remains **`₹0` / `$0.00`** under 10,000 MAUs + 1M Lambda invocations/mo).

---

## Architecture

```
Browser (React on Netlify CDN, ₹0)
  ├─ 1. Google Sign-In via Cognito Hosted UI (PKCE, ap-south-1 Mumbai)
  │     └─ Cognito Pre-Token Generation Lambda V2 injects:
  │          role: "authenticated"
  │          email: <Google verified email>
  │          email_verified: true/false (from provider — NEVER hardcoded true!)
  ├─ 2. Receives RS256 Access JWT (sub = UUID v4)
  └─ 3. Calls Supabase PostgREST / RPCs directly (`Authorization: Bearer <cognito_jwt>`)
        └─ Supabase verifies RS256 via Cognito JWKS -> Postgres RLS + auth.uid() + Migrations 030–035!
```

> **Security invariant:** Never hardcode `email_verified: true` in the Lambda trigger! Copy the verified boolean from `event.request.userAttributes.email_verified` and **reject** unverified emails before injecting `"role": "authenticated"`.

---

## Exact Setup Checklist (Not Applied to Production)

1. **AWS Cognito User Pool (`ap-south-1` Mumbai, Essentials feature plan):**
   - Add **Google** as a Federated Social Identity Provider (reuse your Google Cloud OAuth Client ID/Secret with Cognito's redirect URI `https://<domain>.auth.ap-south-1.amazoncognito.com/oauth2/idpresponse`).
   - Map Google attributes: `email -> email`, `email_verified -> email_verified`, `name -> name`.
   - App Client: Public client (no client secret), **Authorization code grant** (PKCE), allowed callback `https://synorahackathon.netlify.app/#team` + `com.simats.crispr26://auth/callback`, scopes `openid email profile`.
   - Attach **`pre-token-generation-v2.mjs`** as **Pre token generation Lambda trigger (Version V2_0)**.
   - Set **AWS Budgets alert at `$1.00`** so you are emailed immediately if usage ever approaches paid territory.

2. **Supabase Third-Party Auth Link (Staging First!):**
   - Dashboard → **Authentication → Providers → Third-Party Auth → Add Provider → Amazon Cognito**
   - Issuer URL: `https://cognito-idp.ap-south-1.amazonaws.com/<USER_POOL_ID>`
   - **Important:** Do NOT disable Supabase native Auth until Organizer Desk accounts are also verified under Cognito (or dual-verify `organizer_access` emails via `auth.jwt() ->> 'email'`).

3. **SQL Claim Verification (Before Cutover):**
   - Verify on staging `kiossshtvsrdmlbtqtez` that `auth.uid()` returns the Cognito UUID `sub`, `auth.jwt() ->> 'role'` equals `'authenticated'`, `auth.jwt() ->> 'email'` is lowercase-trimmed cleanly, and `auth.jwt() ->> 'email_verified'` equals `'true'`.
   - Optionally tighten `get_team_portal_bootstrap()`, `lock_team_problem_statement_google()`, and `submit_team_project_google()` to reject requests where `lower(coalesce(auth.jwt() ->> 'email_verified', 'false')) <> 'true'` when Third-Party Auth is active (confirm Supabase native Google OAuth also emits top-level or `user_metadata.email_verified = true` first!).

4. **Frontend Integration (Lightweight — Zero AWS Amplify Bloat):**
   - Replace only `signInTeamLeaderWithGoogleOAuth` & token bearer header getter with standard OIDC PKCE (`fetch` to Cognito `/oauth2/token` + `crypto.subtle` S256 challenge), keeping `loginBurstManager.ts`, `TeamPortalView.tsx`, UID-scoped caches, `epoch` guards, and `supabaseApi.ts` intact!
   - Pass `accessToken` dynamically to `supabase` via `accessToken: async () => getActiveCognitoAccessToken()`.
   - Preserve exact **`60-min` Team Portal** / **`10-min` Organizer Desk** idle logout policies.

5. **Mandatory Pre-Cutover Staging Proof:**
   - Run real interactive Google OAuth login through Cognito → Supabase staging.
   - Run `500`-user **shared-IP** burst against Cognito `/oauth2/token` (respecting AWS Acceptable Use Policy — notify AWS Support if running stress tests > default or keep within `120` RPS!).
   - Verify `0` identity mismatches, `0` cross-team leaks, token refresh rotation, logout, and account switching.

---

## Minimum Cost Breakdown
| Component | Free Allowance | Monthly Cost at 500–1,000 Teams |
|---|---|---|
| AWS Cognito Essentials (`ap-south-1`) | `10,000` MAU/mo (incl. Google social) | **`$0.00` (`₹0`)** |
| AWS Lambda (Pre-Token V2) | `1,000,000` req/mo | **`$0.00` (`₹0`)** |
| Supabase Free (PostgreSQL + Third-Party Auth + Storage) | `50,000` 3rd-party MAU, `500 MB` DB, `1 GB` Storage | **`$0.00` (`₹0`)** |
| Netlify Starter CDN | `100 GB`/mo | **`$0.00` (`₹0`)** |
| **Total** | | **`$0.00` (`₹0 / month`)** |

*Caveat: If AWS Cognito + Supabase Free micro CPU still needs lower peak latency (`< 2s` P95 on 0ms 500–1,000 spikes) or `> 1 GB` Storage, the only optional paid add-on is **Supabase Pro (`$25/mo`, ~₹2,100 for 1 event month)** — cancelable immediately after the event.*
