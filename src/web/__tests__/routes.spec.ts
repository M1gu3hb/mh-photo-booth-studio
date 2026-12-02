import { afterEach, describe, expect, it, vi } from 'vitest';
import { isAdminRoute, isPublicRoute, routeOf } from '../pwa/routes';

/** Browser-shell UI only on admin screens, never on guest or capture screens (final spec §10). */
describe('routes', () => {
  it.each(['', '#', '#/', '#/eventos', '#/configuracion', '#/diagnostico', '#/impresion?x=1', '#/sesiones-viejas'])(
    '%s is an admin route',
    (hash) => expect(isAdminRoute(hash)).toBe(true)
  );

  it.each(['#/evento', '#/sesion', '#/publico', '#/doble', '#/videos', '#/evento?modo=1', '#/publico/'])(
    '%s is a guest or capture route',
    (hash) => expect(isAdminRoute(hash)).toBe(false)
  );

  it('recognises the public screen', () => {
    expect(isPublicRoute('#/publico')).toBe(true);
    expect(isPublicRoute('#/publicos')).toBe(false);
    expect(routeOf('#/web?tab=1')).toBe('/web');
  });
});

describe('watchAdminRoute', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('notices a HashRouter navigation, which uses pushState and fires no hashchange', async () => {
    vi.useFakeTimers();
    const location = { hash: '#/' };
    vi.stubGlobal('window', {
      location,
      addEventListener: () => undefined,
      setInterval: (fn: () => void, ms: number) => setInterval(fn, ms)
    });
    vi.resetModules();
    const { watchAdminRoute } = await import('../pwa/routes');
    const seen: boolean[] = [];
    watchAdminRoute((admin) => seen.push(admin));
    location.hash = '#/evento'; // what history.pushState does to the URL
    vi.advanceTimersByTime(300);
    location.hash = '#/configuracion';
    vi.advanceTimersByTime(300);
    expect(seen).toEqual([true, false, true]);
  });
});
