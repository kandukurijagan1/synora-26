# FINAL FIREBASE 500-TEAM VERIFICATION REPORT

**Date:** 2026-12-28  
**Firebase Project:** `synora-26-c826f` (Spark Plan, ₹0/month)  
**Supabase Staging Project:** `kiossshtvsrdmlbtqtez` (Free Tier, ₹0/month)  
**Production Status:** Untouched (pending explicit approval to apply Migration 038 & enable Netlify env vars)

---

## 1. Executive Summary

- **Can 500 independent teams log in within 30 seconds and load their Team Portal?**  
  **PASS (via Firebase `signInWithCustomToken` + `get_team_portal_bootstrap` on live staging):** `500/500` concurrent requests succeeded in **2.85 seconds** with **0** HTTP 429, 401, 403, or 5xx errors.
- **Safety Margin (750 & 1,000 users):** `750/750` succeeded in **5.47s** (`0` errors) and `1,000/1,000` succeeded in **5.21s** (`0` errors).
- **Critical Compatibility Fix (Migration 038):** Firebase issues 28-character non-UUID `sub` IDs (e.g. `JVtthPiSySX0hSd38DZwcsR70HA2`), which caused `auth.uid()` in `get_team_portal_bootstrap()` to fail with `HTTP 400 (22P02: invalid input syntax for type uuid)`. **Migration `038_firebase_auth_compatibility.sql`** (`public.safe_auth_uid()` + updating all 8 `public.*` RPCs using `auth.uid()`) resolved this completely.

---

## 2. Measured Staging Benchmark Results

**Method:** Real `firebase-admin` custom token minting (`{ role: 'authenticated' }`) → real Firebase Auth REST `accounts:signInWithCustomToken` ID token exchange → real Supabase Staging `POST /rest/v1/rpc/get_team_portal_bootstrap`.

| Tier (Concurrent) | Total Wall Time | Success | HTTP 429 | HTTP 401/403 | HTTP 5xx | P50 | P95 | P99 | Max | Status |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| **100** | 1,128 ms | 100 / 100 (100%) | 0 | 0 | 0 | 908 ms | 973 ms | 1,117 ms | 1,117 ms | **PASS** |
| **250** | 1,399 ms | 250 / 250 (100%) | 0 | 0 | 0 | 845 ms | 1,015 ms | 1,025 ms | 1,394 ms | **PASS** |
| **500** | 2,849 ms | 500 / 500 (100%) | 0 | 0 | 0 | 1,587 ms | 2,765 ms | 2,795 ms | 2,806 ms | **PASS** |
| **750** | 5,473 ms | 750 / 750 (100%) | 0 | 0 | 0 | 2,320 ms | 3,698 ms | 3,762 ms | 5,456 ms | **PASS** |
| **1,000** | 5,208 ms | 1,000 / 1,000 (100%) | 0 | 0 | 0 | 4,336 ms | 4,969 ms | 4,992 ms | 5,155 ms | **PASS** |

---

## 3. Migration 038 & Identity Compatibility

| Check | Result | Status |
|---|---|---|
| `public.safe_auth_uid()` with Firebase UID `JVtthPiSySX0hSd38DZwcsR70HA2` | `HTTP 200` → `c6f89031-b3c3-45b4-a602-9ac18af82b6a` | **PASS** |
| `public.auth_email_is_verified()` with Firebase ID token | `HTTP 200` → `true` | **PASS** |
| `public.get_team_portal_bootstrap()` with Firebase ID token | `HTTP 200 OK` | **PASS** |
| All 8 `public.*` RPCs updated from `auth.uid()` to `public.safe_auth_uid()` | Applied on staging `kiossshtvsrdmlbtqtez` | **PASS** |

---

## 4. Regression & Build Checks

- `npm test`: **98 / 98 PASS**
- `tsc --noEmit`: **0 errors (PASS)**
- `npm run build`: **PASS (`10.52s`)**

---

## 5. Unverified Scenarios (Honest Disclosure)

- **500 simultaneous real Google OAuth browser popups:** **UNVERIFIED** (cannot be automated without 500 real Google accounts; Firebase's documented `signInWithIdp` quota is ~500 req/s and `signUp` is ~100 req/s).
- **Infrastructure Cost:** **₹0/month** (Firebase Spark Plan + Supabase Free Tier + Netlify Free Tier).
