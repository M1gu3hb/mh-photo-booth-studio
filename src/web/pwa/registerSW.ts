import { hideBanner, showActionBanner } from './banner';
import { isPublicRoute, watchAdminRoute } from './routes';

export const UPDATE_BANNER_ID = 'pbs-update';
export const UPDATE_TEXT = 'Hay una versión nueva —';
export const UPDATE_ACTION = 'Actualizar';
/** An installed app can stay open for days: look for a new version this often (and when shown). */
const UPDATE_CHECK_MS = 30 * 60_000;

/**
 * Registers /sw.js (production builds only; the dev server has no worker) and offers
 * updates (final spec §10): when a new worker is installed and waiting, admin screens
 * show 'Hay una versión nueva — Actualizar'; event, session, public, dual and video
 * screens never do. Accepting posts SKIP_WAITING and reloads once the new worker has
 * taken control. Nothing ever reloads on its own.
 */
export function registerServiceWorker(): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  const sw = navigator.serviceWorker;
  let waiting: ServiceWorker | null = null;
  let accepted = false;
  let admin = true;

  const accept = (): void => {
    accepted = true;
    // Another window already switched to the new version: this one only needs the reload.
    if (!waiting || waiting.state === 'activated' || waiting.state === 'redundant') window.location.reload();
    else waiting.postMessage('SKIP_WAITING');
  };
  const render = (): void => {
    if (waiting && admin) showActionBanner(UPDATE_BANNER_ID, UPDATE_TEXT, { label: UPDATE_ACTION, onClick: accept });
    else hideBanner(UPDATE_BANNER_ID);
  };

  // A page that already had a worker at boot is running the old build when a new one
  // takes over; the very first install's clients.claim() is not an update.
  const hadController = sw.controller !== null;
  sw.addEventListener('controllerchange', () => {
    // The operator accepted here; or this is the public popup, which never offers the
    // update itself and must not keep running the old build (its old chunks are gone
    // from the cache). Its state comes back through the hello → last-state replay.
    if (accepted || (hadController && isPublicRoute(window.location.hash))) window.location.reload();
  });

  const track = (registration: ServiceWorkerRegistration): void => {
    // Only an update: the very first install (no controller yet) is not "a new version".
    const offer = (): void => {
      if (!registration.waiting || !sw.controller) return;
      waiting = registration.waiting;
      render();
    };
    offer();
    registration.addEventListener('updatefound', () => {
      const installing = registration.installing;
      installing?.addEventListener('statechange', () => {
        if (installing.state === 'installed') offer();
      });
    });
    const check = (): void => {
      if (navigator.onLine) registration.update().catch(() => undefined);
    };
    window.setInterval(check, UPDATE_CHECK_MS);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') check();
    });
  };

  watchAdminRoute((isAdmin) => {
    admin = isAdmin;
    render();
  });
  sw.register('/sw.js', { scope: '/', updateViaCache: 'none' }).then(track, () => undefined);
}
