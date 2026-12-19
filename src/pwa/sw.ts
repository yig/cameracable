/**
 * Service worker: makes the app installable and usable offline. The build
 * (see `precachePlugin` in vite.config.ts) replaces PRECACHE_MANIFEST with
 * the list of every file in the build, so the first visit caches the whole
 * app, and a new build (new hashed file names) installs a new cache.
 */
const PRECACHE: string[] = JSON.parse('PRECACHE_MANIFEST');
const VERSION = 'PRECACHE_VERSION';
const CACHE = `cameracable-${VERSION}`;

const sw = self as unknown as ServiceWorkerGlobalScope;

sw.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => sw.skipWaiting()),
  );
});

sw.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith('cameracable-') && k !== CACHE)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => sw.clients.claim()),
  );
});

sw.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== sw.location.origin) return;
  if (req.mode === 'navigate') {
    // The page itself: fresh when online, so updates arrive; cached offline.
    event.respondWith(
      fetch(req).catch(async () => {
        const cache = await caches.open(CACHE);
        const opts = { ignoreVary: true, ignoreSearch: true };
        return (
          (await cache.match(req, opts)) ??
          (await cache.match('index.html', opts)) ??
          Response.error()
        );
      }),
    );
    return;
  }
  // Hashed assets never change, so the cache wins. Module scripts are CORS
  // requests with an Origin header, so a `Vary: Origin` reply would not match.
  // Text recognition files are not precached (they are large and optional);
  // keep them once fetched so recognition works offline after first use.
  const keep = new URL(req.url).pathname.includes('/ocr/');
  event.respondWith(
    caches.match(req, { ignoreVary: true }).then(
      (hit) =>
        hit ??
        fetch(req).then(async (res) => {
          if (keep && res.ok) await (await caches.open(CACHE)).put(req, res.clone());
          return res;
        }),
    ),
  );
});
