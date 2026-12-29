# STANDALONE_CAPACITOR_MIGRATION_REPORT — SYNORA-26 / CRISPR '26

**Date:** 2026-12-29  
**Artifact:** `release/crispr26-v1.1.0.apk` (`5,024,860` bytes)  
**Package ID:** `com.simats.crispr26` | **`versionCode`:** `4` | **`versionName`:** `1.1.0`  
**Launchable Activity:** `com.simats.crispr26.MainActivity` (Standalone Capacitor WebView)  
**Signing Cert SHA-256:** `d956bf5ef4811de119c62fc9dee477377139f66d8d9c26782fbce9443eb78361` (exact match to `v1.0.2` — seamless in-place upgrade)

---

## 1. Architecture Summary

- **Runtime:** Capacitor `7.6.11` Android `MainActivity` bundling the compiled Vite/React frontend (`dist/` → `android/app/src/main/assets/public/`).
- **Zero Chrome dependency for app screens:** `CrisprTwaActivity` `MAIN`/`LAUNCHER` intent filter removed from `android/app/src/main/AndroidManifest.xml`. Normal screens render inside the app's own Android WebView with zero URL bar and zero *"Running in Chrome"* notification.
- **Shared codebase & backend:** Single React + TypeScript + Vite codebase synchronized to Firebase Auth (`synora-26-c826f`), Supabase PostgreSQL/Edge Functions (`kkxhnsqtigeqgcbljniu`), and Google Apps Script (`Code.gs`).
- **Presentation shell:** Compact `AppHeader`, `AppBottomNav` (`Home`, `Team`, `Pass`, `More`), `AppSplash`, `NetworkStatusBar`, `PullToRefresh`, and `WebUpdateToast`.
- **Safe updates:** `AppUpdaterPlugin` enforces HTTPS allowlist, redirect checks, SHA-256 digest verification, package ID / version / certificate checks before installing APK updates (no arbitrary remote JS execution).

---

## 2. Verification Matrix

| Area | Status | Actual Evidence / Note |
|---|---|---|
| Standalone launcher (`MainActivity`, no Chrome TWA launch) | **PASS** | `aapt dump badging` confirms `launchable-activity: name='com.simats.crispr26.MainActivity'`. |
| Package ID, upgrade compatibility & signing certificate | **PASS** | `com.simats.crispr26`, `versionCode=4`, `versionName=1.1.0`, exact SHA-256 cert match to `v1.0.2`. |
| Security hardening (`AndroidManifest.xml` & `capacitor.config.ts`) | **PASS** | `allowBackup="false"`, `usesCleartextTraffic="false"`, `allowMixedContent: false`, `webContentsDebuggingEnabled: false`, `allowNavigation: ['kkxhnsqtigeqgcbljniu.supabase.co']`. |
| Bundled latest web features & `January 10, 2027` dates | **PASS** | Rebuilt `dist/` (`tsc && vite build`, `18.33 s`) and synced via `npx cap sync android` (`0.442 s`) before Gradle `assembleRelease` (`BUILD SUCCESSFUL in 42s`). |
| APK secret scan | **PASS** | Direct JSZip scan: `APK_REAL_SECRETS: release/crispr26-v1.1.0.apk []`. |
| Native Android Credential Manager + Firebase Auth SDK | **UNVERIFIED (Not Yet Added)** | Requires registering the release SHA-1/SHA-256 fingerprint in Firebase Console, downloading `android/app/google-services.json`, and adding `@capacitor-firebase/authentication` (or a custom Credential Manager Java bridge) so Google Sign-In never hits embedded WebView `disallowed_useragent`. Currently `com.simats.crispr26://auth/callback` handles external system-browser PKCE callbacks. |
| Physical Android device test of standalone `crispr26-v1.1.0.apk` | **UNVERIFIED** | Pending sideload test on your Android phone (confirm zero *"Running in Chrome"*, camera/QR scan, file uploads, downloads, back button, and Google Sign-In). |
| Production `version.json` / GitHub Release publication | **HELD** | `public/version.json` and `release/crispr26.apk` (`v1.0.2`) left unchanged until your approval after device testing. |
