# CRISPR '26 — Website & Android APK Synchronization Report

**Date:** 2026-12-29  
**Live Production Origin:** `https://synorahackathon.netlify.app`  
**TWA Launch URL:** `https://synorahackathon.netlify.app/?app=1`  
**Digital Asset Links URL:** `https://synorahackathon.netlify.app/.well-known/assetlinks.json`

---

## Single Shared Architecture (Zero Duplicated Logic)

```text
GitHub / Netlify (single React + Vite + TS bundle + SW v7)
        │
        ├──► Desktop & Mobile Web Browsers  (standard Navbar + Footer)
        └──► Android APK (CrisprTwaActivity) (AppHeader + AppBottomNav + AppSplash)
                       │
                       ▼
        Shared Firebase Auth + Supabase PostgreSQL / Edge Functions / Storage
```

Every website update — **registration forms, announcements, open/close gates, Team Portal toggle, `#onboard`, auth fixes, problem statements, project submissions, attendance, payment info, digital passes, certificates, Organizer Desk, UI tweaks, and bug fixes** — deploys **once** to Netlify and reaches Android TWA users automatically on next launch or Service Worker activation.

---

## Service Worker Cache Invalidation & Auto-Update (`public/sw.js` `crispr26-pwa-v7`)

| Rule | Behavior |
|---|---|
| `/.well-known/*` (Asset Links) | **Never intercepted** by SW; Netlify serves raw JSON (`Content-Type: application/json`, `Access-Control-Allow-Origin: *`, explicit redirect rule before `/* /index.html 200`). |
| `/sw.js`, `/index.html`, `/pass.html`, `/manifest.webmanifest`, `/version.json` | **Never cached-first**; HTTP header `Cache-Control: no-cache, no-store, must-revalidate`. |
| Supabase / Apps Script / Firebase / Google APIs | **Never intercepted** by SW (zero stale auth/API responses). |
| HTML navigation (`req.mode === 'navigate'`) | **Network-first**, updating cached `/index.html` fallback for branded offline startup. |
| Hashed `/assets/*` bundles | **Cache-first immutable** (refuses SPA `text/html` fallback poisoning). |
| Active update check (`src/main.tsx`) | Registers with `{ updateViaCache: 'none' }`, checks `reg.update()` on foreground (5-min cooldown), listens to `updatefound` & `controllerchange`, and displays **`WebUpdateToast`** (`"A new CRISPR '26 update is ready — Refresh"` sending `SKIP_WAITING`). |
| Cache cleanup | `activate` deletes every cache key `!== 'crispr26-pwa-v7'` (automatically evicting `v6`). |

---

## What Updates Automatically vs What Requires a New APK

| Change Type | Requires New APK? | How Users Receive It |
|---|---|---|
| Registration forms, announcements, open/close gates, PS rows, fees | **No** | Instant live Supabase data |
| React UI, CSS, auth fixes, onboarding, bug fixes, SW updates | **No** | Automatic on next launch / `WebUpdateToast` tap (single Netlify deploy) |
| App icon, launcher name, native splash drawable, Android permissions, TWA launch URL, release keystore | **Yes** | New signed APK (`versionCode` bump, same `crispr26-release.jks`) |

---

## Pre-Publish Verification Status

| Item | Status | Evidence |
|---|---|---|
| `public/.well-known/assetlinks.json` valid JSON & exact SHA-256 | **PASS** | `tests/twa-app-shell.test.mjs` + local preview `HTTP 200` raw JSON check |
| `dist/.well-known/assetlinks.json` copied by Vite build | **PASS** | Verified `ASSETLINKS_IN_DIST= True` |
| `public/_redirects` & `netlify.toml` bypass SPA catch-all | **PASS** | Explicit `/.well-known/assetlinks.json` rule precedes `/*` |
| `release/crispr26-v1.1.0.apk` signed with existing release cert | **PASS** | SHA-256 `d956bf5e...eb78361` identical to `v1.0.2` |
| Live `https://synorahackathon.netlify.app/.well-known/assetlinks.json` | **UNVERIFIED (Not Yet Deployed)** | Awaits explicit approval to push & deploy to Netlify |
| `public/version.json` updated to advertise `v1.1.0` | **Held Intentionally** | Untouched (`v1.0.2`) until user uploads `release/crispr26-v1.1.0.apk` to GitHub Releases and approves publishing |

---

## Rollout Order (Awaiting Approval — Nothing Deployed Yet)

1. **Supabase Prod (`kkxhnsqtigeqgcbljniu`):** Apply Migrations `041` & `042` + deploy `firebase-claim-role` v5 (`verify_jwt: false`).
2. **Netlify (ONE batched deploy = `15 credits`):** Commit & push the web changes + `public/.well-known/assetlinks.json` + `_redirects` + `_headers` + `netlify.toml` + `manifest.webmanifest` + `sw.js` `v7`.
3. **Verify Live Asset Links:** Confirm `curl -i https://synorahackathon.netlify.app/.well-known/assetlinks.json` returns `HTTP 200`, `Content-Type: application/json`, and the exact SHA-256 fingerprint (no HTML!).
4. **Test APK on Real Android Device:** Install `release/crispr26-v1.1.0.apk` over the existing app (in-place upgrade) — confirm **zero URL bar**, splash screen, `AppHeader` + `AppBottomNav`, Google Sign-In, `#onboard`, camera QR scan, and offline retry screen.
5. **Only after device test passes:** Upload `release/crispr26-v1.1.0.apk` to GitHub Releases as `crispr26.apk`, then update `public/version.json` if using the legacy Capacitor updater manifest.
