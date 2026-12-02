import { AppError } from '@shared/errors/appError';
import type { EventRecord, SessionOutputRecord, SessionPhotoRecord, SessionRecord } from '@shared/types/entities';
import { byField, thenBy } from '../db/repo';
import type { FileRecord, WebDb } from '../db/schema';
import { listPrefix } from '../files/fileStore';
import { publicSession } from '../services/sessionRecords';
import { StreamingZip, type ZipSink } from './zipWriter';

/**
 * Event backup zips with the exact layout of the desktop BackupService:
 * manifest.json {schemaVersion, exportedAt, event, sessions, photos, outputs}
 * (JSON.stringify(manifest, null, 2)) + event/<everything under events/event_<id>/>.
 */

/**
 * The desktop LATEST_SCHEMA_VERSION, as a literal: src/main/services/database/migrate.ts
 * is not browser code. eventZip.spec pins the two together.
 */
export const EVENT_SCHEMA_VERSION = 4;

export interface EventManifest {
  schemaVersion: number;
  exportedAt: string;
  event: EventRecord;
  sessions: SessionRecord[];
  photos: SessionPhotoRecord[];
  outputs: SessionOutputRecord[];
}

export function backupError(userMessage: string, action: string, code = 'BACKUP_FAILED'): AppError {
  return new AppError({ code, message: userMessage, userMessage, action, severity: 'medium', module: 'storage' });
}

/** event_export_<name> as the desktop save dialog names it (without .zip). */
export function exportBaseName(eventName: string | null | undefined): string {
  const safe = (eventName ?? 'evento').replace(/[^a-z0-9_-]+/gi, '_').slice(0, 50);
  return `event_export_${safe}`;
}

export const eventDir = (eventId: string): string => `events/event_${eventId}`;

/** What the save dialog needs: the event, its stored files and their size (no manifest yet). */
export interface EventFilesPlan {
  event: EventRecord;
  baseName: string;
  /** Every stored file under events/event_<id>/ (Blob handles; bytes are read while writing). */
  files: FileRecord[];
  /** Estimated export size; the manifest adds a little once built. */
  totalBytes: number;
}

export interface EventExportPlan extends EventFilesPlan {
  manifestJson: string;
}

const byCreated = <T extends { createdAt: string; id: string }>() =>
  thenBy<T>(byField<T, 'createdAt'>('createdAt', 'asc'), byField<T, 'id'>('id', 'asc'));

/** Rows of one session, in the desktop insertion order (createdAt, then id). */
async function sessionRows(db: WebDb, sessionId: string) {
  const [photos, outputs] = await Promise.all([
    db.getAllFromIndex('sessionPhotos', 'sessionId', sessionId),
    db.getAllFromIndex('sessionOutputs', 'sessionId', sessionId)
  ]);
  return { photos: photos.sort(byCreated()), outputs: outputs.sort(byCreated()) };
}

/**
 * The quick part, before the save dialog opens (the click's user activation lasts
 * only a few seconds): one read of the event and one range read of its files,
 * which gives the size estimate (zip vs folder). No file bytes are read.
 */
export async function planEventFiles(db: WebDb, eventId: string): Promise<EventFilesPlan> {
  const event = await db.get('events', eventId);
  if (!event) throw backupError('El evento ya no existe.', 'Actualiza la lista de eventos.');
  const files = await listPrefix(db, eventDir(eventId));
  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  return { event, baseName: exportBaseName(event.name), files, totalBytes };
}

/** The manifest (sessions, photos and outputs in desktop order), built once the dialog is answered. */
export async function completeEventPlan(db: WebDb, plan: EventFilesPlan): Promise<EventExportPlan> {
  const eventId = plan.event.id;
  const sessions = (await db.getAllFromIndex('sessions', 'eventId', eventId)).sort(byCreated());
  const rows = await Promise.all(sessions.map((session) => sessionRows(db, session.id)));
  const manifest: EventManifest = {
    schemaVersion: EVENT_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    event: plan.event,
    sessions: sessions.map(publicSession),
    photos: rows.flatMap((row) => row.photos),
    outputs: rows.flatMap((row) => row.outputs)
  };
  const manifestJson = JSON.stringify(manifest, null, 2);
  return { ...plan, manifestJson, totalBytes: plan.totalBytes + manifestJson.length };
}

/** Everything an export needs, without touching any file's bytes. */
export async function planEventExport(db: WebDb, eventId: string): Promise<EventExportPlan> {
  return completeEventPlan(db, await planEventFiles(db, eventId));
}

/** event/<path below events/event_<id>/>: the zip (and folder) name of a stored file. */
export function exportEntryName(plan: EventExportPlan, file: FileRecord): string {
  return `event/${file.path.slice(eventDir(plan.event.id).length + 1)}`;
}

const isJson = (path: string): boolean => path.toLowerCase().endsWith('.json');

/** Streams the whole event into `sink`: manifest first, then one file at a time. */
export async function writeEventZip(plan: EventExportPlan, sink: ZipSink): Promise<void> {
  const zip = new StreamingZip(sink);
  try {
    await zip.addText('manifest.json', plan.manifestJson);
    for (const file of plan.files) {
      await zip.addBlob(exportEntryName(plan, file), file.blob, { deflate: isJson(file.path), mtime: file.updatedAt });
    }
    await zip.finish();
  } catch (err) {
    await sink.abort();
    throw err;
  }
}
