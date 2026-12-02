import type { TemplateRecord, TemplateSlotRecord } from '@shared/types/entities';
import type { TemplateSavePayload, TemplateValidation, TemplateWithSlots } from '@shared/types/templates';
import { validateTemplate } from '@main/services/templates/validateTemplate';
import { byField, Repo } from '../db/repo';
import type { WebDb } from '../db/schema';
import { getBlob, getObjectUrl, putFile, putInTx, queued, removePrefixInTx, writeTx } from '../files/fileStore';
import { readImageSize } from '../files/imageSize';
import {
  extOf,
  mimeForExt,
  newSlots,
  newTemplate,
  sortSlots,
  templateDir,
  templateError,
  templateJsonBlob,
  type TemplateFields
} from './templateRecords';

const ALLOWED_EXT = ['.png', '.jpg', '.jpeg'];

const missingTemplate = () =>
  templateError('TEMPLATE_FILE_MISSING', 'No se encontró la plantilla.', 'Vuelve a cargar la plantilla o selecciona otra.');
const missingFile = () =>
  templateError(
    'TEMPLATE_FILE_MISSING',
    'No se encontró el archivo de la plantilla.',
    'Vuelve a cargar la plantilla o selecciona otra.'
  );

/** A template plus everything stored for it, ready to be written in one transaction. */
export interface TemplateWrite {
  template: TemplateRecord;
  slots: TemplateSlotRecord[];
  image?: Blob;
}

/**
 * Port of TemplateService + templates.handlers over IndexedDB. Files keep the
 * desktop layout: templates/template_<id>/template.<png|jpg> and template.json.
 * Rows and files of one operation are written in one strict transaction.
 */
export class WebTemplatesService {
  private readonly db: WebDb;
  readonly templates: Repo<'templates'>;

  constructor(db: WebDb) {
    this.db = db;
    this.templates = new Repo(db, 'templates', { module: 'template', notFoundMessage: 'No se encontró la plantilla.' });
  }

  /** Non-archived templates, most recently updated first. */
  async list(): Promise<TemplateRecord[]> {
    const all = await this.templates.list(byField('updatedAt', 'desc'));
    return all.filter((t) => t.isArchived === 0);
  }

  private async slotsOf(id: string): Promise<TemplateSlotRecord[]> {
    return sortSlots(await this.db.getAllFromIndex('templateSlots', 'templateId', id));
  }

  async getWithSlots(id: string): Promise<TemplateWithSlots> {
    const template = await this.templates.get(id);
    if (!template) throw missingTemplate();
    return { template, slots: await this.slotsOf(id) };
  }

  /** Object URL of the full-resolution base image (cached per path, revoked on change). */
  async getImageUrl(id: string): Promise<string> {
    const template = await this.templates.get(id);
    if (!template?.baseImagePath) {
      throw templateError('TEMPLATE_FILE_MISSING', 'La plantilla no tiene imagen base.', 'Vuelve a importar la imagen.');
    }
    const url = await getObjectUrl(this.db, template.baseImagePath);
    if (!url) throw missingFile();
    return url;
  }

  /** Writes rows, the image (if given) and template.json atomically; old slots are replaced. */
  async write({ template, slots, image }: TemplateWrite): Promise<void> {
    const json = templateJsonBlob(template, slots);
    const tx = writeTx(this.db, ['templates', 'templateSlots', 'files']);
    const slotStore = tx.objectStore('templateSlots');
    const oldKeys = await slotStore.index('templateId').getAllKeys(template.id);
    for (const key of oldKeys) queued(slotStore.delete(key));
    queued(tx.objectStore('templates').put(template));
    for (const slot of slots) queued(slotStore.put(slot));
    if (image && template.baseImagePath) putInTx(tx, template.baseImagePath, image);
    putInTx(tx, `${templateDir(template.id)}/template.json`, json);
    await tx.done;
  }

  /** Slot-less draft from a picked PNG/JPG (no template.json yet, as on desktop). */
  async createFromFile(file: Blob, fileName: string): Promise<TemplateRecord> {
    const ext = extOf(fileName);
    if (!ALLOWED_EXT.includes(ext)) {
      throw templateError('TEMPLATE_INVALID', 'Formato no soportado. Usa PNG o JPG.', 'Selecciona una imagen PNG o JPG.');
    }
    const dims = await readImageSize(file);
    if (!dims) {
      throw templateError(
        'TEMPLATE_INVALID',
        'No se pudieron leer las dimensiones de la imagen.',
        'Usa una imagen PNG o JPG válida.'
      );
    }
    const id = crypto.randomUUID();
    const stored = ext === '.jpeg' ? '.jpg' : ext;
    const template = newTemplate(id, {
      name: fileName.slice(0, fileName.length - ext.length).slice(0, 80) || 'Plantilla',
      type: 'image_slots',
      baseImagePath: `${templateDir(id)}/template${stored}`,
      widthPx: dims.width,
      heightPx: dims.height,
      formatLabel: null,
      isArchived: 0
    });
    const image = new Blob([file], { type: mimeForExt(stored) });
    const tx = writeTx(this.db, ['templates', 'files']);
    putInTx(tx, template.baseImagePath as string, image);
    queued(tx.objectStore('templates').put(template));
    await tx.done;
    return template;
  }

  async validate(id: string, payload: TemplateSavePayload): Promise<TemplateValidation> {
    const template = await this.templates.get(id);
    if (!template) return { valid: false, errors: ['La plantilla ya no existe.'] };
    return validateTemplate(payload.name, template.widthPx, template.heightPx, payload.slots);
  }

  async save(id: string, payload: TemplateSavePayload): Promise<TemplateWithSlots> {
    const existing = await this.templates.get(id);
    if (!existing) throw templateError('TEMPLATE_FILE_MISSING', 'La plantilla ya no existe.', 'Crea una nueva plantilla.');
    const validation = validateTemplate(payload.name, existing.widthPx, existing.heightPx, payload.slots);
    if (!validation.valid) {
      const errors = validation.errors.join(' ');
      throw templateError('TEMPLATE_INVALID', 'La plantilla está incompleta.', errors, errors);
    }
    const template = this.templates.merge(existing, { name: payload.name.trim(), formatLabel: payload.formatLabel });
    const slots = newSlots(id, payload.slots);
    await this.write({ template, slots });
    return { template, slots: sortSlots(slots) };
  }

  /** Deletes rows and the folder; unassigns events (without touching their updatedAt, as on desktop). */
  async delete(id: string): Promise<{ affectedEvents: number }> {
    if (!(await this.templates.get(id))) {
      throw templateError('TEMPLATE_FILE_MISSING', 'La plantilla ya no existe.', 'Actualiza la lista.');
    }
    const tx = writeTx(this.db, ['events', 'templates', 'templateSlots', 'files']);
    const events = tx.objectStore('events');
    const assigned = (await events.getAll()).filter((event) => event.templateId === id);
    for (const event of assigned) queued(events.put({ ...event, templateId: null }));
    const slotStore = tx.objectStore('templateSlots');
    for (const key of await slotStore.index('templateId').getAllKeys(id)) queued(slotStore.delete(key));
    queued(tx.objectStore('templates').delete(id));
    await removePrefixInTx(tx, templateDir(id));
    await tx.done;
    return { affectedEvents: assigned.length };
  }

  /** The base image Blob and its stored extension, or TEMPLATE_FILE_MISSING. */
  async imageOf(template: TemplateRecord): Promise<{ blob: Blob; ext: string }> {
    if (!template.baseImagePath) {
      throw templateError('TEMPLATE_FILE_MISSING', 'La plantilla no tiene imagen base.', 'Vuelve a importarla.');
    }
    const blob = await getBlob(this.db, template.baseImagePath);
    if (!blob) throw missingFile();
    return { blob, ext: extOf(template.baseImagePath) };
  }

  async duplicate(id: string): Promise<TemplateRecord> {
    const { template, slots } = await this.getWithSlots(id);
    const { blob, ext } = await this.imageOf(template);
    const newId = crypto.randomUUID();
    const fields: TemplateFields = {
      name: `${template.name} (copia)`.slice(0, 90),
      type: template.type,
      baseImagePath: `${templateDir(newId)}/template${ext}`,
      widthPx: template.widthPx,
      heightPx: template.heightPx,
      formatLabel: template.formatLabel,
      isArchived: 0
    };
    const copy = newTemplate(newId, fields);
    await this.write({ template: copy, slots: newSlots(newId, slots), image: blob });
    return copy;
  }

  /** Rewrites template.json (as exportTemplate does first) and returns what the zip needs. */
  async exportParts(id: string): Promise<TemplateWithSlots & { image: Uint8Array; ext: string }> {
    const { template, slots } = await this.getWithSlots(id);
    const { blob, ext } = await this.imageOf(template);
    await putFile(this.db, `${templateDir(id)}/template.json`, templateJsonBlob(template, slots));
    return { template, slots, image: new Uint8Array(await blob.arrayBuffer()), ext };
  }

  /** True when `id` is not used by a local template (an imported zip may keep its id). */
  async isFreeId(id: string): Promise<boolean> {
    return (await this.templates.get(id)) === null;
  }
}
