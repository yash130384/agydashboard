/* DragonHouse Smart Home Mobile PWA Service Worker */
const CACHE_NAME = 'dragonhouse-mobile-v1';
const PRECACHE_URLS = [
  '/static/chart.umd.min.js',
  '/static/icons/mobile-icon-192.png',
  '/static/icons/mobile-icon-512.png',
  '/static/icons/apple-touch-icon-180.png',
];

const OFFLINE_HTML = `<!DOCTYPE html>
<html lang="de">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
  <meta name="theme-color" content="#0b1220">
  <title>DragonHouse — Offline</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100dvh;
      display: grid;
      place-items: center;
      background: #080d16;
      color: #f1f5f9;
      font-family: system-ui, -apple-system, sans-serif;
      padding: 1.5rem;
    }
    .card {
      max-width: 360px;
      width: 100%;
      background: #101828;
      border: 1px solid rgba(148, 163, 184, 0.22);
      border-radius: 20px;
      padding: 1.75rem 1.5rem;
      text-align: center;
      box-shadow: 0 20px 50px rgba(0,0,0,0.45);
    }
    .icon { font-size: 2.5rem; margin-bottom: 0.75rem; }
    h1 { font-size: 1.25rem; margin: 0 0 0.5rem; color: #f59e0b; }
    p { font-size: 0.92rem; line-height: 1.5; color: #94a3b8; margin: 0 0 1.25rem; }
    button {
      min-height: 46px;
      padding: 0 1.4rem;
      border: none;
      border-radius: 12px;
      background: #f59e0b;
      color: #080d16;
      font-weight: 700;
      font-size: 0.95rem;
      cursor: pointer;
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="icon">📡</div>
    <h1>Keine Verbindung</h1>
    <p>DragonHouse konnte aktuell nicht erreicht werden. Sobald wieder Netz besteht, kannst du die Etagenpläne neu laden.</p>
    <button onclick="location.reload()">Neu laden</button>
  </div>
</body>
</html>`;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS).catch(() => {}))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((k) => k.startsWith('dragonhouse-mobile-') && k !== CACHE_NAME)
          .map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch (_) {
    return;
  }
  if (url.origin !== self.location.origin) return;

  // API & Login: niemals cachen
  if (url.pathname.startsWith('/api/')) {
    event.respondWith(
      fetch(req).catch(() => new Response(
        JSON.stringify({ ok: false, offline: true, error: 'Offline — Server nicht erreichbar.' }),
        { status: 503, headers: { 'Content-Type': 'application/json' } }
      ))
    );
    return;
  }
  if (url.pathname.startsWith('/login')) {
    return;
  }

  // Navigation requests: network-first, nur gültiges /mobile Dokument cachen
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((resp) => {
          if (resp && resp.ok && !resp.redirected && resp.url.includes('/mobile')) {
            const copy = resp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('/mobile', copy)).catch(() => {});
          }
          return resp;
        })
        .catch(() => caches.match('/mobile').then((cached) => (
          cached || new Response(OFFLINE_HTML, {
            status: 503,
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          })
        )))
    );
    return;
  }

  // Static assets: stale-while-revalidate
  if (url.pathname.startsWith('/static/')) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) => cache.match(req).then((cached) => {
        const networkPromise = fetch(req).then((resp) => {
          if (resp && resp.ok) {
            cache.put(req, resp.clone()).catch(() => {});
          }
          return resp;
        }).catch(() => cached);
        return cached || networkPromise;
      }))
    );
  }
});
