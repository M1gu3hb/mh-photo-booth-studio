import { ipcMain } from 'electron';
import type { Result, ErrorModule } from '@shared/types/result';
import { AppError, toAppError } from '@shared/errors/appError';
import { logError } from '../services/logging/logger';
import { isOperatorWebContents } from '../operatorWindow';

type IpcHandler = (...args: unknown[]) => Promise<unknown> | unknown;

/**
 * Registers a typed IPC handler that always resolves to a `Result<T>`.
 * Handlers simply return data or throw (`AppError` for friendly errors);
 * this wrapper guarantees the renderer never receives a raw exception.
 */
export function handle(channel: string, module: ErrorModule, handler: IpcHandler): void {
  ipcMain.handle(channel, async (_event, ...args: unknown[]): Promise<Result<unknown>> => {
    try {
      const data = await handler(...args);
      return { ok: true, data };
    } catch (err) {
      const payload = toAppError(err, module);
      logError(payload);
      return { ok: false, error: payload };
    }
  });
}

/**
 * Like `handle`, but only the operator (main) window may call it: the public
 * window shares the preload, so admin channels (phone-remote start/stop, PIN,
 * acks) are refused when `event.sender` is any other webContents (R7).
 */
export function handleOperator(channel: string, module: ErrorModule, handler: IpcHandler): void {
  ipcMain.handle(channel, async (event, ...args: unknown[]): Promise<Result<unknown>> => {
    try {
      if (!isOperatorWebContents(event.sender)) {
        throw new AppError({
          code: 'OPERATOR_ONLY',
          message: `IPC ${channel} refused: caller is not the operator window`,
          userMessage: 'Esta acción solo está disponible en la ventana principal.',
          action: 'Usa la ventana principal de la app.',
          module,
          severity: 'low'
        });
      }
      const data = await handler(...args);
      return { ok: true, data };
    } catch (err) {
      const payload = toAppError(err, module);
      logError(payload);
      return { ok: false, error: payload };
    }
  });
}
