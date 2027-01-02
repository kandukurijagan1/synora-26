import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';

import { isNativeAndroidApp } from './utils/nativeApp';
import { scrubInjectedPrivilegedStorageKeys } from './utils/securityGuard';

scrubInjectedPrivilegedStorageKeys();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

// Register Service Worker on web, PWA, and Trusted Web Activity (TWA).
// Automatically checks for live website updates on launch and tab foreground so
// TWA/Android users never get stuck on stale deploys without needing a new APK.
if (import.meta.env.PROD && 'serviceWorker' in navigator && !isNativeAndroidApp()) {
  window.addEventListener('load', () => {
    let hadController = Boolean(navigator.serviceWorker.controller);
    let updateNotified = false;
    const notifyUpdate = (reg?: ServiceWorkerRegistration) => {
      if (updateNotified) return;
      updateNotified = true;
      window.dispatchEvent(
        new CustomEvent('synora-web-update-available', {
          detail: { registration: reg || null },
        })
      );
    };

    navigator.serviceWorker
      .register('./sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        if (reg.waiting && hadController) {
          notifyUpdate(reg);
        }
        reg.addEventListener('updatefound', () => {
          const worker = reg.installing;
          if (!worker) return;
          worker.addEventListener('statechange', () => {
            if (worker.state === 'installed' && navigator.serviceWorker.controller) {
              notifyUpdate(reg);
            }
          });
        });

        let lastCheckAt = Date.now();
        document.addEventListener('visibilitychange', () => {
          if (document.hidden) return;
          const now = Date.now();
          if (now - lastCheckAt < 5 * 60 * 1000) return;
          lastCheckAt = now;
          void reg.update().catch(() => {});
        });
      })
      .catch(() => {});

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController) {
        notifyUpdate();
      }
      hadController = true;
    });
  });
}
