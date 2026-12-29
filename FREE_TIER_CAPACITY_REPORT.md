# FREE TIER CAPACITY REPORT

**Date:** 2026-12-28  
**Target Monthly Infrastructure Cost:** **₹0 / month**

| Service | Tier | Allowance | Measured Usage / Capacity | Status |
|---|---|---|---|---|
| **Firebase Auth (`synora-26-c826f`)** | Spark Plan (`₹0`) | 50,000 MAU free (Google Sign-In unlimited) | `1,000` distinct returning logins/60s & `750`/30s & `500` instant burst all **`0` errors**. **Bottleneck:** `accounts:update` (`setCustomUserClaims`) hit `QUOTA_EXCEEDED` at 50 immediate parallel updates after 25 updates. | **PASS (returning users) / WARNING (pre-onboard first-time users)** |
| **Supabase PostgreSQL (`kkxhnsqtigeqgcbljniu`)** | Free Tier (`₹0`) | 500 MB DB, 1 GB Storage, 5 GB egress, 500k Edge invocations/mo | Current prod DB: **`18 MB`** (`3.6%` of 500 MB). `500` teams + `1,000` logins/60s succeeded with **`0` errors** on identical Free Tier staging project (`kiossshtvsrdmlbtqtez`). | **PASS** |
| **Supabase Edge Functions** | Free Tier (`₹0`) | 500,000 invocations / month | `firebase-claim-role` runs **once per new user lifetime** (bypassed on returning logins). 500 teams = `500` lifetime calls (`0.1%` of monthly quota). | **PASS** |
| **Netlify Hosting (`synorahackathon`)** | Free Tier (`₹0`) | 100 GB bandwidth / month | Static SPA + CDN; gzipped main JS ~`114 kB` (+ lazy chunks). 500 teams × 10 loads ≈ `< 1 GB`. | **PASS** |

## Summary
The platform **can** run **500 independent teams at ₹0 / month** on Firebase Spark + Supabase Free + Netlify Free, **provided** first-time team leaders sign in once before event day (during registration or pre-event onboarding) so Firebase's `accounts:update` quota is never hit in a single 30-second burst.
