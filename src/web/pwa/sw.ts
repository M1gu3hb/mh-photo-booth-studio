/**
 * Service worker of the installable PWA (final spec §10). Rule: no imports, so it
 * builds to a standalone /sw.js. pwaPlugin prepends the placeholder value
 * `self.__PBS_PRECACHE__ = {buildId, files}` at build time.
 *
 * - install: precache every listed file into pbs-<BUILD_ID>.
 * - activate: drop the other pbs-* caches, then take control of open pages.
 * - same-origin GET navigations: the cached /index.html (the app opens offline).
 * - hashed /assets/*: cache-first; other precached files: cache, then network.
 * - /api/* and every cross-origin request (Blob uploads): untouched, never cached.
 * - a new version waits until the page posts 'SKIP_WAITING' (the update banner).
 */
interface PrecacheManifest {
  buildId: string;
  files: string[];
}

declare const self: ServiceWorkerGlobalScope & { __PBS_PRECACHE__?: PrecacheManifest };

const MANIFEST: PrecacheManifest = self.__PBS_PRECACHE__ ?? { buildId: 'dev', files: [] };
const CACHE = `pbs-${MANIFEST.buildId}`;
const SHELL = '/index.html';
const absolute = (path: string): string => new URL(path, self.location.origin).href;
/**
 * Same-origin build files never vary by request headers, but a server may still send
 * 'Vary: Origin' (vite preview does): a module script or stylesheet request carries
 * an Origin the precache request did not, and would miss the cache offline.
 */
const MATCH: CacheQueryOptions = { ignoreVary: true };

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      // 'reload' skips the HTTP cache, so a precache never stores a stale copy.
      .then((cache) => cache.addAll(MANIFEST.files.map((path) => new Request(absolute(path), { cache: 'reload' }))))
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith('pbs-') && key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') void self.skipWaiting();
});

/** A redirected response cannot answer a navigation; copy it into a plain one. */
function plain(response: Response): Response {
  if (!response.redirected) return response;
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

async function shell(request: Request): Promise<Response> {
  const cached = await (await caches.open(CACHE)).match(absolute(SHELL), MATCH);
  return cached ? plain(cached) : fetch(request);
}

async function cacheFirst(request: Request, keepMiss: boolean): Promise<Response> {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request, MATCH);
  if (hit) return hit;
  const response = await fetch(request);
  if (keepMiss && response.ok) await cache.put(request, response.clone());
  return response;
}

const isApi = (path: string): boolean => path === '/api' || path.startsWith('/api/');

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || isApi(url.pathname)) return;
  if (request.mode === 'navigate') {
    event.respondWith(shell(request));
  } else if (url.pathname.startsWith('/assets/')) {
    event.respondWith(cacheFirst(request, true));
  } else if (MANIFEST.files.includes(url.pathname)) {
    event.respondWith(cacheFirst(request, false));
  }
});
