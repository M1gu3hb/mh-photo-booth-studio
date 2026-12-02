import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as BannerModule from '../pwa/banner';
import type * as RegisterModule from '../pwa/registerSW';

/**
 * The update offer (final spec §10, S5 acceptance #3) against a fake service worker
 * container: the banner shows only for a real update (a waiting worker while a worker
 * already controls the page), only on admin screens; accepting posts SKIP_WAITING and
 * reloads once the new worker took control. Nothing ever reloads on its own, except
 * the public popup, which follows an update the operator accepted elsewhere.
 */

vi.mock('../pwa/banner', () => ({
  showActionBanner: vi.fn(),
  hideBanner: vi.fn(),
  showBanner: vi.fn(),
  showNotice: vi.fn()
}));

type Handler = () => void;

class FakeWorker {
  state = 'installed';
  postMessage = vi.fn();
  private readonly handlers = new Map<string, Handler>();
  addEventListener(type: string, handler: Handler) {
    this.handlers.set(type, handler);
  }
  become(state: string) {
    this.state = state;
    this.handlers.get('statechange')?.();
  }
}

describe('service worker registration and the update banner', () => {
  const windowListeners = new Map<string, Handler>();
  const swListeners = new Map<string, Handler>();
  const regListeners = new Map<string, Handler>();
  let location: { hash: string; reload: ReturnType<typeof vi.fn> };
  let registration: { waiting: FakeWorker | null; installing: FakeWorker | null; update: ReturnType<typeof vi.fn>; addEventListener: (type: string, handler: Handler) => void };
  let container: { controller: object | null; register: ReturnType<typeof vi.fn>; addEventListener: (type: string, handler: Handler) => void };
  let banner: typeof BannerModule;
  let mod: typeof RegisterModule;

  const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  const navigate = (hash: string) => {
    location.hash = hash;
    windowListeners.get('hashchange')?.();
  };
  /** 'show' / 'hide' calls for the update bar, in order. */
  let bar: string[];
  const shown = () => vi.mocked(banner.showActionBanner).mock.calls.filter(([id]) => id === mod.UPDATE_BANNER_ID);
  const lastUpdateCall = () => bar.at(-1) ?? 'none';
  const accept = () => {
    const action = shown().at(-1)?.[2];
    if (!action) throw new Error('no update banner');
    action.onClick();
  };

  async function boot(hash: string, controlled: boolean, waiting: FakeWorker | null = null) {
    location.hash = hash;
    container.controller = controlled ? {} : null;
    registration.waiting = waiting;
    mod.registerServiceWorker();
    await flush();
  }

  beforeEach(async () => {
    vi.resetModules();
    windowListeners.clear();
    swListeners.clear();
    regListeners.clear();
    location = { hash: '#/', reload: vi.fn() };
    registration = {
      waiting: null,
      installing: null,
      update: vi.fn(async () => undefined),
      addEventListener: (type, handler) => regListeners.set(type, handler)
    };
    container = {
      controller: null,
      register: vi.fn(async () => registration),
      addEventListener: (type, handler) => swListeners.set(type, handler)
    };
    vi.stubEnv('PROD', true);
    vi.stubGlobal('navigator', { serviceWorker: container, onLine: true });
    vi.stubGlobal('window', {
      location,
      addEventListener: (type: string, handler: Handler) => windowListeners.set(type, handler),
      setInterval: vi.fn()
    });
    vi.stubGlobal('document', { addEventListener: vi.fn(), visibilityState: 'visible' });
    banner = await import('../pwa/banner');
    mod = await import('../pwa/registerSW');
    bar = [];
    vi.mocked(banner.showActionBanner).mockClear();
    vi.mocked(banner.hideBanner).mockClear();
    vi.mocked(banner.showActionBanner).mockImplementation((id) => void (id === mod.UPDATE_BANNER_ID && bar.push('show')));
    vi.mocked(banner.hideBanner).mockImplementation((id) => void (id === mod.UPDATE_BANNER_ID && bar.push('hide')));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('registers /sw.js for the whole app, bypassing the HTTP cache', async () => {
    await boot('#/', false);
    expect(container.register).toHaveBeenCalledWith('/sw.js', { scope: '/', updateViaCache: 'none' });
  });

  it('the dev server has no worker: nothing is registered', async () => {
    vi.stubEnv('PROD', false);
    await boot('#/', false);
    expect(container.register).not.toHaveBeenCalled();
  });

  it('the first install is not "a new version": no banner and its clients.claim() reloads nothing', async () => {
    await boot('#/', false, new FakeWorker());
    expect(shown()).toHaveLength(0);
    container.controller = {};
    swListeners.get('controllerchange')?.();
    expect(location.reload).not.toHaveBeenCalled();
  });

  it('a waiting worker while one controls the page shows the banner on the dashboard', async () => {
    await boot('#/', true, new FakeWorker());
    expect(shown()).toHaveLength(1);
    expect(shown()[0]).toEqual([mod.UPDATE_BANNER_ID, mod.UPDATE_TEXT, expect.objectContaining({ label: mod.UPDATE_ACTION })]);
    expect(lastUpdateCall()).toBe('show');
  });

  it('never on guest screens: hidden on #/evento and #/sesion, back on an admin screen', async () => {
    await boot('#/evento', true, new FakeWorker());
    expect(shown()).toHaveLength(0);
    navigate('#/configuracion');
    expect(lastUpdateCall()).toBe('show');
    navigate('#/sesion');
    expect(lastUpdateCall()).toBe('hide');
    navigate('#/publico');
    expect(lastUpdateCall()).toBe('hide');
  });

  it('a version found while the app runs is offered once it is installed', async () => {
    await boot('#/', true);
    expect(shown()).toHaveLength(0);
    const next = new FakeWorker();
    next.state = 'installing';
    registration.installing = next;
    regListeners.get('updatefound')?.();
    registration.waiting = next;
    next.become('installed');
    expect(shown()).toHaveLength(1);
  });

  it('Actualizar posts SKIP_WAITING and reloads only after the new worker took control', async () => {
    const waiting = new FakeWorker();
    await boot('#/', true, waiting);
    accept();
    expect(waiting.postMessage).toHaveBeenCalledWith('SKIP_WAITING');
    expect(location.reload).not.toHaveBeenCalled();
    swListeners.get('controllerchange')?.();
    expect(location.reload).toHaveBeenCalledTimes(1);
  });

  it('an operator window that did not accept never reloads when the worker changes', async () => {
    await boot('#/', true, new FakeWorker());
    swListeners.get('controllerchange')?.();
    expect(location.reload).not.toHaveBeenCalled();
  });

  it('when another window already switched to the new version, Actualizar only reloads', async () => {
    const waiting = new FakeWorker();
    await boot('#/', true, waiting);
    waiting.state = 'activated';
    accept();
    expect(waiting.postMessage).not.toHaveBeenCalled();
    expect(location.reload).toHaveBeenCalledTimes(1);
  });

  it('the public popup follows an update accepted in the operator window (no old build left running)', async () => {
    await boot('#/publico', true);
    swListeners.get('controllerchange')?.();
    expect(location.reload).toHaveBeenCalledTimes(1);
  });

  it('a public popup opened before the first install finished does not reload on its claim', async () => {
    await boot('#/publico', false);
    container.controller = {};
    swListeners.get('controllerchange')?.();
    expect(location.reload).not.toHaveBeenCalled();
  });
});
