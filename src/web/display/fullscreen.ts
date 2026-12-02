import { runNowOrOnNextGesture } from './gesture';

/**
 * app.setFullscreen for the browser (final spec §5/§9). Entering needs a user
 * activation: with one (a click) it happens at once, otherwise on the next tap.
 *
 * Chromium drops a page's fullscreen when that page opens a popup on the same
 * screen. EventModeScreen asks for fullscreen and then the public popup in one
 * effect, so entering waits one microtask: the popup takes the click's activation
 * and opens first, and fullscreen follows on the next tap, after the popup exists.
 */
export const FULLSCREEN_HINT = 'Toca la pantalla para pasar a pantalla completa.';
export const FULLSCREEN_RESTORE_HINT = 'Toca la pantalla para volver a pantalla completa.';
/** A popup drops fullscreen right away; a later change is the operator's own (Esc). */
const DROP_WINDOW_MS = 2_000;

/** The last request wins: leaving fullscreen cancels an entry still waiting for a tap. */
let wanted = false;

const isFullscreen = (): boolean => typeof document !== 'undefined' && document.fullscreenElement !== null;

function enter(hint: string): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const settle = (): void => resolve(isFullscreen());
    queueMicrotask(() => {
      runNowOrOnNextGesture(() => {
        if (!wanted || isFullscreen()) return settle();
        document.documentElement.requestFullscreen().then(settle, settle);
      }, hint).catch(settle);
    });
  });
}

/** Enters or leaves fullscreen; resolves with the resulting state and never rejects. */
export function applyFullscreen(enabled: boolean): Promise<boolean> {
  if (typeof document === 'undefined') return Promise.resolve(false);
  wanted = enabled;
  try {
    if (enabled) return isFullscreen() ? Promise.resolve(true) : enter(FULLSCREEN_HINT);
    if (!isFullscreen()) return Promise.resolve(false);
    return document.exitFullscreen().then(isFullscreen, isFullscreen);
  } catch {
    return Promise.resolve(isFullscreen());
  }
}

/**
 * Call right after opening a popup: if that dropped the fullscreen the operator
 * wanted (single screen, or a popup Chrome placed on this screen), the next tap
 * restores it.
 */
export function restoreAfterPopup(wasFullscreen: boolean): void {
  if (!wasFullscreen || typeof document === 'undefined') return;
  const onChange = (): void => {
    document.removeEventListener('fullscreenchange', onChange);
    window.clearTimeout(timer);
    if (wanted && !isFullscreen()) void enter(FULLSCREEN_RESTORE_HINT);
  };
  const timer = window.setTimeout(() => document.removeEventListener('fullscreenchange', onChange), DROP_WINDOW_MS);
  document.addEventListener('fullscreenchange', onChange);
}
