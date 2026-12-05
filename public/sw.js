// Minimal installability Service Worker for Broker Assistant PWAs.
// Strictly NO caching of authenticated broker pages, mediator portal pages,
// referral records, or API responses. Every request goes directly to the network.

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', () => {
  // Intentionally do not intercept or cache any requests so both Broker
  // and Mediator PWAs always retrieve fresh live data from the server.
});
