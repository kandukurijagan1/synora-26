# CRISPR '26 — Mobile Application Feature Parity Report

**Date:** 2026-12-29  
**Package ID:** `com.simats.crispr26`  
**APK Artifact:** `release/crispr26-v1.1.0.apk` (`versionCode = 4`, `versionName = "1.1.0"`, `5,022,580 bytes` / `4.79 MB`)  
**APK File SHA-256:** `d2f9d842c7bd858030316ceb46e410ecc104cddafd3db9718ed15d89adc2766d`  
**Signing Certificate SHA-256:** `D9:56:BF:5E:F4:81:1D:E1:19:C6:2F:C9:DE:E4:77:37:71:39:F6:6D:8D:9C:26:78:2F:BC:E9:44:3E:B7:83:61` *(identical to prior release — in-place upgrade compatible)*  
**Status:** Built & locally verified — **NOT** pushed, deployed, or published (awaiting approval).

---

## Architecture Inspection (Phase 1)

- **Previous Architecture:** Capacitor 7 (`@capacitor/android@7.6.11`, bundled `webDir: 'dist'`, `MainActivity`). Additionally, `android/app/src/main/assets/public/index.html` was **stale** (missing Firebase CSP domains until `npx cap sync android` ran today).
- **Why URL bar appeared:**
  - Whenever an app opened Google OAuth via Chrome Custom Tab (`Browser.open`), Android intentionally displayed the URL bar.
  - Installed PWAs/WebAPKs or wrapper APKs without verified Digital Asset Links (`/.well-known/assetlinks.json`) also show the Chrome toolbar on `synorahackathon.netlify.app`.
  - Bundling `dist` inside Capacitor prevented automatic website updates without shipping a new APK.
- **New Primary Architecture:** **Verified Trusted Web Activity (TWA)** via `CrisprTwaActivity` (`com.google.androidbrowserhelper:androidbrowserhelper:2.5.0`, `androidx.browser:browser:1.8.0`, AGP `8.7.2`, `compileSdk 35`, `minSdk 23`, `targetSdk 35`).
  - Launches `https://synorahackathon.netlify.app/?app=1` inside Chrome's real engine with **zero address bar** once `/.well-known/assetlinks.json` is deployed to Netlify.
  - Preserves `MainActivity` (non-launcher) & `AppUpdaterPlugin` for fallback/compatibility.
  - Keeps `allowBackup="false"`, `usesCleartextTraffic="false"`, `CAMERA`, and `REQUEST_INSTALL_PACKAGES`.

---

## App Shell UI Differentiation (Phase 3)

Presentation-only detection via `src/utils/appContext.ts` (`android-app://com.simats.crispr26`, `?app=1`, `?source=twa`, `display-mode: standalone`; **never** used for security or authorization):

| Element | Website Mode (`web`) | App Shell Mode (`twa` / `pwa` / `capacitor`) |
|---|---|---|
| Top bar | Full desktop/mobile `Navbar` | Compact `AppHeader` (`h-14` + `safe-area-inset-top`, back arrow on subviews, online dot, sync button, zero website nav links) |
| Bottom navigation | None (floating orange `Digital Pass` pill on mobile) | Fixed `AppBottomNav` (`Home`, `Team`/`Login Check`, `Pass`, `More` slide-up sheet) |
| Startup | Instant web load | Branded `AppSplash` (~650 ms cold-start fade, respects `prefers-reduced-motion`) |
| Offline state | Browser default / banner | Branded `NetworkStatusBar` offline screen with **Retry Connection** + **Open Cached Digital Pass** |
| Footer & APK prompts | Standard website `Footer` | Hidden (`footerCount: 0`, `hasDownloadApk: false`, duplicate floating pill hidden) |
| Back button | Browser history | `popstate` closes `More` sheet first before navigating back |
| Android bars | Default | `#090514` status bar + `#020617` navigation bar, light icons disabled (`false`) |

**Screenshot evidence (host-verified local preview `http://127.0.0.1:4174`):**
- Settled mobile app-mode `Digital Pass` capture: `C:/Users/ADMIN/.gemini/antigravity/brain/ef9cc329-1c77-404c-bb40-236b48010630/browser_evidence/d70e4c13-d463-4cc6-91f7-298e82489cf9/final_step_12.png` (shows compact `AppHeader`, `Digital Pass`, bottom `AppBottomNav` with `Home / Team / Pass / More`, zero URL bar, zero website chrome).

---

## Feature Parity Matrix (Phase 6)

| # | Feature | Web / Local Status | Physical Android APK Status | Notes |
|---|---|---|---|---|
| 1 | Home page | **PASS** | **UNVERIFIED** | Same React `Hero`, `Stats`, `About`, `Timeline`, `Prizes`, `FAQ`, `Contact` |
| 2 | Team registration | **PASS** *(code/shared)* | **UNVERIFIED** | Accessible via Home & `More → Register Team` |
| 3 | Pre-event onboarding (`#onboard`) | **PASS** *(live staging RPC)* | **UNVERIFIED** | Accessible via bottom tab (when portal closed) & `More → Login Check` |
| 4 | Firebase Google login | **PASS** *(shared TWA Chrome engine)* | **UNVERIFIED** | Full Chrome engine avoids WebView `disallowed_useragent` |
| 5 | Team Portal (`#team`) | **PASS** *(local + staging)* | **UNVERIFIED** | Accessible via `Team` bottom tab when enabled |
| 6 | Problem statement selection | **PASS** *(staging 500/500 atomic)* | **UNVERIFIED** | Production currently has `0` active PS rows (`0` slots) |
| 7 | Project submission | **PASS** *(staging 500/500)* | **UNVERIFIED** | Same RPC & Storage path |
| 8 | Payment info & verification | **PASS** *(shared)* | **UNVERIFIED** | Same UI; external UPI opens normally with OS prompt |
| 9 | QR digital passes (`#pass`) | **PASS** *(local app-mode UI)* | **UNVERIFIED** | Verified in `final_step_12.png`; offline hint included |
| 10 | Attendance | **PASS** *(shared)* | **UNVERIFIED** | Chrome TWA delegates camera permission for `html5-qrcode` |
| 11 | Announcements | **PASS** *(shared)* | **UNVERIFIED** | `LiveAnnouncementBanner` rendered inside app home |
| 12 | Judging | **PASS** *(shared)* | **UNVERIFIED** | Inside `Organizer Desk` |
| 13 | Leaderboards (`#stage`) | **PASS** *(shared)* | **UNVERIFIED** | Accessible via `More → Leaderboard` |
| 14 | Certificates | **PASS** *(shared)* | **UNVERIFIED** | Chrome TWA supports native downloads & share |
| 15 | File uploads | **PASS** *(shared)* | **UNVERIFIED** | Chrome TWA supports native Android file picker |
| 16 | Organizer Desk (`#organizer`) | **PASS** *(shared + Auth Readiness)* | **UNVERIFIED** | Accessible via `More → Organizer Desk` |
| 17 | Support & help | **PASS** *(shared)* | **UNVERIFIED** | Accessible via `More → Contact Support` & `FAQ & Help` |
| 18 | External links | **PASS** *(policy preserved)* | **UNVERIFIED** | External origins keep Chrome security indicator bar |

### Physical Device / Matrix Tests (`UNVERIFIED` — no physical Android phones / emulator attached)
- Small & large Android screens, older Android (`minSdk 23`) & Android 14/15 devices: **UNVERIFIED**
- Slow mobile data vs Wi-Fi & background/foreground transitions on physical hardware: **UNVERIFIED**
- Live verified URL-bar removal on `https://synorahackathon.netlify.app`: **UNVERIFIED** until `public/.well-known/assetlinks.json` is deployed to Netlify.
- In-place upgrade installation over `v1.0.2` via `adb`: **UNVERIFIED** *(cryptographic cert match IS verified via `apksigner`!)*.
