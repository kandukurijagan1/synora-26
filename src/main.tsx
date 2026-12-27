import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';

import { isNativeAndroidApp } from './utils/nativeApp';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

// Register lightweight PWA Service Worker on web only (APK already bundles all assets locally)
if (import.meta.env.PROD && 'serviceWorker' in navigator && !isNativeAndroidApp()) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}
