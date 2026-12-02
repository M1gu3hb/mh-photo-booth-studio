import { createWebApi } from './api/createWebApi';
import { webContext } from './context';
import { startRetryLoop } from './web/retryLoop';

/**
 * Installs the browser implementation of the preload bridge. main.tsx imports
 * this module before '@renderer/main', so ES module evaluation order guarantees
 * window.photoBooth exists before the renderer's App renders. It is locked
 * (non-writable, non-configurable) exactly like the contextBridge object.
 */
Object.defineProperty(window, 'photoBooth', {
  value: createWebApi(),
  writable: false,
  configurable: false,
  enumerable: true
});

// Boot tasks start without blocking the first render. Opening IndexedDB (and seeding
// it on first run) begins now; every API method awaits the same promise, and a
// failure reaches the screens as the STORAGE_UNAVAILABLE Result.
void webContext().catch(() => undefined);

// The upload queue drains from the operator window only, never from the #/publico popup.
if (!window.location.hash.startsWith('#/publico')) {
  startRetryLoop({ runner: () => webContext().then((ctx) => ctx.webRetry) });
}
