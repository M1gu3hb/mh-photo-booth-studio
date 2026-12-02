import { describe, it, expect, vi } from 'vitest';
import type { BrowserWindow } from 'electron';

type Invoke = (event: { sender: { id: number } }, ...args: unknown[]) => Promise<unknown>;

const ipc = vi.hoisted(() => ({ handlers: new Map<string, Invoke>() }));

// vi.mock is hoisted above the imports, so handle.ts registers into the fake ipcMain.
vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, fn: Invoke) => ipc.handlers.set(channel, fn) }
}));

import { handleOperator } from '../../src/main/ipc/handle';
import { setOperatorWindow } from '../../src/main/operatorWindow';

function fakeWindow(id: number): BrowserWindow {
  return {
    webContents: { id, isDestroyed: () => false, send: () => undefined },
    isDestroyed: () => false,
    on: () => undefined
  } as unknown as BrowserWindow;
}

describe('handleOperator (operator-window-only IPC)', () => {
  it('runs the handler for the operator window and refuses every other webContents', async () => {
    const calls: unknown[] = [];
    handleOperator('remote:test', 'remote', (arg: unknown) => {
      calls.push(arg);
      return { ok: true };
    });
    const invoke = ipc.handlers.get('remote:test');
    expect(invoke).toBeDefined();

    // No operator window registered yet: refused.
    const before = (await invoke?.({ sender: { id: 1 } }, 'a')) as { ok: boolean };
    expect(before.ok).toBe(false);

    setOperatorWindow(fakeWindow(1));
    expect(await invoke?.({ sender: { id: 1 } }, 'b')).toEqual({ ok: true, data: { ok: true } });

    // The public window (another webContents) cannot start/stop the remote or read the PIN.
    const fromPublic = (await invoke?.({ sender: { id: 2 } }, 'c')) as {
      ok: boolean;
      error: { code: string; userMessage: string; module: string };
    };
    expect(fromPublic.ok).toBe(false);
    expect(fromPublic.error.code).toBe('OPERATOR_ONLY');
    expect(fromPublic.error.module).toBe('remote');
    expect(fromPublic.error.userMessage).toMatch(/ventana principal/);
    expect(calls).toEqual(['b']);
  });
});
