import { strFromU8, strToU8, unzipSync, zipSync, type Unzipped } from 'fflate';
import type { TemplateRecord, TemplateSlotRecord } from '@shared/types/entities';
import type { TemplateSlotInput } from '@shared/types/templates';
import { toAppError, type AppError } from '@shared/errors/appError';
import { storageError } from '../files/fileStore';
import { headerImageSize } from '../files/imageSize';
import { logError } from '../logging/ringLog';
import { showNotice } from '../pwa/banner';
import {
  extOf,
  mimeForExt,
  newSlots,
  newTemplate,
  templateError,
  templateJsonOf,
  templateJsonText
} from '../services/templateRecords';
import type { WebTemplatesService } from '../services/templatesService';

/**
 * Template zips in the desktop format (TemplateService.exportTemplate / importTemplate):
 * template.<png|jpg> + template.json {id, name, widthPx, heightPx, format, slots[...]}.
 * Zips move both ways between the laptop and the browser.
 */

/** Largest base image accepted from a template zip (declared, uncompressed). */
const MAX_ENTRY_BYTES = 100 * 1024 * 1024;
/** Largest template.json accepted (a real one is a few KB). */
const MAX_JSON_BYTES = 5 * 1024 * 1024;
/** Larger files are rejected before they are read into memory (e.g. an event export picked by mistake). */
export const MAX_ZIP_BYTES = 250 * 1024 * 1024;
const IMAGE_ENTRY = /template\.(png|jpe?g)$/i;
const isJsonEntry = (name: string): boolean => name.endsWith('template.json');
/** Ids that are safe inside a data path (desktop ids are UUIDs). */
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const SLOT_TYPES: readonly string[] = ['photo', 'qr', 'text', 'logo', 'decoration'];
const FIT_MODES: readonly string[] = ['cover', 'contain', 'stretch'];

/** template_export_<name>.zip, with the desktop's file-name sanitizing. */
export function exportFileName(templateName: string): string {
  const safe = templateName.replace(/[^a-z0-9_-]+/gi, '_').slice(0, 60) || 'plantilla';
  return `template_export_${safe}.zip`;
}

export interface TemplateZipParts {
  template: TemplateRecord;
  slots: TemplateSlotRecord[];
  image: Uint8Array;
  ext: string;
}

/** Same two entries adm-zip writes on the desktop; the image is stored, the json deflated. */
export function buildTemplateZip({ template, slots, image, ext }: TemplateZipParts): Uint8Array<ArrayBuffer> {
  return zipSync({
    [`template${ext}`]: [image, { level: 0 }],
    'template.json': strToU8(templateJsonText(templateJsonOf(template, slots)))
  });
}

export interface ParsedTemplateZip {
  /** template.json id when it is path-safe, else null. */
  id: string | null;
  name: string;
  widthPx: number;
  heightPx: number;
  formatLabel: string | null;
  ext: '.png' | '.jpg';
  image: Uint8Array<ArrayBuffer>;
  slots: TemplateSlotInput[];
}

const notATemplate = (): AppError =>
  templateError('TEMPLATE_INVALID', 'El archivo no es una plantilla válida.', 'Usa un .zip exportado por la app.');

const positive = (value: unknown): number | null => (typeof value === 'number' && value > 0 ? value : null);

/**
 * Inflates only the FIRST template.json and the FIRST template image within their
 * declared-size caps (the ones parseTemplateZip uses, like the desktop's find()),
 * so extra matching entries cannot make the tab inflate hundreds of MB.
 */
export function unzipTemplate(bytes: Uint8Array): Unzipped {
  if (bytes.byteLength > MAX_ZIP_BYTES) throw notATemplate();
  let hasJson = false;
  let hasImage = false;
  try {
    return unzipSync(bytes, {
      filter: (file) => {
        if (!hasJson && isJsonEntry(file.name) && file.originalSize <= MAX_JSON_BYTES) {
          hasJson = true;
          return true;
        }
        if (!hasImage && IMAGE_ENTRY.test(file.name) && file.originalSize <= MAX_ENTRY_BYTES) {
          hasImage = true;
          return true;
        }
        return false;
      }
    });
  } catch {
    throw notATemplate();
  }
}

/** Mirrors importTemplate's slot coercion (type/key/fit fallbacks, numbers default to 0). */
function slotFrom(raw: unknown): TemplateSlotInput {
  const slot = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const fit = slot.fit ?? slot.fitMode;
  return {
    slotType: (SLOT_TYPES.includes(slot.type as string) ? slot.type : 'photo') as TemplateSlotInput['slotType'],
    slotKey: String(slot.key ?? slot.slotKey ?? crypto.randomUUID().slice(0, 8)),
    x: Number(slot.x) || 0,
    y: Number(slot.y) || 0,
    width: Number(slot.width) || 0,
    height: Number(slot.height) || 0,
    rotation: Number(slot.rotation) || 0,
    zIndex: Number(slot.zIndex) || 0,
    fitMode: (FIT_MODES.includes(fit as string) ? fit : 'cover') as TemplateSlotInput['fitMode']
  };
}

/** The checks and Spanish messages of TemplateService.importTemplate. */
export function parseTemplateZip(bytes: Uint8Array): ParsedTemplateZip {
  const entries = unzipTemplate(bytes);
  const names = Object.keys(entries);
  const jsonName = names.find(isJsonEntry);
  const imageName = names.find((name) => IMAGE_ENTRY.test(name));
  if (!jsonName || !imageName) throw notATemplate();

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(strFromU8(entries[jsonName])) as Record<string, unknown>;
  } catch {
    throw notATemplate();
  }
  if (typeof parsed !== 'object' || parsed === null) throw notATemplate();

  const image = entries[imageName].slice();
  const dims = headerImageSize(image.buffer);
  const widthPx = positive(parsed.widthPx) ?? dims?.width ?? 0;
  const heightPx = positive(parsed.heightPx) ?? dims?.height ?? 0;
  if (!(widthPx > 0) || !(heightPx > 0)) {
    throw templateError('TEMPLATE_INVALID', 'La plantilla importada no tiene dimensiones.', 'Reexporta la plantilla.');
  }
  return {
    id: typeof parsed.id === 'string' && SAFE_ID.test(parsed.id) ? parsed.id : null,
    name: (typeof parsed.name === 'string' ? parsed.name : 'Plantilla importada').slice(0, 90),
    widthPx,
    heightPx,
    formatLabel: typeof parsed.format === 'string' ? parsed.format : null,
    ext: extOf(imageName) === '.png' ? '.png' : '.jpg',
    image,
    slots: Array.isArray(parsed.slots) ? parsed.slots.map(slotFrom) : []
  };
}

/**
 * Imports one zip. The template.json id is kept when no local template uses it, so
 * imported events keep pointing at it; otherwise a new UUID is minted.
 */
export async function importTemplateZip(service: WebTemplatesService, bytes: Uint8Array): Promise<TemplateRecord> {
  const parsed = parseTemplateZip(bytes);
  const id = parsed.id && (await service.isFreeId(parsed.id)) ? parsed.id : crypto.randomUUID();
  const template = newTemplate(id, {
    name: parsed.name,
    type: 'image_slots',
    baseImagePath: `templates/template_${id}/template${parsed.ext}`,
    widthPx: parsed.widthPx,
    heightPx: parsed.heightPx,
    formatLabel: parsed.formatLabel,
    isArchived: 0
  });
  const image = new Blob([parsed.image], { type: mimeForExt(parsed.ext) });
  await service.write({ template, slots: newSlots(id, parsed.slots), image });
  return template;
}

/**
 * Multi-select import: every valid zip is imported; returns the last one. When none
 * imports, the first failure is thrown (the desktop message). When only some do,
 * the last imported one is returned as success, so the Plantillas screen reloads
 * its list (it only reloads on ok), and the partial failure goes to Diagnóstico
 * and to an on-screen notice.
 */
export async function importTemplateZips(
  service: WebTemplatesService,
  files: readonly Blob[]
): Promise<TemplateRecord | null> {
  let last: TemplateRecord | null = null;
  const failures: unknown[] = [];
  for (const file of files) {
    try {
      if (file.size > MAX_ZIP_BYTES) throw notATemplate();
      last = await importTemplateZip(service, new Uint8Array(await file.arrayBuffer()));
    } catch (err) {
      failures.push(err);
    }
  }
  if (failures.length === 0) return last;
  if (last === null) throw failures[0];
  reportPartialImport(files.length - failures.length, files.length, failures[0]);
  return last;
}

function reportPartialImport(imported: number, total: number, firstFailure: unknown): void {
  const reason = toAppError(storageError(firstFailure) ?? firstFailure, 'template').userMessage;
  const partial = templateError(
    'TEMPLATE_IMPORT_PARTIAL',
    `Se importaron ${imported} de ${total} plantillas. ${reason}`,
    'Revisa los archivos que faltaron e impórtalos de nuevo.'
  );
  logError(partial.toPayload());
  showNotice('pbs-template-import', `${partial.userMessage} ${partial.action}`);
}
