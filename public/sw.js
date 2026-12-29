const CACHE_NAME = 'crispr26-pwa-v7';
const STATIC_ASSETS = [
  '/',
  '/index.html',
  '/logo.jpg',
  '/manifest.webmanifest',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS)).catch(() => {})
  );
  // Activate immediately so website updates reach TWA/APK & PWA users without stale bundles
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // Never intercept Supabase, Apps Script, Google API, or Firebase Auth requests
  if (
    url.hostname.includes('supabase.co') ||
    url.hostname.includes('script.google.com') ||
    url.hostname.includes('googleapis.com') ||
    url.hostname.includes('firebaseapp.com') ||
    url.hostname.includes('firebaseio.com') ||
    url.hostname.includes('accounts.google.com') ||
    url.hostname.includes('gstatic.com')
  ) {
    return;
  }

  // Never cache-first SW, HTML shells, manifest, version.json, or Digital Asset Links
  if (
    url.pathname.startsWith('/.well-known/') ||
    url.pathname.endsWith('/sw.js') ||
    url.pathname.endsWith('/index.html') ||
    url.pathname.endsWith('/pass.html') ||
    url.pathname.endsWith('/manifest.webmanifest') ||
    url.pathname.endsWith('/version.json')
  ) {
    return;
  }

  // Network-first for HTML navigation, falling back to cached app shell when offline
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok && res.type === 'basic') {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put('/index.html', clone)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match('/index.html').then((m) => m || caches.match('./index.html')))
    );
    return;
  }

  if (url.origin === self.location.origin) {
    const isHashedBundle = url.pathname.includes('/assets/');
    // Stale-while-revalidate for non-hashed assets (payment QRs, logo, template)
    if (!isHashedBundle) {
      event.respondWith(
        caches.match(req).then((cached) => {
          const networkFetch = fetch(req)
            .then((res) => {
              const ct = (res.headers.get('content-type') || '').toLowerCase();
              if (res.ok && res.type === 'basic' && !ct.includes('text/html')) {
                const clone = res.clone();
                caches.open(CACHE_NAME).then((c) => c.put(req, clone)).catch(() => {});
              }
              return res;
            })
            .catch(() => cached);
          return cached || networkFetch;
        })
      );
      return;
    }

    // Cache-first for immutable hashed /assets/* bundles — refuse SPA HTML fallback responses
    event.respondWith(
      caches.match(req).then(
        (cached) =>
          cached ||
          fetch(req).then((res) => {
            const ct = (res.headers.get('content-type') || '').toLowerCase();
            if (res.ok && res.type === 'basic' && !ct.includes('text/html')) {
              const clone = res.clone();
              caches.open(CACHE_NAME).then((c) => c.put(req, clone)).catch(() => {});
            }
            return res;
          })
      )
    );
  }
});
