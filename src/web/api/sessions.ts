import { AppError } from '@shared/errors/appError';
import type { PhotoBoothApi } from '@shared/types/api';
import type { OutputType } from '@shared/types/entities';
import type { ContextProvider } from '../context';
import { saveFile } from '../files/pickers';
import type { CompositionFiles } from '../services/sessionRecords';
import { requireSessionArg } from '../services/settingsRules';
import {
  buildOriginalsZip,
  buildSessionZip,
  originalsZipName,
  sessionExportName,
  type SessionExportParts
} from '../zip/sessionZip';
import { call, callAfter } from './call';

/** The renderer's bytes, coerced like `new Uint8Array(x as ArrayBuffer)` in the desktop handlers. */
const asBytes = (raw: unknown): Uint8Array => new Uint8Array(raw as ArrayBuffer);

const numberOr = <T>(raw: unknown, fallback: T): number | T => (typeof raw === 'number' ? raw : fallback);

/** saveComposition arguments as sessions.handlers coerces them; the Blobs exist before the transaction opens. */
function compositionFiles(png: unknown, jpg: unknown, thumb: unknown, width: unknown, height: unknown, type: unknown): CompositionFiles {
  const outputType: OutputType = type === 'postcard' ? 'postcard' : 'strip';
  return {
    png: new Blob([asBytes(png) as Uint8Array<ArrayBuffer>], { type: 'image/png' }),
    jpg: new Blob([asBytes(jpg) as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }),
    thumb: new Blob([asBytes(thumb) as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }),
    widthPx: numberOr(width, 0),
    heightPx: numberOr(height, 0),
    outputType
  };
}

/** sessions.* — port of src/main/ipc/sessions.handlers.ts over WebSessionsService. */
export function sessionsApi(provide: ContextProvider): PhotoBoothApi['sessions'] {
  return {
    start: (eventId) => call(provide, 'camera', (ctx) => ctx.sessions.start(requireSessionArg(eventId, 'eventId'))),
    savePhoto: (sessionId, photoIndex, bytes, width, height) =>
      call(provide, 'camera', (ctx) =>
        ctx.sessions.savePhoto(
          requireSessionArg(sessionId, 'sessionId'),
          numberOr(photoIndex, -1),
          asBytes(bytes),
          numberOr(width, null),
          numberOr(height, null)
        )
      ),
    complete: (sessionId) =>
      call(provide, 'camera', (ctx) => ctx.sessions.complete(requireSessionArg(sessionId, 'sessionId'))),
    saveComposition: (sessionId, png, jpg, thumb, width, height, outputType) =>
      call(provide, 'template', (ctx) =>
        ctx.sessions.saveComposition(
          requireSessionArg(sessionId, 'sessionId'),
          compositionFiles(png, jpg, thumb, width, height, outputType)
        )
      ),
    discard: (sessionId) =>
      call(provide, 'camera', (ctx) => ctx.sessions.discard(requireSessionArg(sessionId, 'sessionId'))),
    listForEvent: (eventId) =>
      call(provide, 'camera', (ctx) => ctx.sessions.listForEvent(requireSessionArg(eventId, 'eventId'))),
    getThumbnail: (sessionId) =>
      call(provide, 'camera', (ctx) => ctx.sessions.getThumbnailDataUrl(requireSessionArg(sessionId, 'sessionId'))),
    getFinal: (sessionId) =>
      call(provide, 'camera', (ctx) => ctx.sessions.getFinalUrl(requireSessionArg(sessionId, 'sessionId')))
  };
}

/** requireId from history.handlers (module 'diagnostics', as on desktop). */
function requireHistoryArg(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new AppError({
      code: 'INVALID_ARGUMENT',
      message: 'id required',
      userMessage: 'Falta un dato requerido.',
      action: 'Reintenta.',
      severity: 'medium',
      module: 'diagnostics'
    });
  }
  return value;
}

/**
 * history.* — port of src/main/ipc/history.handlers.ts. Explorer has no browser
 * twin: openFinal opens the final in a new tab and openOriginals saves a zip of
 * the originals. Save dialogs open synchronously, inside the click.
 */
export function historyApi(provide: ContextProvider): PhotoBoothApi['history'] {
  const saveZip = (raw: unknown, name: (id: string) => string, build: (parts: SessionExportParts) => Promise<Blob>) => {
    const started =
      typeof raw === 'string' && raw.length > 0
        ? saveFile(name(raw), 'application/zip', async () => build(await (await provide()).sessions.exportParts(raw)))
        : Promise.resolve(null);
    return callAfter(started, provide, 'storage', (saved) => {
      requireHistoryArg(raw);
      return saved;
    });
  };

  return {
    archive: (sessionId) => call(provide, 'storage', (ctx) => ctx.sessions.archive(requireHistoryArg(sessionId))),
    openFinal: (sessionId) =>
      call(provide, 'storage', async (ctx) => {
        const url = await ctx.sessions.findFinalUrl(requireHistoryArg(sessionId));
        if (!url) return false;
        window.open(url, '_blank', 'noopener');
        return true;
      }),
    // Saved or deliberately cancelled are both fine: Historial warns "No se pudo abrir la carpeta" on false.
    openOriginals: async (sessionId) => {
      const result = await saveZip(sessionId, originalsZipName, buildOriginalsZip);
      return result.ok ? { ok: true, data: true } : result;
    },
    exportSession: (sessionId) => saveZip(sessionId, sessionExportName, buildSessionZip)
  };
}

/**
 * qr.* — port of the QR part of src/main/ipc/sessions.handlers.ts.
 */
export function qrApi(provide: ContextProvider): PhotoBoothApi['qr'] {
  return {
    validate: (url) => call(provide, 'qr', (ctx) => (typeof url === 'string' ? ctx.qr.validate(url) : false)),
    ensureForEvent: (eventId) =>
      call(provide, 'qr', (ctx) => ctx.qr.ensureForEvent(requireSessionArg(eventId, 'eventId')))
  };
}
