import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as BannerModule from '../pwa/banner';
import type * as PersistenceModule from '../pwa/persistence';

/**
 * Persistent storage (final spec §4, S5): asked at boot and on appinstalled; while it
 * is not granted, admin screens warn (never the guest screens), and 'Entendido' hides
 * the warning until the next install.
 */

vi.mock('../pwa/banner', () => ({
  showActionBanner: vi.fn(),
  hideBanner: vi.fn(),
  showBanner: vi.fn(),
  showNotice: vi.fn()
}));

type Handler = () => void;

describe('persistent storage warning', () => {
  const windowListeners = new Map<string, Handler>();
  let location: { hash: string };
  let storage: { persisted: ReturnType<typeof vi.fn>; persist: ReturnType<typeof vi.fn> };
  let banner: typeof BannerModule;
  let mod: typeof PersistenceModule;
  /** 'show' / 'hide' calls for the warning bar, in order. */
  let bar: string[];

  const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  const navigate = (hash: string) => {
    location.hash = hash;
    windowListeners.get('hashchange')?.();
  };
  const warning = () => vi.mocked(banner.showActionBanner).mock.calls.filter(([id]) => id === mod.PERSIST_BANNER_ID);

  beforeEach(async () => {
    vi.resetModules();
    windowListeners.clear();
    location = { hash: '#/' };
    storage = { persisted: vi.fn(async () => false), persist: vi.fn(async () => false) };
    vi.stubGlobal('navigator', { storage });
    vi.stubGlobal('window', {
      location,
      addEventListener: (type: string, handler: Handler) => windowListeners.set(type, handler),
      setInterval: vi.fn()
    });
    banner = await import('../pwa/banner');
    mod = await import('../pwa/persistence');
    bar = [];
    vi.mocked(banner.showActionBanner).mockClear();
    vi.mocked(banner.hideBanner).mockClear();
    vi.mocked(banner.showActionBanner).mockImplementation((id) => void (id === mod.PERSIST_BANNER_ID && bar.push('show')));
    vi.mocked(banner.hideBanner).mockImplementation((id) => void (id === mod.PERSIST_BANNER_ID && bar.push('hide')));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('asks for persistence at boot and warns on the dashboard when it is refused', async () => {
    mod.startPersistence();
    await flush();
    expect(storage.persist).toHaveBeenCalledTimes(1);
    expect(warning()).toHaveLength(1);
    expect(warning()[0]).toEqual([mod.PERSIST_BANNER_ID, mod.NOT_PERSISTENT_TEXT, expect.objectContaining({ label: 'Entendido' }), 'warn']);
    expect(bar.at(-1)).toBe('show');
  });

  it('never warns on the guest screens', async () => {
    location.hash = '#/evento';
    mod.startPersistence();
    await flush();
    expect(warning()).toHaveLength(0);
    navigate('#/historial');
    expect(bar.at(-1)).toBe('show');
    navigate('#/sesion');
    expect(bar.at(-1)).toBe('hide');
  });

  it('an app that already persists asks nothing and shows nothing', async () => {
    storage.persisted.mockResolvedValue(true);
    mod.startPersistence();
    await flush();
    expect(storage.persist).not.toHaveBeenCalled();
    expect(warning()).toHaveLength(0);
  });

  it('Entendido hides the warning until the app is installed, which asks again', async () => {
    mod.startPersistence();
    await flush();
    warning()[0][2].onClick();
    expect(bar.at(-1)).toBe('hide');
    navigate('#/configuracion');
    expect(bar.at(-1)).toBe('hide');
    storage.persist.mockResolvedValue(true);
    windowListeners.get('appinstalled')?.();
    await flush();
    expect(storage.persist).toHaveBeenCalledTimes(2);
    expect(warning()).toHaveLength(1);
    expect(bar.at(-1)).toBe('hide');
  });

  it('a browser without the Storage API shows no warning (unknown, not refused)', async () => {
    vi.stubGlobal('navigator', {});
    mod.startPersistence();
    await flush();
    await expect(mod.requestPersistence()).resolves.toBeNull();
    expect(warning()).toHaveLength(0);
  });
});
