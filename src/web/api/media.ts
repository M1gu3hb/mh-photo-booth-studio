import { AppError } from '@shared/errors/appError';
import type { PhotoBoothApi } from '@shared/types/api';
import type { ContextProvider } from '../context';
import { getDataUrl, putFile } from '../files/fileStore';
import { pickFiles } from '../files/pickers';
import { asBranding } from '../services/settingsRules';
import { extOf, mimeForExt } from '../services/templateRecords';
import { call, callAfter } from './call';

const LOGO_ACCEPT = 'image/png,image/jpeg,.png,.jpg,.jpeg';
const LOGO_EXT = ['.png', '.jpg', '.jpeg'];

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
 * data URL. (videos and videoTemplates join this module in a later stage.)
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
