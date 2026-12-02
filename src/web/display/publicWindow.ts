import { liveChannel } from '../live/channel';
import { restoreAfterPopup } from './fullscreen';
import { gestures, runNowOrOnNextGesture } from './gesture';

/**
 * The guest-facing public screen as a popup window (final spec §9), the browser twin
 * of src/main/publicWindow.ts. window.open needs a user activation, so opening goes
 * through the gesture runner. With the 'window-management' permission the popup is
 * placed on the first non-primary screen (getScreenDetails), like the desktop.
 */
export const PUBLIC_URL = '/#/publico';
export const PUBLIC_WINDOW_NAME = 'pbs-publico';
export const PUBLIC_HINT = 'Toca la pantalla para abrir la pantalla del público.';
const POPUP_SIZE = { width: 1280, height: 720 };

export interface Placement {
  left: number;
  top: number;
}

/** The fields of a ScreenDetailed the placement needs. */
export interface ScreenArea {
  isPrimary: boolean;
  availLeft: number;
  availTop: number;
}

/** The first non-primary screen, like the desktop's "external display"; null with one screen. */
export function pickPlacement(screens: readonly ScreenArea[]): Placement | null {
  const external = screens.find((screen) => !screen.isPrimary);
  return external ? { left: external.availLeft, top: external.availTop } : null;
}

/** 'popup,width=1280,height=720[,left,top]'. */
export function publicFeatures(placement: Placement | null): string {
  const base = `popup,width=${POPUP_SIZE.width},height=${POPUP_SIZE.height}`;
  return placement ? `${base},left=${Math.round(placement.left)},top=${Math.round(placement.top)}` : base;
}

/** The popup this page opened; kept after it closes, until closePublic. */
let popup: Window | null = null;
let wanted = false;
let placement: Placement | null = null;
/** Read once the permission allows; its 'screenschange' keeps `placement` current. */
let screenDetails: Promise<PbsScreenDetails> | null = null;

const popupOpen = (): boolean => popup !== null && !popup.closed;

/**
 * A public screen this page did not open (one left open across an F5) answered the
 * ping. Only trusted while this page holds no popup of its own: once it opened one,
 * that WindowProxy is the truth, so a popup that died without 'bye' never blocks a reopen.
 */
const inheritedScreenOpen = (): boolean => popup === null && liveChannel().publicPresent();

async function windowManagement(): Promise<PermissionState | null> {
  try {
    const status = await navigator.permissions.query({ name: 'window-management' as PermissionName });
    return status.state;
  } catch {
    return null; // a browser without the Window Management API
  }
}

/**
 * Reads the screens when the permission allows. `ask` = also when it is still to
 * be asked (getScreenDetails shows the prompt); never at boot, only after an open.
 */
export async function refreshPlacement(ask = false): Promise<Placement | null> {
  const getScreenDetails = window.getScreenDetails;
  if (typeof getScreenDetails !== 'function') return null;
  if (!screenDetails) {
    const state = await windowManagement();
    if (state !== 'granted' && !(ask && state === 'prompt')) return placement;
    // Asked once per page, with one listener: every later open reads the same object.
    screenDetails ??= getScreenDetails.call(window).then((details) => {
      details.addEventListener('screenschange', () => {
        placement = pickPlacement(details.screens);
      });
      return details;
    });
  }
  const pending = screenDetails;
  try {
    placement = pickPlacement((await pending).screens);
  } catch {
    if (screenDetails === pending) screenDetails = null; // denied: the next open may ask again
    placement = null;
  }
  return placement;
}

/** Runs inside a user activation; false when the browser blocked the popup. */
function openNow(): boolean {
  if (!wanted) return isPublicOpen();
  const wasFullscreen = typeof document !== 'undefined' && document.fullscreenElement !== null;
  const opened = window.open(PUBLIC_URL, PUBLIC_WINDOW_NAME, publicFeatures(placement));
  if (!opened) return false;
  popup = opened;
  // Chromium drops this window's fullscreen when the popup opens on the same screen.
  restoreAfterPopup(wasFullscreen);
  if (!placement) {
    // First time on this device: ask for the screens, then move the popup to the second one.
    void refreshPlacement(true).then((found) => {
      if (found && popupOpen()) popup?.moveTo(found.left, found.top);
    });
  }
  return true;
}

/** Opens (or focuses) the public screen; resolves once it opened, which may wait for a tap. */
export async function openPublic(): Promise<boolean> {
  wanted = true;
  if (popupOpen()) {
    popup?.focus();
    return true;
  }
  // After an F5 the reference is gone, but the public screen answered the boot ping.
  // Checked synchronously: the popup must still be requested in the click's tick.
  if (inheritedScreenOpen()) return true;
  const opened = await openOnGesture();
  // Blocked although the page looked active: try once more on the next tap.
  if (opened || !wanted) return opened;
  return runNowOrOnNextGesture(openNow, PUBLIC_HINT);
}

/**
 * openNow now or on the next tap. While it waits, a public screen that answers the
 * boot ping late (it was open before an F5) withdraws the open: nothing to tap for.
 */
function openOnGesture(): Promise<boolean> {
  const task = (): boolean => openNow();
  const stop = liveChannel().onPublicHello(() => gestures().withdraw(task, true));
  const result = runNowOrOnNextGesture(task, PUBLIC_HINT);
  void result.finally(stop).catch(() => undefined);
  return result;
}

/** Closes the kept popup and asks any other public screen (e.g. one opened before an F5) to close. */
export function closePublic(): boolean {
  wanted = false;
  if (popupOpen()) popup?.close();
  popup = null;
  const channel = liveChannel();
  channel.requestPublicClose();
  // A screen that died without 'bye' must not count as open on the next openPublic.
  channel.forgetPublic();
  return false;
}

/** The kept popup is open, or (after an F5) a public screen announced itself on the live channel. */
export function isPublicOpen(): boolean {
  return popupOpen() || inheritedScreenOpen();
}
