/**
 * Full-width bars for browser-only conditions the renderer cannot know about:
 * storage connection closed by another window, a partial import, a new version,
 * storage that is not persistent. Styled by src/web/styles/web.css (design tokens
 * only); every function is a no-op outside a DOM (specs run in Node).
 */

/** How long a notice stays before it removes itself (it also closes on click). */
export const NOTICE_MS = 12_000;

type Tone = 'alert' | 'notice' | 'update' | 'warn';

export interface BannerAction {
  label: string;
  onClick: () => void;
}

const STACK_ID = 'pbs-bars';

/** Bars stack at the top of the window instead of covering each other. */
function stack(): HTMLElement {
  const existing = document.getElementById(STACK_ID);
  if (existing) return existing;
  const created = document.createElement('div');
  created.id = STACK_ID;
  created.className = 'pbs-bars';
  document.body.appendChild(created);
  return created;
}

/** Creates the bar, or updates it when it is already on screen; null outside a DOM. */
function upsertBar(id: string, text: string, tone: Tone, action?: BannerAction): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const bar = document.getElementById(id) ?? document.createElement('div');
  bar.id = id;
  bar.className = `pbs-bar pbs-bar--${tone}`;
  bar.setAttribute('role', tone === 'alert' ? 'alert' : 'status');
  const message = document.createElement('span');
  message.textContent = text;
  bar.replaceChildren(message);
  if (action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'pbs-bar__action';
    button.textContent = action.label;
    button.addEventListener('click', action.onClick, { once: true });
    bar.append(button);
  }
  if (!bar.isConnected) stack().appendChild(bar);
  return bar;
}

/** A persistent alert that asks the operator to act (e.g. reload). */
export function showBanner(id: string, text: string): void {
  upsertBar(id, text, 'alert');
}

/** A persistent bar with one button (e.g. 'Hay una versión nueva — Actualizar'). */
export function showActionBanner(id: string, text: string, action: BannerAction, tone: Tone = 'update'): void {
  upsertBar(id, text, tone, action);
}

/** A transient warning that closes on click or after NOTICE_MS. */
export function showNotice(id: string, text: string): void {
  const bar = upsertBar(id, text, 'notice');
  if (!bar) return;
  bar.title = 'Cerrar';
  bar.onclick = () => bar.remove();
  window.setTimeout(() => bar.remove(), NOTICE_MS);
}

export function hideBanner(id: string): void {
  if (typeof document === 'undefined') return;
  document.getElementById(id)?.remove();
}
