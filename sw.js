// Keeps the app itself opening without a signal. Areas saved for offline use are kept separately, by js/offline.js.
const CACHE = 'route-shell-21';
const SHELL = ['./', 'index.html', 'css/app.css', 'js/app.js', 'js/nav.js', 'js/services.js', 'js/map-style.js', 'js/traffic.js', 'js/reports.js', 'js/live.js', 'js/flights.js', 'js/transit.js', 'js/cameras.js', 'js/parking.js', 'js/plans.js', 'js/airlines.json', 'js/icons.js', 'js/offline.js', 'js/offline-store.js', 'js/offline-worker.js', 'js/offline-tiles.js', 'js/offline-graph.js', 'vendor/maplibre-gl.mjs', 'vendor/maplibre-gl-worker.mjs', 'vendor/maplibre-gl.css', 'manifest.webmanifest', 'icons/icon-192.png'];

self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('route-shell-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin || new URL(e.request.url).pathname.includes('/api/')) return;
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return r;
  }).catch(async () => (await caches.match(e.request, { ignoreSearch: true })) || Response.error()));
});
