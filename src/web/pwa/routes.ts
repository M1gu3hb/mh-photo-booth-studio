/**
 * Which screens may show browser-shell UI (update banner, storage warning, status
 * pill). Never the guest-facing or capture screens (final spec §10): event mode,
 * session, public screen, dual mode and videos.
 */
const GUEST_ROUTES: readonly string[] = ['/evento', '/sesion', '/publico', '/doble', '/videos'];

/**
 * React Router's HashRouter navigates with history.pushState, which fires no
 * 'hashchange', so the hash is also polled this often.
 */
const ROUTE_POLL_MS = 250;

/** '#/configuracion?x' → '/configuracion'; '' or '#' → '/'. */
export function routeOf(hash: string): string {
  const path = hash.replace(/^#/, '').split(/[?#]/)[0];
  return path.startsWith('/') ? path : `/${path}`;
}

export function isAdminRoute(hash: string): boolean {
  const path = routeOf(hash);
  return !GUEST_ROUTES.some((route) => path === route || path.startsWith(`${route}/`));
}

export function isPublicRoute(hash: string): boolean {
  const path = routeOf(hash);
  return path === '/publico' || path.startsWith('/publico/');
}

const listeners = new Set<(isAdmin: boolean) => void>();
let lastHash: string | null = null;

function checkRoute(): void {
  const hash = window.location.hash;
  if (hash === lastHash) return;
  lastHash = hash;
  const admin = isAdminRoute(hash);
  for (const listener of listeners) listener(admin);
}

/** Calls `listener` with the admin flag now and on every route change; returns the unsubscribe. */
export function watchAdminRoute(listener: (isAdmin: boolean) => void): () => void {
  if (listeners.size === 0 && lastHash === null) {
    lastHash = window.location.hash;
    window.addEventListener('hashchange', checkRoute);
    window.addEventListener('popstate', checkRoute);
    window.setInterval(checkRoute, ROUTE_POLL_MS);
  }
  listeners.add(listener);
  listener(isAdminRoute(window.location.hash));
  return () => void listeners.delete(listener);
}
