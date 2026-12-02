import type { EventInput } from '@shared/types/events';
import type { EventRecord } from '@shared/types/entities';
import type { KvSettings } from '../db/kvSettings';
import { byField, Repo } from '../db/repo';
import type { WebDb } from '../db/schema';
import { putInTx, queued, writeTx, type WriteTx } from '../files/fileStore';
import { ACTIVE_EVENT_KEY, invalidEvent, readyKey, validateEventInput } from './eventRules';

type EventFields = Omit<EventRecord, 'id' | 'createdAt' | 'updatedAt' | 'status' | 'webEventFolio'>;

/** The fields create() and update() take from a validated input (EventService does the same). */
function fieldsFrom(input: EventInput): EventFields {
  return {
    name: input.name.trim(),
    eventType: input.eventType,
    eventDate: input.eventDate,
    clientReference: input.clientReference?.trim() || null,
    templateId: input.templateId,
    defaultPhotoCount: input.defaultPhotoCount,
    defaultCopies: input.defaultCopies,
    qrEnabled: input.qrEnabled ? 1 : 0,
    qrLink: input.qrEnabled ? (input.qrLink?.trim() ?? null) : null,
    enablePhotos: input.enablePhotos ? 1 : 0,
    enableVideos: input.enableVideos ? 1 : 0,
    webUploadEnabled: input.webUploadEnabled ? 1 : 0,
    videoTemplateId: input.videoTemplateId
  };
}

/** A new event with its keys in the desktop `events` column order (so event.json matches byte for byte). */
function newEvent(fields: EventFields): EventRecord {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    name: fields.name,
    eventType: fields.eventType,
    eventDate: fields.eventDate,
    clientReference: fields.clientReference,
    templateId: fields.templateId,
    defaultPhotoCount: fields.defaultPhotoCount,
    defaultCopies: fields.defaultCopies,
    qrEnabled: fields.qrEnabled,
    qrLink: fields.qrLink,
    status: 'active',
    createdAt: now,
    updatedAt: now,
    enablePhotos: fields.enablePhotos,
    enableVideos: fields.enableVideos,
    webUploadEnabled: fields.webUploadEnabled,
    webEventFolio: null,
    videoTemplateId: fields.videoTemplateId
  };
}

/** events/event_<id>/event.json exactly as EventService.writeEventJson writes it. */
function eventJson(event: EventRecord): Blob {
  return new Blob([JSON.stringify(event, null, 2)], { type: 'application/json' });
}

/**
 * Port of EventService over IndexedDB: the row and its event.json are written in
 * one strict transaction. The active event and the "ready" flag use the desktop
 * settings keys. List order = desktop (active only, updatedAt DESC).
 */
export class WebEventsService {
  private readonly db: WebDb;
  private readonly kv: KvSettings;
  readonly repo: Repo<'events'>;

  constructor(db: WebDb, kv: KvSettings) {
    this.db = db;
    this.kv = kv;
    this.repo = new Repo(db, 'events', { module: 'event', notFoundMessage: 'El evento ya no existe.' });
  }

  /** Data-root-relative folder of an event. */
  eventDir(eventId: string): string {
    return `events/event_${eventId}`;
  }

  /** Queues the row and its event.json in `tx` (the Blob is built synchronously, no await). */
  private putEvent(tx: WriteTx<'events' | 'files'>, event: EventRecord): void {
    queued(tx.objectStore('events').put(event));
    putInTx(tx, `${this.eventDir(event.id)}/event.json`, eventJson(event));
  }

  async create(input: EventInput): Promise<EventRecord> {
    validateEventInput(input);
    const event = newEvent(fieldsFrom(input));
    const tx = writeTx(this.db, ['events', 'files']);
    this.putEvent(tx, event);
    await tx.done;
    await this.setActive(event.id);
    return event;
  }

  /**
   * Read, merge and write in ONE transaction, so a concurrent archive() or folio
   * write commits wholly before the read or after the write: fields outside
   * EventInput (status, webEventFolio, createdAt) are never put back stale. This is
   * the browser twin of the desktop's column-specific UPDATE. Every later partial
   * event write must follow the same pattern.
   */
  async update(id: string, input: EventInput): Promise<EventRecord> {
    validateEventInput(input);
    const fields = fieldsFrom(input);
    const tx = writeTx(this.db, ['events', 'files']);
    const existing = await tx.objectStore('events').get(id);
    if (!existing) {
      tx.abort();
      await tx.done.catch(() => undefined);
      throw invalidEvent('El evento ya no existe.');
    }
    const event = this.repo.merge(existing, fields);
    this.putEvent(tx, event);
    await tx.done;
    return event;
  }

  async archive(id: string): Promise<EventRecord> {
    const event = await this.repo.update(id, { status: 'archived' });
    if (this.kv.get(ACTIVE_EVENT_KEY) === id) this.kv.set(ACTIVE_EVENT_KEY, '');
    return event;
  }

  /** Active events, most recently updated first. */
  list(): Promise<EventRecord[]> {
    return this.repo.listByIndex('status', 'active', byField('updatedAt', 'desc'));
  }

  async getActive(): Promise<EventRecord | null> {
    const id = this.kv.get(ACTIVE_EVENT_KEY);
    if (!id) return null;
    const event = await this.repo.get(id);
    return event && event.status === 'active' ? event : null;
  }

  async setActive(id: string): Promise<EventRecord> {
    const event = await this.repo.get(id);
    if (!event) throw invalidEvent('El evento ya no existe.');
    if (event.status !== 'active') throw invalidEvent('No se puede activar un evento archivado.');
    this.kv.set(ACTIVE_EVENT_KEY, id);
    return event;
  }

  /** Pre-event "ready" flag set from Diagnóstico, shown on the Dashboard. */
  markReady(id: string): void {
    this.kv.set(readyKey(id), '1');
  }

  isReady(id: string): boolean {
    return this.kv.get(readyKey(id)) === '1';
  }
}
