import { AppError } from '@shared/errors/appError';
import type { PrintTemplateRecord, PrintTemplateSlotRecord } from '@shared/types/entities';
import type { PrintTemplateCreateInput, PrintTemplateSavePayload, PrintTemplateWithSlots } from '@shared/types/printTemplates';
import { byField, orderedIds, Repo } from '../db/repo';
import type { WebDb } from '../db/schema';
import { queued, writeTx, type WriteTx } from '../files/fileStore';

type PtTx = WriteTx<'printTemplates' | 'printTemplateSlots'>;

/** ptError of src/main/services/printTemplates/PrintTemplateService.ts. */
function ptError(code: string, userMessage: string, action: string): AppError {
  return new AppError({ code, message: userMessage, userMessage, action, severity: 'medium', module: 'print' });
}

const DEFAULT_NAME = 'Plantilla de impresión';
const cleanName = (name: string): string => name.trim().slice(0, 90) || DEFAULT_NAME;
const cleanCells = (count: number): number => Math.max(1, Math.floor(count));

/**
 * Port of PrintTemplateService over IndexedDB (per-event print templates). The
 * record lives in printTemplates; manual slots (custom mode) in printTemplateSlots,
 * which has no timestamps. A save replaces record and slots in one transaction.
 */
export class WebPrintTemplatesService {
  private readonly db: WebDb;
  private readonly templates: Repo<'printTemplates'>;
  private readonly slots: Repo<'printTemplateSlots'>;

  constructor(db: WebDb) {
    this.db = db;
    this.templates = new Repo(db, 'printTemplates', { module: 'print' });
    this.slots = new Repo(db, 'printTemplateSlots', { module: 'print', timestamps: 'none' });
  }

  /** The event's templates, most recently updated first (ORDER BY updated_at DESC). */
  list(eventId: string): Promise<PrintTemplateRecord[]> {
    return this.templates.listByIndex('eventId', eventId, byField('updatedAt', 'desc'));
  }

  async getWithSlots(id: string): Promise<PrintTemplateWithSlots> {
    const template = await this.templates.get(id);
    if (!template) {
      throw ptError('PRINT_TEMPLATE_MISSING', 'No se encontró la plantilla de impresión.', 'Actualiza la lista.');
    }
    return { template, slots: await this.readSlots(id) };
  }

  /** ORDER BY z_index ASC; ties keep insertion order (slot ids are written sorted, see orderedIds). */
  private async readSlots(printTemplateId: string): Promise<PrintTemplateSlotRecord[]> {
    const rows = await this.slots.listByIndex('printTemplateId', printTemplateId);
    return rows.sort(byField('zIndex', 'asc'));
  }

  async create(eventId: string, input: PrintTemplateCreateInput): Promise<PrintTemplateRecord> {
    if (!eventId) {
      throw ptError('INVALID_ARGUMENT', 'Falta el evento.', 'Selecciona un evento activo.');
    }
    return this.templates.create({
      eventId,
      name: cleanName(input.name),
      photoTemplateId: input.photoTemplateId,
      paperKey: input.paperKey,
      orientation: input.orientation,
      mode: input.mode,
      cellCount: cleanCells(input.cellCount)
    });
  }

  async save(id: string, payload: PrintTemplateSavePayload): Promise<PrintTemplateWithSlots> {
    const existing = await this.templates.get(id);
    if (!existing) {
      throw ptError('PRINT_TEMPLATE_MISSING', 'La plantilla de impresión ya no existe.', 'Crea una nueva.');
    }
    const record = this.templates.merge(existing, {
      name: cleanName(payload.name),
      photoTemplateId: payload.photoTemplateId,
      paperKey: payload.paperKey,
      orientation: payload.orientation,
      mode: payload.mode,
      cellCount: cleanCells(payload.cellCount)
    });
    const ids = orderedIds(payload.slots.length);
    const slots = payload.slots.map((slot, i) =>
      this.slots.newRecord({ id: ids[i], printTemplateId: id, ...slot })
    );
    await this.inTx(async (tx) => {
      queued(tx.objectStore('printTemplates').put(record));
      await this.queueSlotRemoval(tx, id);
      for (const slot of slots) queued(tx.objectStore('printTemplateSlots').put(slot));
    });
    return this.getWithSlots(id);
  }

  /** Removes the template and its slots; a missing id is not an error (as on desktop). */
  async delete(id: string): Promise<void> {
    if (!(await this.templates.get(id))) return;
    await this.inTx(async (tx) => {
      await this.queueSlotRemoval(tx, id);
      queued(tx.objectStore('printTemplates').delete(id));
    });
  }

  /** One strict transaction over both stores; resolves only once it committed. */
  private async inTx(body: (tx: PtTx) => Promise<void>): Promise<void> {
    const tx = writeTx(this.db, ['printTemplates', 'printTemplateSlots']);
    // Observed now so an early failure (which aborts the tx) is never an unhandled rejection.
    tx.done.catch(() => undefined);
    await body(tx);
    await tx.done;
  }

  private async queueSlotRemoval(tx: PtTx, printTemplateId: string): Promise<void> {
    const store = tx.objectStore('printTemplateSlots');
    for (const key of await store.index('printTemplateId').getAllKeys(printTemplateId)) queued(store.delete(key));
  }
}
