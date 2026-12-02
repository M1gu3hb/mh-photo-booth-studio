import { AppError } from '@shared/errors/appError';
import type { PhotoBoothApi } from '@shared/types/api';
import type { WebConfig } from '@shared/types/web';
import type { ContextProvider } from '../context';
import { failureKind, WebUploadError } from '../web/folioClient';
import { call } from './call';
import { run } from './run';

/** requireId of web.handlers (module 'app'), shared with videos.* and videoTemplates.* (same desktop handler file). */
export function requireId(value: unknown, what: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new AppError({
      code: 'INVALID_ARGUMENT',
      message: `${what} required`,
      userMessage: `Falta el identificador (${what}).`,
      action: 'Reintenta.',
      severity: 'medium',
      module: 'app'
    });
  }
  return value;
}

/** web.* — port of the web part of src/main/ipc/web.handlers.ts over the upload queue. */
export function webApi(provide: ContextProvider): PhotoBoothApi['web'] {
  return {
    getConfig: () => call(provide, 'app', (ctx) => ctx.web.getConfig()),
    setConfig: (raw) => call(provide, 'app', (ctx) => ctx.web.setConfig((raw ?? {}) as Partial<WebConfig>)),
    testConnection: () => call(provide, 'app', (ctx) => ctx.web.testConnection()),
    ensureEventFolio: (eventId) =>
      call(provide, 'app', (ctx) =>
        ctx.web.ensureEventFolio(requireId(eventId, 'evento')).catch((err: unknown) => {
          // The queue message talks about a photo; here the operator asked for the folio itself.
          if (failureKind(err) !== 'offline') throw err;
          throw new WebUploadError(
            'offline',
            'Sin internet: el folio del evento se creará al volver la conexión.',
            'Se crea solo con la primera foto que se suba con internet.'
          );
        })
      ),
    publishSessionFinal: (sessionId, force) =>
      call(provide, 'app', (ctx) => ctx.web.publishSessionFinal(requireId(sessionId, 'sesión'), force === true)),
    // An offline video already comes back (and is stored in its queue row) as "el video quedó en cola".
    publishVideo: (videoId) => call(provide, 'app', (ctx) => ctx.web.publishVideo(requireId(videoId, 'video'))),
    listUploads: (eventId) => call(provide, 'app', (ctx) => ctx.web.listUploads(requireId(eventId, 'evento'))),
    retryPending: (eventId) => call(provide, 'app', (ctx) => ctx.webRetry.retryPending(requireId(eventId, 'evento'))),
    uploadActivity: (eventId) => call(provide, 'app', (ctx) => ctx.webRetry.activity(requireId(eventId, 'evento'))),
    openPage: (url) =>
      run('app', () => {
        const value = requireId(url, 'url');
        if (!/^https?:\/\//.test(value)) {
          throw new AppError({
            code: 'INVALID_ARGUMENT',
            message: 'invalid url',
            userMessage: 'La URL no es válida.',
            action: 'Revisa la configuración de la página web.',
            severity: 'medium',
            module: 'app'
          });
        }
        window.open(value, '_blank', 'noopener,noreferrer');
        return { ok: true } as const;
      })
  };
}
