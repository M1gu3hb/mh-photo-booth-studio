/**
 * Service worker — Stage 1 placeholder. It is emitted as /sw.js but not
 * registered yet; Stage 5 replaces it with the precache + offline shell.
 * Rule: no imports, so it builds to a standalone script.
 */
declare const self: ServiceWorkerGlobalScope;

self.addEventListener('message', (event: ExtendableMessageEvent) => {
  if (event.data === 'SKIP_WAITING') void self.skipWaiting();
});
