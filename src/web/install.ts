import './styles/web.css';
import { createWebApi } from './api/createWebApi';
import { webContext } from './context';
import { showGestureHints } from './display/gestureHint';
import { claimOperatorWindow } from './display/operatorLock';
import { refreshPlacement } from './display/publicWindow';
import { startPublicScreen } from './display/publicScreen';
import { keepScreenAwake } from './display/wakeLock';
import { liveChannel } from './live/channel';
import { startPersistence } from './pwa/persistence';
import { registerServiceWorker } from './pwa/registerSW';
import { isPublicRoute } from './pwa/routes';
import { startStatusPill } from './pwa/statusPill';
import { pendingUploadCount } from './web/pendingUploads';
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
registerServiceWorker();

async function freeBytes(): Promise<number | null> {
  const estimate = await navigator.storage.estimate();
  return estimate.quota === undefined ? null : Math.max(0, estimate.quota - (estimate.usage ?? 0));
}

if (isPublicRoute(window.location.hash)) {
  // The guest-facing popup: live link + fullscreen overlay only.
  startPublicScreen();
} else {
  // One operator window drives the guests; a second one (the app opened twice) warns and stays out of the live link.
  claimOperatorWindow();
  // The operator window: the upload queue drains here, never from the #/publico popup.
  startRetryLoop({ runner: () => webContext().then((ctx) => ctx.webRetry) });
  startPersistence();
  keepScreenAwake();
  showGestureHints();
  startStatusPill({ pending: () => webContext().then((ctx) => pendingUploadCount(ctx.db)), freeBytes });
  // After an F5 the popup reference is gone: find a public screen that is still open.
  liveChannel().pingPublic();
  void refreshPlacement();
}
