import { liveChannel } from '../live/channel';

const OVERLAY_ID = 'pbs-fullscreen-overlay';
export const OVERLAY_TEXT = 'Toca para pantalla completa';
/** Keys of a guest button box (PublicViewScreen also reacts to them). */
const BOX_KEYS: ReadonlySet<string> = new Set(['Enter', ' ', 'p', 'P']);

const isFullscreen = (): boolean => document.fullscreenElement !== null;

function enterFullscreen(): void {
  document.documentElement.requestFullscreen().catch(() => undefined);
}

/** One tap enters fullscreen; that tap never reaches the guest screen behind it. */
function showOverlay(): void {
  if (document.getElementById(OVERLAY_ID) || isFullscreen()) return;
  const overlay = document.createElement('button');
  overlay.type = 'button';
  overlay.id = OVERLAY_ID;
  overlay.className = 'pbs-overlay';
  const title = document.createElement('span');
  title.textContent = OVERLAY_TEXT;
  const detail = document.createElement('small');
  detail.textContent = 'Pantalla del público';
  overlay.append(title, detail);
  overlay.addEventListener('click', (event) => {
    event.stopPropagation();
    overlay.remove();
    enterFullscreen();
  });
  document.body.appendChild(overlay);
}

/**
 * Boot of the #/publico popup (final spec §9): announces itself on the live channel
 * (the operator answers with the last state), says goodbye when it closes, closes
 * itself when the operator asks, and offers fullscreen with the overlay.
 */
export function startPublicScreen(): void {
  const channel = liveChannel();
  channel.announcePublic();
  window.addEventListener('pagehide', () => channel.leavePublic());
  channel.onCloseRequest(() => window.close());

  // A button box press also goes fullscreen; the key still reaches the screen (it starts a session).
  window.addEventListener(
    'keydown',
    (event) => {
      if (!BOX_KEYS.has(event.key) || isFullscreen()) return;
      document.getElementById(OVERLAY_ID)?.remove();
      enterFullscreen();
    },
    { capture: true }
  );
  document.addEventListener('fullscreenchange', () => {
    if (!isFullscreen()) showOverlay();
  });
  if (document.body) showOverlay();
  else window.addEventListener('DOMContentLoaded', showOverlay, { once: true });
}
