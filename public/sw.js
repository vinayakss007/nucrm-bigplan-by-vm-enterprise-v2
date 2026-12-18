/**
 * NuCRM service worker.
 *
 * Policy (deliberately narrow):
 *   - Never cache API responses, RSC payloads or Next.js data requests.
 *   - Cache only immutable build assets (`/_next/static/`, content-hashed).
 *   - Navigations are network-first; offline falls back to /offline.
 *
 * The previous worker cached every GET response and answered cache-first with
 * a fixed `nucrm-v1` cache. After a deployment the cached HTML still pointed at
 * the old chunk hashes, so a refresh re-served the stale page and the app sat on
 * "Something went wrong" until the cache was cleared by hand. It also stored
 * authenticated pages and API JSON in shared Cache Storage, where another user
 * of the same browser profile could read them after logout.
 */
const CACHE_NAME = 'nucrm-v2';
const PRECACHE = ['/manifest.json', '/offline'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE)));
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

/** Requests this worker is allowed to touch at all. */
function isCacheable(request) {
  if (request.method !== 'GET') return false;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return false;
  // Tenant data and RSC payloads must always come from the network.
  if (url.pathname.startsWith('/api/')) return false;
  if (url.pathname.startsWith('/_next/data/')) return false;
  if (url.searchParams.has('_rsc')) return false;
  if ((request.headers.get('Accept') || '').includes('text/x-component')) return false;
  return true;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (!isCacheable(request)) return; // default network handling

  const url = new URL(request.url);

  // Immutable, content-hashed build assets: cache-first is safe.
  if (url.pathname.startsWith('/_next/static/')) {
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ||
          fetch(request).then((response) => {
            if (response && response.status === 200 && response.type === 'basic') {
              const clone = response.clone();
              void caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
            }
            return response;
          })
      )
    );
    return;
  }

  // Pages: network-first, so a new deployment is picked up on the next load.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(async () => (await caches.match(request)) || caches.match('/offline'))
    );
  }
});
