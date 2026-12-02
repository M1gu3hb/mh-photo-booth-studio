import { AppError } from '@shared/errors/appError';
import type { PhotoBoothApi } from '@shared/types/api';
import type { TemplateRecord } from '@shared/types/entities';
import type { TemplateSavePayload, TemplateSlotInput } from '@shared/types/templates';
import type { ContextProvider } from '../context';
import { pickFiles, saveFile } from '../files/pickers';
import { buildTemplateZip, exportFileName, importTemplateZips } from '../zip/templateZip';
import { call, callAfter } from './call';

const IMAGE_ACCEPT = 'image/png,image/jpeg,.png,.jpg,.jpeg';
const ZIP_ACCEPT = '.zip,application/zip,application/x-zip-compressed';

/** requireId from templates.handlers. */
function requireTemplateId(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new AppError({
      code: 'INVALID_ARGUMENT',
      message: 'template id required',
      userMessage: 'Falta el identificador de la plantilla.',
      action: 'Reintenta.',
      severity: 'medium',
      module: 'template'
    });
  }
  return value;
}

/** asSavePayload from templates.handlers. */
function asSavePayload(raw: unknown): TemplateSavePayload {
  const r = (raw ?? {}) as Record<string, unknown>;
  const slots = Array.isArray(r.slots) ? (r.slots as TemplateSlotInput[]) : [];
  return {
    name: typeof r.name === 'string' ? r.name : '',
    formatLabel: typeof r.formatLabel === 'string' && r.formatLabel ? r.formatLabel : null,
    slots
  };
}

/**
 * Template names seen by list/get, so export can name its save dialog synchronously
 * inside the click (the picker must open before the first await). The Plantillas
 * screen always lists templates before it shows their Exportar buttons.
 */
const knownNames = new Map<string, string>();
const remember = (template: TemplateRecord): TemplateRecord => {
  knownNames.set(template.id, template.name);
  return template;
};

/** templates.* — port of src/main/ipc/templates.handlers.ts over WebTemplatesService. */
export function templatesApi(provide: ContextProvider): PhotoBoothApi['templates'] {
  const startExport = (id: string, name: string): Promise<string | null> =>
    saveFile(exportFileName(name), 'application/zip', async () => {
      const parts = await (await provide()).templates.exportParts(id);
      return new Blob([buildTemplateZip(parts)], { type: 'application/zip' });
    });

  return {
    create: () =>
      callAfter(pickFiles(IMAGE_ACCEPT, false), provide, 'template', async (files, ctx) => {
        const file = files?.[0];
        return file ? remember(await ctx.templates.createFromFile(file, file.name)) : null;
      }),
    list: () => call(provide, 'template', async (ctx) => (await ctx.templates.list()).map(remember)),
    get: (idRaw) =>
      call(provide, 'template', async (ctx) => {
        const found = await ctx.templates.getWithSlots(requireTemplateId(idRaw));
        remember(found.template);
        return found;
      }),
    getImage: (idRaw) => call(provide, 'template', (ctx) => ctx.templates.getImageUrl(requireTemplateId(idRaw))),
    save: (idRaw, payload) =>
      call(provide, 'template', async (ctx) => {
        const saved = await ctx.templates.save(requireTemplateId(idRaw), asSavePayload(payload));
        remember(saved.template);
        return saved;
      }),
    validate: (idRaw, payload) =>
      call(provide, 'template', (ctx) => ctx.templates.validate(requireTemplateId(idRaw), asSavePayload(payload))),
    duplicate: (idRaw) =>
      call(provide, 'template', async (ctx) => remember(await ctx.templates.duplicate(requireTemplateId(idRaw)))),
    delete: (idRaw) =>
      call(provide, 'template', async (ctx) => {
        const id = requireTemplateId(idRaw);
        const result = await ctx.templates.delete(id);
        knownNames.delete(id);
        return result;
      }),
    export: (idRaw) => {
      const known = typeof idRaw === 'string' ? knownNames.get(idRaw) : undefined;
      const started = known === undefined ? Promise.resolve(null) : startExport(idRaw, known);
      return callAfter(started, provide, 'template', async (saved, ctx) => {
        const id = requireTemplateId(idRaw);
        if (known !== undefined) return saved;
        // Name not cached yet: read it, then open the dialog (still inside the click's activation window).
        const { template } = await ctx.templates.getWithSlots(id);
        return startExport(id, remember(template).name);
      });
    },
    import: () =>
      callAfter(pickFiles(ZIP_ACCEPT, true), provide, 'template', (files, ctx) =>
        files ? importTemplateZips(ctx.templates, files).then((t) => (t ? remember(t) : null)) : null
      )
  };
}
