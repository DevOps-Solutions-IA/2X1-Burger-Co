const RETIRED_WAITER_CACHE = 'inventory-fastfood-waiter-v2';

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.delete(RETIRED_WAITER_CACHE).then(() => self.clients.claim()));
});

// No fetch handler: waiter requests always use the browser's normal network path.
