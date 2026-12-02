import { AppError } from '@shared/errors/appError';
import type { PhotoBoothApi } from '@shared/types/api';
import type { VideoTemplateInput } from '@shared/types/videoTemplates';
import type { ContextProvider } from '../context';
import { getDataUrl, putFile } from '../files/fileStore';
import { pickFiles } from '../files/pickers';
import { asBranding } from '../services/settingsRules';
import { extOf, mimeForExt } from '../services/templateRecords';
import { VIDEO_IMPORT_ACCEPT } from '../services/videosService';
import { call, callAfter } from './call';
import { run } from './run';
import { requireId } from './web';

const LOGO_ACCEPT = 'image/png,image/jpeg,.png,.jpg,.jpeg';
const LOGO_EXT = ['.png', '.jpg', '.jpeg'];

/** The file picker (injected by specs; the real one must open inside the click). */
export type PickFiles = (accept: string, multiple: boolean) => Promise<File[] | null>;

const invalidLogo = (): AppError =>
  new AppError({
    code: 'LOGO_INVALID',
    message: 'Logo must be PNG or JPG',
    userMessage: 'Formato no soportado. Usa PNG o JPG.',
    action: 'Selecciona una imagen PNG o JPG.',
    severity: 'medium',
    module: 'settings'
  });

/**
 * branding.* — port of src/main/ipc/branding.handlers.ts over SettingsService. The
 * logo is stored at branding/logo.<png|jpg> (desktop layout) and returned as a
 * data URL.
 */
export function brandingApi(provide: ContextProvider): PhotoBoothApi['branding'] {
  return {
    get: () => call(provide, 'settings', (ctx) => ctx.settings.getBranding()),
    set: (raw) => call(provide, 'settings', (ctx) => ctx.settings.setBranding(asBranding(raw))),
    pickLogo: () =>
      callAfter(pickFiles(LOGO_ACCEPT, false), provide, 'settings', async (files, ctx) => {
        const file = files?.[0];
        if (!file) return ctx.settings.getBranding();
        // The desktop dialog only offers PNG/JPG; a browser picker can be switched to "all files".
        if (!LOGO_EXT.includes(extOf(file.name))) throw invalidLogo();
        const ext = extOf(file.name) === '.png' ? '.png' : '.jpg';
        const path = `branding/logo${ext}`;
        await putFile(ctx.db, path, new Blob([file], { type: mimeForExt(ext) }));
        return ctx.settings.setBranding({ logoPath: path });
      }),
    clearLogo: () => call(provide, 'settings', (ctx) => ctx.settings.setBranding({ logoPath: null })),
    getLogo: () =>
      call(provide, 'settings', (ctx) => {
        const { logoPath } = ctx.settings.getBranding();
        return logoPath ? getDataUrl(ctx.db, logoPath) : null;
      })
  };
}

/**
 * videos.* — port of the videos part of src/main/ipc/web.handlers.ts (same argument
 * coercion and errors) over WebVideosService. getDataUrl answers an object URL.
 */
export function videosApi(provide: ContextProvider, pick: PickFiles = pickFiles): PhotoBoothApi['videos'] {
  return {
    saveRecorded: (eventId, bytes, ext, durationMs) =>
      call(provide, 'camera', (ctx) =>
        ctx.videos.saveRecorded(
          requireId(eventId, 'evento'),
          bytes,
          typeof ext === 'string' ? ext : 'webm',
          typeof durationMs === 'number' ? durationMs : null
        )
      ),
    importVideo: (eventId) => {
      // The desktop checks the id before its dialog; the picker must still open inside the click.
      let id: string;
      try {
        id = requireId(eventId, 'evento');
      } catch (err) {
        return run('camera', () => {
          throw err;
        });
      }
      return callAfter(pick(VIDEO_IMPORT_ACCEPT, false), provide, 'camera', (files, ctx) => {
        const file = files?.[0];
        return file ? ctx.videos.importFile(id, file) : null;
      });
    },
    list: (eventId) => call(provide, 'camera', (ctx) => ctx.videos.list(requireId(eventId, 'evento'))),
    delete: (videoId) => call(provide, 'camera', (ctx) => ctx.videos.delete(requireId(videoId, 'video'))),
    getDataUrl: (videoId) => call(provide, 'camera', (ctx) => ctx.videos.getPlaybackUrl(requireId(videoId, 'video')))
  };
}

/** web.handlers' fallback when the renderer sends no input. */
const emptyTemplateInput = (raw: unknown): VideoTemplateInput =>
  (raw ?? { name: '', config: { items: [] } }) as VideoTemplateInput;

/** videoTemplates.* — port of the video-template part of web.handlers.ts over WebVideoTemplatesService. */
export function videoTemplatesApi(provide: ContextProvider): PhotoBoothApi['videoTemplates'] {
  return {
    list: () => call(provide, 'template', (ctx) => ctx.videoTemplates.list()),
    get: (id) => call(provide, 'template', (ctx) => ctx.videoTemplates.get(requireId(id, 'plantilla'))),
    create: (raw) => call(provide, 'template', (ctx) => ctx.videoTemplates.create(emptyTemplateInput(raw))),
    save: (id, raw) =>
      call(provide, 'template', (ctx) => ctx.videoTemplates.save(requireId(id, 'plantilla'), emptyTemplateInput(raw))),
    delete: (id) =>
      call(provide, 'template', async (ctx) => {
        await ctx.videoTemplates.delete(requireId(id, 'plantilla'));
        return { ok: true } as const;
      })
  };
}
