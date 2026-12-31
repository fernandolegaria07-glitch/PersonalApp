const CACHE_NAME = 'balancet-cache-v40';
const ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/styles.css',
  './css/utilidades.css',
  './vendor/sql-wasm.js',
  './vendor/sql-wasm.wasm',
  './js/app.js',
  './js/accounting.js',
  './js/finance-modules.js',
  './js/views-extra.js',
  './js/investments.js',
  './js/sqlite-db.js',
  './js/storage.js',
  './js/derived-cache.js',
  './js/expense-classifier.js',
  './js/expense-anomalies.js',
  './js/spending-forecast.js',
  './js/yield-accounts.js',
  './js/views-yield.js',
  './js/yield-compare.js',
  './js/security.js',
  './js/lock-screen.js',
  './js/views-security.js',
  './js/savings-goals.js',
  './js/views-goals.js',
  './js/yield-tax.js',
  './js/views-tax.js',
  './js/views-investments.js',
  './js/views-analysis.js',
  './js/financial-analysis.js',
  './js/financial-history.js',
  './js/pdf-text.js',
  './vendor/pdfjs/pdf.min.mjs',
  './vendor/pdfjs/pdf.worker.min.mjs',
  './icons/icon.svg',
  './icons/apple-touch-icon.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    // cache: 'reload' salta la caché HTTP del navegador: así no se mezclan módulos de la versión anterior
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS.map((url) => new Request(url, { cache: 'reload' }))))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);
  // No interceptar APIs externas (bolsa, cripto, tipo de cambio)
  if (url.origin !== self.location.origin) return;

  // Stale-while-revalidate para carga instantánea y actualización en segundo plano
  event.respondWith(
    caches.open(CACHE_NAME).then((cache) =>
      cache.match(event.request).then((cached) => {
        const networkFetch = fetch(event.request)
          .then((response) => {
            if (response && response.status === 200 && response.type === 'basic') {
              cache.put(event.request, response.clone());
            }
            return response;
          })
          .catch(() => cached);

        return cached || networkFetch;
      })
    )
  );
});
