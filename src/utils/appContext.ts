import { isNativeAndroidApp } from './nativeApp';

export type AppShellMode = 'twa' | 'capacitor' | 'pwa' | 'web';

const APP_SHELL_SESSION_KEY = 'synora_app_shell_mode_v1';
export const TWA_PACKAGE_REFERRER = 'android-app://com.simats.crispr26';

/**
 * Presentation-ONLY detection of application mode (TWA, Capacitor APK, or installed PWA).
 *
 * SECURITY INVARIANT: Never use this function for authentication, role checks,
 * RLS, or authorization decisions. It strictly controls mobile app chrome
 * (header, bottom nav, splash, hiding website-only download prompts/footer).
 */
export function getAppMode(): AppShellMode {
  if (isNativeAndroidApp()) return 'capacitor';
  if (typeof window === 'undefined') return 'web';

  try {
    const ref = String(document.referrer || '').toLowerCase();
    if (ref.startsWith(TWA_PACKAGE_REFERRER)) {
      sessionStorage.setItem(APP_SHELL_SESSION_KEY, 'twa');
      return 'twa';
    }

    const params = new URLSearchParams(window.location.search);
    const appParam = (params.get('app') || '').toLowerCase();
    const sourceParam = (params.get('source') || '').toLowerCase();
    if (sourceParam === 'twa') {
      sessionStorage.setItem(APP_SHELL_SESSION_KEY, 'twa');
      return 'twa';
    }
    if (appParam === '1' || appParam === 'true') {
      const existing = sessionStorage.getItem(APP_SHELL_SESSION_KEY);
      const resolved: AppShellMode = existing === 'twa' ? 'twa' : 'pwa';
      sessionStorage.setItem(APP_SHELL_SESSION_KEY, resolved);
      return resolved;
    }

    const standalone =
      window.matchMedia?.('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    if (standalone) {
      const existing = sessionStorage.getItem(APP_SHELL_SESSION_KEY);
      if (existing === 'twa') return 'twa';
      sessionStorage.setItem(APP_SHELL_SESSION_KEY, 'pwa');
      return 'pwa';
    }

    const persisted = sessionStorage.getItem(APP_SHELL_SESSION_KEY);
    if (persisted === 'twa' || persisted === 'pwa') return persisted;
  } catch {
    // Ignore storage/matchMedia access errors in restricted browsers
  }

  return 'web';
}

export function isAppShellMode(): boolean {
  return getAppMode() !== 'web';
}
