/**
 * Minimal full-width bars for browser-only conditions the renderer cannot know
 * about (storage connection closed by another window, a partial import; later:
 * update available). Styled only with design tokens from
 * src/renderer/styles/tokens.css; no-op outside a DOM (specs run in Node).
 */

/** How long a notice stays before it removes itself (it also closes on click). */
export const NOTICE_MS = 12_000;

interface BarLook {
  role: 'alert' | 'status';
  background: string;
  color: string;
}

/** Creates the bar, or updates its text when it is already on screen; null outside a DOM. */
function upsertBar(id: string, text: string, look: BarLook): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const existing = document.getElementById(id);
  if (existing) {
    existing.textContent = text;
    return existing;
  }
  const bar = document.createElement('div');
  bar.id = id;
  bar.setAttribute('role', look.role);
  bar.textContent = text;
  Object.assign(bar.style, {
    position: 'fixed',
    insetInline: '0',
    top: '0',
    zIndex: '2147483647',
    padding: 'var(--space-3) var(--space-5)',
    background: look.background,
    color: look.color,
    fontFamily: 'var(--font-ui)',
    fontSize: 'var(--text-md)',
    fontWeight: '600',
    textAlign: 'center',
    borderBottom: '2px solid var(--gold-500)'
  } satisfies Partial<CSSStyleDeclaration>);
  document.body.appendChild(bar);
  return bar;
}

/** A persistent alert that asks the operator to act (e.g. reload). */
export function showBanner(id: string, text: string): void {
  upsertBar(id, text, { role: 'alert', background: 'var(--danger)', color: 'var(--danger-fg)' });
}

/** A transient warning that closes on click or after NOTICE_MS. */
export function showNotice(id: string, text: string): void {
  const bar = upsertBar(id, text, { role: 'status', background: 'var(--warning)', color: 'var(--warning-fg)' });
  if (!bar) return;
  bar.style.cursor = 'pointer';
  bar.title = 'Cerrar';
  bar.onclick = () => bar.remove();
  window.setTimeout(() => bar.remove(), NOTICE_MS);
}
