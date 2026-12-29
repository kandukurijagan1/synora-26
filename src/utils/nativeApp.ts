import { Capacitor, registerPlugin } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';
import { App } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import type { SupabaseClient } from '@supabase/supabase-js';

export const NATIVE_OAUTH_REDIRECT_URL = 'com.simats.crispr26://auth/callback';
export const NATIVE_OAUTH_VIEW_KEY = 'synora_native_oauth_view';
export const UPDATE_MANIFEST_URL = 'https://synorahackathon.netlify.app/version.json';

export interface AppVersionInfo {
  versionCode: number;
  versionName: string;
  packageName: string;
}

export interface UpdateManifest {
  versionCode: number;
  versionName: string;
  minSupportedVersionCode?: number;
  forceUpdate?: boolean;
  apkUrl: string;
  sha256?: string;
  releaseNotes?: string;
  publishedAt?: string;
}

export interface UpdateCheckResult {
  hasUpdate: boolean;
  forceUpdate: boolean;
  current: AppVersionInfo | null;
  remote: UpdateManifest | null;
}

export interface UpdateDownloadProgress {
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  phase: 'downloading' | 'verified';
}

export interface UpdateInstallResult {
  fileName?: string;
  sha256?: string;
  bytes?: number;
  needsPermission: boolean;
  startedInstaller: boolean;
}

interface AppUpdaterPluginInterface {
  getAppVersion(): Promise<AppVersionInfo>;
  canInstallPackages(): Promise<{ allowed: boolean }>;
  openInstallPermissionSettings(): Promise<void>;
  installCachedApk(opts: { fileName: string }): Promise<UpdateInstallResult>;
  downloadAndInstallApk(opts: {
    url: string;
    sha256?: string;
    fileName?: string;
  }): Promise<UpdateInstallResult>;
  addListener(
    eventName: 'downloadProgress',
    listenerFunc: (data: UpdateDownloadProgress) => void
  ): Promise<PluginListenerHandle>;
}

const AppUpdater = registerPlugin<AppUpdaterPluginInterface>('AppUpdater');

const TRUSTED_UPDATE_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'synorahackathon.netlify.app',
  'kkxhnsqtigeqgcbljniu.supabase.co',
]);

export function isTrustedApkUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' && TRUSTED_UPDATE_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export async function getInstalledAppVersion(): Promise<AppVersionInfo | null> {
  if (!isNativeAndroidApp()) return null;
  try {
    return await AppUpdater.getAppVersion();
  } catch {
    return null;
  }
}

export async function checkForAppUpdate(): Promise<UpdateCheckResult> {
  if (!isNativeAndroidApp()) {
    return { hasUpdate: false, forceUpdate: false, current: null, remote: null };
  }
  try {
    const current = await AppUpdater.getAppVersion();
    const res = await fetch(`${UPDATE_MANIFEST_URL}?t=${Date.now()}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) {
      return { hasUpdate: false, forceUpdate: false, current, remote: null };
    }
    const raw = (await res.json()) as Partial<UpdateManifest>;
    const versionCode = Number(raw?.versionCode || 0);
    const versionName = String(raw?.versionName || '').trim();
    const apkUrl = String(raw?.apkUrl || '').trim();
    const sha256 = String(raw?.sha256 || '').trim().toLowerCase();
    // Enforce valid 64-char SHA-256 checksum so corrupt/unverified manifests never prompt users
    if (
      !Number.isInteger(versionCode) ||
      versionCode <= 0 ||
      !versionName ||
      !isTrustedApkUrl(apkUrl) ||
      !/^[0-9a-f]{64}$/.test(sha256)
    ) {
      return { hasUpdate: false, forceUpdate: false, current, remote: null };
    }
    const remote: UpdateManifest = {
      versionCode,
      versionName,
      minSupportedVersionCode: Number(raw?.minSupportedVersionCode || 0) || undefined,
      forceUpdate: Boolean(raw?.forceUpdate),
      apkUrl,
      sha256,
      releaseNotes: raw?.releaseNotes ? String(raw.releaseNotes).slice(0, 600) : undefined,
      publishedAt: raw?.publishedAt ? String(raw.publishedAt) : undefined,
    };
    const hasUpdate = remote.versionCode > Number(current.versionCode || 0);
    const mandatory =
      hasUpdate &&
      (Boolean(remote.forceUpdate) ||
        Number(current.versionCode || 0) < Number(remote.minSupportedVersionCode || 0));
    return { hasUpdate, forceUpdate: mandatory, current, remote };
  } catch {
    return { hasUpdate: false, forceUpdate: false, current: null, remote: null };
  }
}

export async function downloadAndInstallApkUpdate(
  manifest: UpdateManifest,
  onProgress?: (p: UpdateDownloadProgress) => void
): Promise<UpdateInstallResult> {
  if (!isNativeAndroidApp()) {
    throw new Error('In-app APK updates are only available on the Android app.');
  }
  if (!isTrustedApkUrl(manifest.apkUrl)) {
    throw new Error('Update download URL is not from a trusted HTTPS source.');
  }
  let listener: PluginListenerHandle | null = null;
  if (onProgress) {
    listener = await AppUpdater.addListener('downloadProgress', onProgress);
  }
  try {
    return await AppUpdater.downloadAndInstallApk({
      url: manifest.apkUrl,
      sha256: manifest.sha256 || '',
      fileName: `crispr26-v${manifest.versionCode}.apk`,
    });
  } finally {
    if (listener) await listener.remove().catch(() => {});
  }
}

export async function retryInstallCachedUpdate(versionCode: number): Promise<UpdateInstallResult> {
  return AppUpdater.installCachedApk({ fileName: `crispr26-v${versionCode}.apk` });
}

export async function openInstallUnknownAppsSettings(): Promise<void> {
  await AppUpdater.openInstallPermissionSettings();
}

export function registerAppResumeListener(onResume: () => void): () => void {
  if (!isNativeAndroidApp()) return () => {};
  let handle: PluginListenerHandle | null = null;
  let disposed = false;
  void App.addListener('appStateChange', ({ isActive }) => {
    if (isActive) onResume();
  }).then((h) => {
    if (disposed) void h.remove();
    else handle = h;
  });
  return () => {
    disposed = true;
    if (handle) void handle.remove();
  };
}

export function isNativeAndroidApp(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

/**
 * Returns the OAuth redirect URL for web or native APK.
 * On Android APK, Google blocks OAuth inside plain WebViews (`disallowed_useragent`),
 * so we redirect through a custom scheme handled by Chrome Custom Tabs + App Links.
 */
export function getOAuthRedirectUrl(view: 'organizer' | 'team' | 'register' | 'pass'): string {
  if (isNativeAndroidApp()) {
    try {
      localStorage.setItem(NATIVE_OAUTH_VIEW_KEY, view);
    } catch {}
    // Return exact registered redirect URI (no ?view= query string) so strict allowlist
    // matching in Supabase never falls back to Site URL inside the Chrome Custom Tab.
    return NATIVE_OAUTH_REDIRECT_URL;
  }
  return `${window.location.origin}${window.location.pathname}?${view}=1`;
}

/**
 * Opens Google OAuth in a secure Chrome Custom Tab on native Android APK.
 * On web, Supabase redirects the browser tab normally.
 */
export async function launchNativeOAuthIfNeeded(oauthUrl?: string | null): Promise<void> {
  if (!isNativeAndroidApp() || !oauthUrl) return;
  await Browser.open({ url: oauthUrl, toolbarColor: '#090514', windowName: '_self' });
}

/**
 * Registers the deep-link listener for `com.simats.crispr26://auth/callback?code=...`
 * so PKCE code exchange completes inside the native app after Chrome Custom Tab closes.
 */
export function registerNativeAuthListener(
  supabase: SupabaseClient | null,
  onNavigateView: (view: 'home' | 'pass' | 'organizer' | 'team' | 'stage') => void
): () => void {
  if (!isNativeAndroidApp() || !supabase) return () => {};

  let handle: { remove: () => Promise<void> } | null = null;
  let disposed = false;
  let lastHandledCode = '';

  const handleUrl = async (rawUrl: string) => {
    if (!rawUrl || !rawUrl.startsWith(NATIVE_OAUTH_REDIRECT_URL)) return;
    try {
      await Browser.close().catch(() => {});
      const parsed = new URL(rawUrl);
      const code = parsed.searchParams.get('code');
      const authError = parsed.searchParams.get('error');
      let storedView = '';
      try {
        storedView = localStorage.getItem(NATIVE_OAUTH_VIEW_KEY) || '';
        localStorage.removeItem(NATIVE_OAUTH_VIEW_KEY);
      } catch {}
      const viewParam = parsed.searchParams.get('view') || storedView;
      if (authError) {
        window.dispatchEvent(
          new CustomEvent('synora-oauth-error', {
            detail: { message: 'Google sign-in was cancelled or denied. Please tap Continue with Google to try again.' },
          })
        );
        return;
      }
      if (code) {
        if (code === lastHandledCode) return;
        lastHandledCode = code;
        const { error: exchangeError } = await supabase.auth.exchangeCodeForSession(code);
        if (exchangeError) {
          // Never replay a consumed/expired single-use PKCE authorization code; prompt a fresh OAuth flow
          window.dispatchEvent(
            new CustomEvent('synora-oauth-error', {
              detail: {
                message:
                  'Sign-in link expired or was already used. Please tap Continue with Google to start a new sign-in.',
              },
            })
          );
          return;
        }
      }
      if (viewParam === 'organizer' || viewParam === 'team' || viewParam === 'pass') {
        onNavigateView(viewParam);
      } else if (viewParam === 'register') {
        onNavigateView('home');
        setTimeout(() => {
          document.getElementById('register')?.scrollIntoView({ behavior: 'smooth' });
        }, 180);
      }
    } catch {
      // Errors surface via Supabase auth state listener
    }
  };

  void App.addListener('appUrlOpen', (event) => {
    void handleUrl(event.url);
  }).then((h) => {
    if (disposed) {
      void h.remove();
    } else {
      handle = h;
    }
  });

  // Also check cold-start launch URL if OS restarted the app during OAuth
  void App.getLaunchUrl().then((res) => {
    if (res?.url) void handleUrl(res.url);
  });

  return () => {
    disposed = true;
    if (handle) void handle.remove();
  };
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = String(reader.result || '');
      const idx = result.indexOf(',');
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(reader.error || new Error('Failed to read file data.'));
    reader.readAsDataURL(blob);
  });
}

function sanitizeNativeFilename(name: string): string {
  const cleaned = String(name || 'download.bin')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 100);
  return cleaned || 'download.bin';
}

/**
 * Downloads a Blob on web via `<a download>`, or saves to Cache and opens the native
 * Android Share / Save sheet on Capacitor APK (plain WebViews ignore blob `<a download>`).
 */
export async function downloadBlobCrossPlatform(blob: Blob, filename: string): Promise<void> {
  const safeName = sanitizeNativeFilename(filename);
  if (!isNativeAndroidApp()) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = safeName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return;
  }

  const base64Data = await blobToBase64(blob);
  const path = `exports/${Date.now()}_${safeName}`;
  const written = await Filesystem.writeFile({
    path,
    data: base64Data,
    directory: Directory.Cache,
    recursive: true,
  });
  await Share.share({
    title: safeName,
    url: written.uri,
    dialogTitle: `Save or share ${safeName}`,
  });
}

/**
 * Saves or shares a data URL (e.g., PNG badge/certificate) on web or native APK.
 */
export async function downloadDataUrlCrossPlatform(dataUrl: string, filename: string): Promise<void> {
  const safeName = sanitizeNativeFilename(filename);
  if (!isNativeAndroidApp()) {
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = safeName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    return;
  }
  const idx = dataUrl.indexOf(',');
  const base64Data = idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl;
  const path = `exports/${Date.now()}_${safeName}`;
  const written = await Filesystem.writeFile({
    path,
    data: base64Data,
    directory: Directory.Cache,
    recursive: true,
  });
  await Share.share({
    title: safeName,
    url: written.uri,
    dialogTitle: `Save or share ${safeName}`,
  });
}
