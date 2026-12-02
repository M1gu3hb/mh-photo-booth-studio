import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as publicWindow from '../display/publicWindow';
import { pickPlacement, publicFeatures } from '../display/publicWindow';

/**
 * display.openPublic / closePublic / isPublicOpen (final spec §9) against a fake
 * window: the popup opens at once inside a click, waits for the next tap without
 * one, is kept for focus/close, and lands on the second screen when known.
 */

describe('popup placement', () => {
  it('uses the first non-primary screen, like the desktop external display', () => {
    const screens = [
      { isPrimary: true, availLeft: 0, availTop: 0 },
      { isPrimary: false, availLeft: 1920, availTop: 40 }
    ];
    expect(pickPlacement(screens)).toEqual({ left: 1920, top: 40 });
    expect(pickPlacement([screens[0]])).toBeNull();
  });

  it('builds the window features', () => {
    expect(publicFeatures(null)).toBe('popup,width=1280,height=720');
    expect(publicFeatures({ left: 1920.4, top: 0 })).toBe('popup,width=1280,height=720,left=1920,top=0');
  });
});

type Module = typeof publicWindow;

describe('public window', () => {
  const activation = { isActive: true };
  const inputs = new Map<string, () => void>();
  let opened: Array<{ url: string; name: string; features: string; win: { closed: boolean; close: () => void; focus: () => void; moveTo: () => void } }>;
  let posted: unknown[];
  let channels: Array<{ onmessage: ((event: { data: unknown }) => void) | null }>;
  let mod: Module;

  beforeEach(async () => {
    vi.resetModules();
    opened = [];
    posted = [];
    channels = [];
    inputs.clear();
    activation.isActive = true;
    vi.stubGlobal('navigator', {
      userActivation: activation,
      permissions: { query: async () => ({ state: 'denied' }) }
    });
    vi.stubGlobal('window', {
      open: (url: string, name: string, features: string) => {
        const win = { closed: false, close: vi.fn(() => (win.closed = true)), focus: vi.fn(), moveTo: vi.fn() };
        opened.push({ url, name, features, win });
        return win;
      },
      addEventListener: (type: string, handler: () => void) => inputs.set(type, handler),
      removeEventListener: (type: string) => inputs.delete(type)
    });
    // Records what the live channel posts (close requests).
    vi.stubGlobal(
      'BroadcastChannel',
      class {
        onmessage: ((event: { data: unknown }) => void) | null = null;
        constructor() {
          channels.push(this);
        }
        postMessage(message: unknown) {
          posted.push(message);
        }
        close() {}
      }
    );
    mod = await import('../display/publicWindow');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('opens the popup at once inside a click and keeps it', async () => {
    await expect(mod.openPublic()).resolves.toBe(true);
    expect(opened.map(({ url, name, features }) => [url, name, features])).toEqual([
      ['/#/publico', 'pbs-publico', 'popup,width=1280,height=720']
    ]);
    expect(mod.isPublicOpen()).toBe(true);
    await expect(mod.openPublic()).resolves.toBe(true);
    expect(opened).toHaveLength(1);
    expect(opened[0].win.focus).toHaveBeenCalled();
  });

  it('without activation waits for the next tap', async () => {
    activation.isActive = false;
    const result = mod.openPublic();
    await Promise.resolve();
    expect(opened).toHaveLength(0);
    activation.isActive = true;
    inputs.get('pointerdown')?.();
    await expect(result).resolves.toBe(true);
    expect(opened).toHaveLength(1);
  });

  it('a close before the tap cancels the pending open', async () => {
    activation.isActive = false;
    const result = mod.openPublic();
    mod.closePublic();
    activation.isActive = true;
    inputs.get('pointerdown')?.();
    await expect(result).resolves.toBe(false);
    expect(opened).toHaveLength(0);
  });

  it('after an F5, a public screen that answered the ping counts as open: no second popup', async () => {
    mod.isPublicOpen(); // creates this window's live channel
    channels[0].onmessage?.({ data: { type: 'hello' } });
    await expect(mod.openPublic()).resolves.toBe(true);
    expect(opened).toHaveLength(0);
    expect(mod.isPublicOpen()).toBe(true);
  });

  it('a public screen that answers while the open waits for a tap withdraws that open', async () => {
    activation.isActive = false;
    const result = mod.openPublic();
    channels[0].onmessage?.({ data: { type: 'hello' } });
    await expect(result).resolves.toBe(true);
    expect(opened).toHaveLength(0);
    expect(inputs.size).toBe(0); // no longer waiting for a tap
  });

  it('closePublic closes the popup and asks any other public screen to close', async () => {
    await mod.openPublic();
    expect(mod.closePublic()).toBe(false);
    expect(opened[0].win.close).toHaveBeenCalled();
    expect(mod.isPublicOpen()).toBe(false);
    expect(posted).toContainEqual({ type: 'close' });
  });

  it('a popup that died without "bye" (crashed, then closed) never blocks the next open', async () => {
    await mod.openPublic();
    channels[0].onmessage?.({ data: { type: 'hello' } }); // the popup announced itself
    opened[0].win.closed = true; // its renderer crashed and the operator closed it: no 'bye'
    expect(mod.isPublicOpen()).toBe(false);
    await expect(mod.openPublic()).resolves.toBe(true);
    expect(opened).toHaveLength(2);
  });

  it('closePublic forgets a public screen kept from before an F5, even if its "bye" never comes', async () => {
    mod.isPublicOpen(); // creates this window's live channel
    channels[0].onmessage?.({ data: { type: 'hello' } });
    await expect(mod.openPublic()).resolves.toBe(true);
    expect(opened).toHaveLength(0);
    mod.closePublic();
    expect(mod.isPublicOpen()).toBe(false);
    await expect(mod.openPublic()).resolves.toBe(true);
    expect(opened).toHaveLength(1);
  });

  it('reads the screens once per page with one listener, and follows a TV plugged in later', async () => {
    const screens = [{ isPrimary: true, availLeft: 0, availTop: 0 }];
    let onScreensChange: () => void = () => undefined;
    const addEventListener = vi.fn((_type: string, handler: () => void) => (onScreensChange = handler));
    const getScreenDetails = vi.fn(async () => ({ screens, addEventListener }));
    vi.stubGlobal('navigator', { userActivation: activation, permissions: { query: async () => ({ state: 'granted' }) } });
    vi.stubGlobal('window', { ...window, getScreenDetails });
    await expect(mod.refreshPlacement()).resolves.toBeNull(); // one screen
    await mod.openPublic(); // asks again for a placement, single screen
    await mod.refreshPlacement(true);
    expect(getScreenDetails).toHaveBeenCalledTimes(1);
    expect(addEventListener).toHaveBeenCalledTimes(1);
    expect(addEventListener).toHaveBeenCalledWith('screenschange', expect.any(Function));
    screens.push({ isPrimary: false, availLeft: 1920, availTop: 0 });
    onScreensChange();
    mod.closePublic();
    await mod.openPublic();
    expect(opened.at(-1)?.features).toBe('popup,width=1280,height=720,left=1920,top=0');
  });
});
