import { gestures } from './gesture';

const HINT_ID = 'pbs-gesture-hint';

/**
 * While fullscreen or the public screen waits for a user activation, tells the
 * operator what one tap will do ('Toca la pantalla para abrir la pantalla del
 * público.'). It disappears as soon as the tap ran the waiting task.
 */
export function showGestureHints(): void {
  gestures().onPendingChange((hints) => {
    const existing = document.getElementById(HINT_ID);
    if (hints.length === 0) {
      existing?.remove();
      return;
    }
    const hint = existing ?? document.createElement('div');
    hint.id = HINT_ID;
    hint.className = 'pbs-hint';
    hint.setAttribute('role', 'status');
    hint.textContent = hints[0];
    if (!hint.isConnected) document.body.appendChild(hint);
  });
}
