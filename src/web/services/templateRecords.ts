import { AppError } from '@shared/errors/appError';
import type { TemplateRecord, TemplateSlotRecord } from '@shared/types/entities';
import type { TemplateSlotInput } from '@shared/types/templates';
import { byField, orderedIds } from '../db/repo';

/**
 * Pure helpers shared by the templates service and the template zip: records in
 * the desktop column order, and template.json exactly as TemplateService writes it.
 */

export function templateError(code: string, userMessage: string, action: string, message = userMessage): AppError {
  return new AppError({ code, message, userMessage, action, severity: 'medium', module: 'template' });
}

export const templateDir = (id: string): string => `templates/template_${id}`;

/** Lower-case extension including the dot ('' when there is none), like path.extname. */
export function extOf(name: string): string {
  const slash = name.lastIndexOf('/');
  const dot = name.lastIndexOf('.');
  return dot > slash + 1 ? name.slice(dot).toLowerCase() : '';
}

export function mimeForExt(ext: string): string {
  return ext.toLowerCase() === '.png' ? 'image/png' : 'image/jpeg';
}

export type TemplateFields = Omit<TemplateRecord, 'id' | 'createdAt' | 'updatedAt'>;

export function newTemplate(id: string, fields: TemplateFields): TemplateRecord {
  const now = new Date().toISOString();
  return {
    id,
    name: fields.name,
    type: fields.type,
    baseImagePath: fields.baseImagePath,
    widthPx: fields.widthPx,
    heightPx: fields.heightPx,
    formatLabel: fields.formatLabel,
    isArchived: fields.isArchived,
    createdAt: now,
    updatedAt: now
  };
}

/** Slot rows for `templateId`, ids pre-sorted so the templateId index returns them in input order. */
export function newSlots(templateId: string, inputs: readonly TemplateSlotInput[]): TemplateSlotRecord[] {
  const ids = orderedIds(inputs.length);
  const now = new Date().toISOString();
  return inputs.map((slot, i) => ({
    id: ids[i],
    templateId,
    slotType: slot.slotType,
    slotKey: slot.slotKey,
    x: slot.x,
    y: slot.y,
    width: slot.width,
    height: slot.height,
    rotation: slot.rotation,
    zIndex: slot.zIndex,
    fitMode: slot.fitMode,
    createdAt: now,
    updatedAt: now
  }));
}

/** Desktop getWithSlots order: z_index ASC, ties in insertion order (stable sort). */
export const sortSlots = (slots: TemplateSlotRecord[]): TemplateSlotRecord[] =>
  [...slots].sort(byField('zIndex', 'asc'));

export interface TemplateJson {
  id: string;
  name: string;
  widthPx: number;
  heightPx: number;
  format: string | null;
  slots: Array<{
    id: string;
    type: TemplateSlotRecord['slotType'];
    key: string;
    x: number;
    y: number;
    width: number;
    height: number;
    rotation: number;
    zIndex: number;
    fit: TemplateSlotRecord['fitMode'];
  }>;
}

export function templateJsonOf(template: TemplateRecord, slots: TemplateSlotRecord[]): TemplateJson {
  return {
    id: template.id,
    name: template.name,
    widthPx: template.widthPx,
    heightPx: template.heightPx,
    format: template.formatLabel,
    slots: sortSlots(slots).map((s) => ({
      id: s.id,
      type: s.slotType,
      key: s.slotKey,
      x: s.x,
      y: s.y,
      width: s.width,
      height: s.height,
      rotation: s.rotation,
      zIndex: s.zIndex,
      fit: s.fitMode
    }))
  };
}

export const templateJsonText = (json: TemplateJson): string => JSON.stringify(json, null, 2);

export function templateJsonBlob(template: TemplateRecord, slots: TemplateSlotRecord[]): Blob {
  return new Blob([templateJsonText(templateJsonOf(template, slots))], { type: 'application/json' });
}
