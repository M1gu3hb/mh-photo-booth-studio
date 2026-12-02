import { toAppError } from '@shared/errors/appError';
import type { ErrorModule, Result } from '@shared/types/result';
import { storageError } from '../files/fileStore';
import { logError, logErrorOnce } from '../logging/ringLog';
import { WEB_NO_KEY, WEB_OFFLINE } from '../web/folioClient';
import { NO_DISPONIBLE_WEB } from './unsupported';

/** Expected, repetitive results: one log entry per module is enough (they must not evict real errors). */
const LOG_ONCE: ReadonlySet<string> = new Set([NO_DISPONIBLE_WEB, WEB_OFFLINE, WEB_NO_KEY]);

/**
 * Browser twin of src/main/ipc/handle.ts: runs an API method body and always
 * resolves to a Result. Bodies return data or throw (AppError for friendly
 * errors); the renderer never receives a raw exception.
 * Expected NO_DISPONIBLE_WEB / WEB_OFFLINE / WEB_NO_KEY results are logged once per module, real errors always.
 */
export async function run<T>(module: ErrorModule, body: () => T | Promise<T>): Promise<Result<T>> {
  try {
    const data = await body();
    return { ok: true, data };
  } catch (err) {
    // A full browser storage gets its own message and action instead of "error inesperado".
    const payload = toAppError(storageError(err) ?? err, module);
    if (LOG_ONCE.has(payload.code)) logErrorOnce(payload);
    else logError(payload);
    return { ok: false, error: payload };
  }
}
