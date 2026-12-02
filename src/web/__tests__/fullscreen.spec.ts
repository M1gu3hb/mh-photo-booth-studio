import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as FullscreenModule from '../display/fullscreen';
import type * as GestureModule from '../display/gesture';

/**
 * Event mode asks for fullscreen and then the public popup from one effect
 * (EventModeScreen). Chromium drops a page's fullscreen when it opens a popup on
 * the same screen, so the popup must open first, with the click's activation, and
 * fullscreen follows on the next tap: one extra tap and both stay.
 */

describe('fullscreen + popup ordering', () => {
  const activation = { isActive: true };
  const inputs = new Map<string, () => void>();
  const doc = { fullscreenElement: null as object | null, listeners: new Map<string, () => void>() };
  let requestFullscreen: ReturnType<typeof vi.fn>;
  let fullscreen: typeof FullscreenModule;
  let gesture: typeof GestureModule;

  beforeEach(async () => {
    vi.resetModules();
    inputs.clear();
    activation.isActive = true;
    doc.fullscreenElement = null;
    requestFullscreen = vi.fn(async () => {
      activation.isActive = false; // Chromium consumes the activation
      doc.fullscreenElement = {};
    });
    vi.stubGlobal('navigator', { userActivation: activation });
    vi.stubGlobal('window', {
      addEventListener: (type: string, handler: () => void) => inputs.set(type, handler),
      removeEventListener: (type: string) => inputs.delete(type),
      setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
      clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id)
    });
    vi.stubGlobal('document', {
      get fullscreenElement() {
        return doc.fullscreenElement;
      },
      documentElement: { requestFullscreen },
      exitFullscreen: vi.fn(async () => {
        doc.fullscreenElement = null;
      }),
      addEventListener: (type: string, handler: () => void) => doc.listeners.set(type, handler),
      removeEventListener: (type: string) => doc.listeners.delete(type)
    });
    gesture = await import('../display/gesture');
    fullscreen = await import('../display/fullscreen');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('a popup asked in the same tick opens first; fullscreen waits for the next tap', async () => {
    const order: string[] = [];
    requestFullscreen.mockImplementation(async () => {
      order.push('fullscreen');
      activation.isActive = false;
      doc.fullscreenElement = {};
    });
    const entered = fullscreen.applyFullscreen(true);
    const popup = gesture.runNowOrOnNextGesture(() => {
      order.push('popup');
      activation.isActive = false; // window.open consumes the activation
      return true;
    });
    await popup;
    await Promise.resolve();
    expect(order).toEqual(['popup']);
    expect(gesture.gestures().pendingHints()).toEqual([fullscreen.FULLSCREEN_HINT]);
    activation.isActive = true;
    inputs.get('pointerdown')?.();
    await expect(entered).resolves.toBe(true);
    expect(order).toEqual(['popup', 'fullscreen']);
  });

  it('alone, fullscreen still happens inside the click', async () => {
    await expect(fullscreen.applyFullscreen(true)).resolves.toBe(true);
    expect(requestFullscreen).toHaveBeenCalledTimes(1);
  });

  it('leaving before the tap cancels the waiting entry', async () => {
    activation.isActive = false;
    const entered = fullscreen.applyFullscreen(true);
    await Promise.resolve();
    await fullscreen.applyFullscreen(false);
    activation.isActive = true;
    inputs.get('pointerdown')?.();
    await expect(entered).resolves.toBe(false);
    expect(requestFullscreen).not.toHaveBeenCalled();
  });

  it('after a popup drops the fullscreen the operator wanted, the next tap restores it', async () => {
    await fullscreen.applyFullscreen(true);
    fullscreen.restoreAfterPopup(true);
    doc.fullscreenElement = null; // Chromium dropped it when the popup opened
    doc.listeners.get('fullscreenchange')?.();
    await Promise.resolve();
    expect(gesture.gestures().pendingHints()).toEqual([fullscreen.FULLSCREEN_RESTORE_HINT]);
    activation.isActive = true;
    inputs.get('pointerdown')?.();
    await Promise.resolve();
    expect(requestFullscreen).toHaveBeenCalledTimes(2);
  });
});
