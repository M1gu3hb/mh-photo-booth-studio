import { AppError } from '@shared/errors/appError';
import type { PhotoBoothApi } from '@shared/types/api';
import type { PrintTemplateMode } from '@shared/types/entities';
import type { PrintTemplateCreateInput, PrintTemplateSavePayload, PrintTemplateSlotInput } from '@shared/types/printTemplates';
import type { ContextProvider } from '../context';
import { call } from './call';

/**
 * printTemplates.* — port of src/main/ipc/printTemplates.handlers.ts (same
 * coercion and Spanish errors) over WebPrintTemplatesService.
 */

function requireId(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new AppError({
      code: 'INVALID_ARGUMENT',
      message: 'id required',
      userMessage: 'Falta el identificador.',
      action: 'Reintenta.',
      severity: 'medium',
      module: 'print'
    });
  }
  return value;
}

const MODES: PrintTemplateMode[] = ['grid', 'custom', 'full'];

function asMode(raw: unknown): PrintTemplateMode {
  return MODES.includes(raw as PrintTemplateMode) ? (raw as PrintTemplateMode) : 'grid';
}

function asCreateInput(raw: unknown): PrintTemplateCreateInput {
  const r = (raw ?? {}) as Record<string, unknown>;
  return {
    name: typeof r.name === 'string' ? r.name : '',
    photoTemplateId: typeof r.photoTemplateId === 'string' ? r.photoTemplateId : null,
    paperKey: typeof r.paperKey === 'string' && r.paperKey ? r.paperKey : '4x6',
    orientation: r.orientation === 'landscape' ? 'landscape' : 'portrait',
    mode: asMode(r.mode),
    cellCount: Number(r.cellCount) > 0 ? Math.floor(Number(r.cellCount)) : 2
  };
}

function asSavePayload(raw: unknown): PrintTemplateSavePayload {
  const base = asCreateInput(raw);
  const r = (raw ?? {}) as Record<string, unknown>;
  const slots: PrintTemplateSlotInput[] = Array.isArray(r.slots)
    ? (r.slots as Array<Record<string, unknown>>).map((s, i) => ({
        x: Number(s.x) || 0,
        y: Number(s.y) || 0,
        width: Number(s.width) || 0,
        height: Number(s.height) || 0,
        rotation: Number(s.rotation) || 0,
        zIndex: Number(s.zIndex) || i
      }))
    : [];
  return { ...base, slots };
}

export function printTemplatesApi(provide: ContextProvider): PhotoBoothApi['printTemplates'] {
  return {
    list: (eventId) => call(provide, 'print', (ctx) => ctx.printTemplates.list(requireId(eventId))),
    get: (id) => call(provide, 'print', (ctx) => ctx.printTemplates.getWithSlots(requireId(id))),
    create: (eventId, input) =>
      call(provide, 'print', (ctx) => ctx.printTemplates.create(requireId(eventId), asCreateInput(input))),
    save: (id, payload) => call(provide, 'print', (ctx) => ctx.printTemplates.save(requireId(id), asSavePayload(payload))),
    delete: (id) =>
      call(provide, 'print', async (ctx) => {
        await ctx.printTemplates.delete(requireId(id));
        return { ok: true } as const;
      })
  };
}
