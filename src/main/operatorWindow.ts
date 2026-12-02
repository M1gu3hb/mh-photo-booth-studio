import type { BrowserWindow, WebContents } from 'electron';

/**
 * The operator's (main) window. Pairing info, the PIN and phone commands go
 * ONLY here — never to the guest-facing public window (R7 / REM-15·v) — and
 * operator-only IPC (remote:*) is refused from any other webContents.
 */
let operator: BrowserWindow | null = null;

export function setOperatorWindow(win: BrowserWindow): void {
  operator = win;
  win.on('closed', () => {
    if (operator === win) operator = null;
  });
}

export function getOperatorWindow(): BrowserWindow | null {
  return operator !== null && !operator.isDestroyed() ? operator : null;
}

export function isOperatorWebContents(contents: WebContents): boolean {
  const win = getOperatorWindow();
  return win !== null && win.webContents.id === contents.id;
}

/** Sends to the operator window only. False when there is no live operator window. */
export function sendToOperator(channel: string, payload: unknown): boolean {
  const win = getOperatorWindow();
  if (!win || win.webContents.isDestroyed()) return false;
  win.webContents.send(channel, payload);
  return true;
}
