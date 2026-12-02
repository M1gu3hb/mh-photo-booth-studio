import type { EventRecord, SessionOutputRecord, SessionPhotoRecord } from '@shared/types/entities';
import { orderedIds } from '../db/repo';
import type { WebDb, WebSessionRecord } from '../db/schema';
import { assertDataPath, putInTx, queued, storageFullError, writeTx } from '../files/fileStore';
import { backupError, eventDir, type EventManifest } from './eventZip';
import { readZipDirectory, readZipEntry, ZipChecksumError, ZipEntryTooLargeError, type ZipEntry } from './zipReader';

/**
 * backup.importEvent for the browser: the twin of BackupService.importEvent, with
 * a zip-slip guard and two deliberate differences (final spec §8): the event KEEPS
 * its web folio (new photos land on the page already shared) and sessions get
 * origin 'import' so they are never re-published.
 */

/** Largest single entry accepted (a long video). */
export const MAX_ENTRY_BYTES = 600 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 64 * 1024 * 1024;

const notAnEvent = () =>
  backupError('El archivo no es un evento exportado.', 'Usa un .zip exportado por la app.', 'BACKUP_INVALID');
const unsafeEntry = () =>
  backupError('El archivo contiene rutas no permitidas y no se importó.', 'Usa un .zip exportado por la app.', 'BACKUP_UNSAFE_PATH');
const tooLarge = () =>
  backupError('Un archivo dentro del evento es demasiado grande (máx. 600 MB).', 'Exporta el evento sin ese video.', 'BACKUP_TOO_LARGE');
const damaged = () =>
  backupError(
    'El archivo del evento está dañado y no se importó.',
    'Cópialo otra vez desde la memoria USB o vuelve a exportarlo.',
    'BACKUP_CORRUPT'
  );

/** Free space as the browser reports it (navigator.storage.estimate); null when unknown. */
export type StorageEstimator = () => Promise<{ quota?: number; usage?: number } | null>;

const browserEstimate: StorageEstimator = async () =>
  typeof navigator !== 'undefined' && navigator.storage?.estimate ? navigator.storage.estimate() : null;

/** Fails fast, before anything is inflated, when the event cannot fit in the browser's storage. */
async function assertRoomFor(bytes: number, estimate: StorageEstimator): Promise<void> {
  const info = await estimate().catch(() => null);
  if (!info || typeof info.quota !== 'number') return;
  const free = info.quota - (info.usage ?? 0);
  if (bytes > free) throw storageFullError(`event import needs ${bytes} bytes, ${free} free`);
}

/** Zip-slip guard: no '..' (or '.'/empty) segment, no leading '/', no drive letter, no backslash. */
export function isSafeEntryName(name: string): boolean {
  const body = name.endsWith('/') ? name.slice(0, -1) : name;
  return (
    body.length > 0 &&
    !name.includes('\\') &&
    !name.includes('\0') &&
    !name.startsWith('/') &&
    !/^[A-Za-z]:/.test(name) &&
    body.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..')
  );
}

const isEventFile = (entry: ZipEntry): boolean => !entry.isDirectory && entry.name.startsWith('event/');

const str = (value: unknown, fallback: string | null = null): string | null => (typeof value === 'string' ? value : fallback);
const num = (value: unknown, fallback: number | null = null): number | null => (typeof value === 'number' ? value : fallback);
const list = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null) : [];

/** The manifest as the desktop writes it; anything structurally off is "not an event". */
export function parseManifest(text: string): EventManifest {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw notAnEvent();
  }
  const manifest = raw as Partial<Record<keyof EventManifest, unknown>> | null;
  const event = manifest?.event as Record<string, unknown> | undefined;
  if (typeof event !== 'object' || event === null || typeof event.id !== 'string' || typeof event.name !== 'string') {
    throw notAnEvent();
  }
  return {
    schemaVersion: num(manifest?.schemaVersion, 0) as number,
    exportedAt: str(manifest?.exportedAt, '') as string,
    event: event as unknown as EventRecord,
    sessions: list(manifest?.sessions) as unknown as EventManifest['sessions'],
    photos: list(manifest?.photos) as unknown as EventManifest['photos'],
    outputs: list(manifest?.outputs) as unknown as EventManifest['outputs']
  };
}

export interface ImportedFile {
  /** Path below event/ in the zip, e.g. originals/session_<old>/photo_01.jpg. */
  rel: string;
  blob: Blob;
}

export interface ImportPlan {
  event: EventRecord;
  sessions: WebSessionRecord[];
  photos: SessionPhotoRecord[];
  outputs: SessionOutputRecord[];
  files: Array<{ path: string; blob: Blob }>;
}

/**
 * New ids and remapped paths exactly like BackupService.importEvent (first
 * `event_<old>` and each `session_<old>` replaced). A remapped path that does not
 * land inside the new event folder is dropped instead of pointing elsewhere.
 */
export function buildImportPlan(manifest: EventManifest, files: ImportedFile[], keepTemplate: boolean): ImportPlan {
  const old = manifest.event;
  const eventId = crypto.randomUUID();
  const sessionMap = new Map<string, string>();
  for (const s of manifest.sessions) if (typeof s.id === 'string') sessionMap.set(s.id, crypto.randomUUID());
  const renameSessions = (path: string): string => {
    let next = path;
    for (const [oldId, newId] of sessionMap) next = next.replace(`session_${oldId}`, `session_${newId}`);
    return next;
  };
  const root = `${eventDir(eventId)}/`;
  const remap = (path: unknown): string | null => {
    if (typeof path !== 'string' || !path) return null;
    const next = renameSessions(path.replace(`event_${old.id}`, `event_${eventId}`));
    try {
      assertDataPath(next);
    } catch {
      return null;
    }
    return next.startsWith(root) ? next : null;
  };
  const now = new Date().toISOString();
  const event: EventRecord = {
    id: eventId,
    name: `${old.name} (importado)`.slice(0, 90),
    eventType: str(old.eventType, 'otro') as string,
    eventDate: str(old.eventDate),
    clientReference: str(old.clientReference),
    templateId: keepTemplate ? old.templateId : null,
    defaultPhotoCount: num(old.defaultPhotoCount, 3) as number,
    defaultCopies: num(old.defaultCopies, 1) as number,
    qrEnabled: num(old.qrEnabled, 0) as number,
    qrLink: str(old.qrLink),
    status: 'active',
    createdAt: now,
    updatedAt: now,
    enablePhotos: num(old.enablePhotos, 1) as number,
    enableVideos: num(old.enableVideos, 0) as number,
    webUploadEnabled: num(old.webUploadEnabled, 0) as number,
    webEventFolio: str(old.webEventFolio),
    videoTemplateId: null
  };
  const sessions: WebSessionRecord[] = manifest.sessions.flatMap((s) => {
    const id = sessionMap.get(s.id);
    if (!id) return [];
    return [{
      id,
      eventId,
      templateId: str(s.templateId, '') as string,
      photoCount: num(s.photoCount, 0) as number,
      status: s.status,
      finalOutputPath: remap(s.finalOutputPath),
      thumbnailPath: remap(s.thumbnailPath),
      notes: str(s.notes),
      createdAt: str(s.createdAt, now) as string,
      updatedAt: str(s.updatedAt, now) as string,
      origin: 'import'
    }];
  });
  const photos: SessionPhotoRecord[] = manifest.photos.flatMap((p) => {
    const sessionId = sessionMap.get(p.sessionId);
    const originalPath = remap(p.originalPath);
    if (!sessionId || !originalPath) return [];
    return [{
      id: crypto.randomUUID(),
      sessionId,
      photoIndex: num(p.photoIndex, 0) as number,
      originalPath,
      processedPath: remap(p.processedPath),
      widthPx: num(p.widthPx),
      heightPx: num(p.heightPx),
      createdAt: str(p.createdAt, now) as string
    }];
  });
  const ids = orderedIds(manifest.outputs.length);
  const outputs: SessionOutputRecord[] = manifest.outputs.flatMap((o, index) => {
    const sessionId = sessionMap.get(o.sessionId);
    const filePath = remap(o.filePath);
    if (!sessionId || !filePath) return [];
    return [{
      id: ids[index] as string,
      sessionId,
      outputType: o.outputType,
      filePath,
      widthPx: num(o.widthPx),
      heightPx: num(o.heightPx),
      format: str(o.format),
      createdAt: str(o.createdAt, now) as string
    }];
  });
  const planned = files.map((file) => ({ path: `${root}${renameSessions(file.rel)}`, blob: file.blob }));
  for (const file of planned) assertDataPath(file.path);
  return { event, sessions, photos, outputs, files: planned };
}

const MIME_BY_EXT: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  json: 'application/json',
  webm: 'video/webm',
  mp4: 'video/mp4',
  mov: 'video/quicktime'
};
const mimeOf = (name: string): string => MIME_BY_EXT[name.slice(name.lastIndexOf('.') + 1).toLowerCase()] ?? '';

async function readEntry(file: Blob, entry: ZipEntry, limit: number): Promise<Blob> {
  try {
    return await readZipEntry(file, entry, limit, mimeOf(entry.name));
  } catch (err) {
    if (err instanceof ZipEntryTooLargeError) throw tooLarge();
    throw err instanceof ZipChecksumError ? damaged() : notAnEvent();
  }
}

/**
 * Reads and validates the zip: every name is checked BEFORE anything is extracted,
 * and the free storage before anything is inflated.
 */
export async function readEventZip(
  file: Blob,
  estimate: StorageEstimator = browserEstimate
): Promise<{ manifest: EventManifest; files: ImportedFile[] }> {
  const entries = await readZipDirectory(file).catch(() => {
    throw notAnEvent();
  });
  if (!entries.every((entry) => isSafeEntryName(entry.name))) throw unsafeEntry();
  const manifestEntry = entries.find((entry) => entry.name === 'manifest.json');
  if (!manifestEntry) throw notAnEvent();
  const fileEntries = entries.filter(isEventFile);
  if (fileEntries.some((entry) => entry.size > MAX_ENTRY_BYTES)) throw tooLarge();
  await assertRoomFor(fileEntries.reduce((sum, entry) => sum + entry.size, manifestEntry.size), estimate);
  const manifest = parseManifest(await (await readEntry(file, manifestEntry, MAX_MANIFEST_BYTES)).text());
  const files: ImportedFile[] = [];
  for (const entry of fileEntries) {
    files.push({ rel: entry.name.slice('event/'.length), blob: await readEntry(file, entry, MAX_ENTRY_BYTES) });
  }
  return { manifest, files };
}

/**
 * Imports an event zip: every Blob is built first, then the event, its sessions,
 * photos, outputs and files are written in ONE strict transaction.
 */
export async function importEventZip(db: WebDb, file: Blob, estimate: StorageEstimator = browserEstimate): Promise<EventRecord> {
  const { manifest, files } = await readEventZip(file, estimate);
  const templateId = manifest.event.templateId;
  const keepTemplate = typeof templateId === 'string' && (await db.getKey('templates', templateId)) !== undefined;
  const plan = buildImportPlan(manifest, files, keepTemplate);
  const tx = writeTx(db, ['events', 'sessions', 'sessionPhotos', 'sessionOutputs', 'files']);
  queued(tx.objectStore('events').put(plan.event));
  for (const session of plan.sessions) queued(tx.objectStore('sessions').put(session));
  for (const photo of plan.photos) queued(tx.objectStore('sessionPhotos').put(photo));
  for (const output of plan.outputs) queued(tx.objectStore('sessionOutputs').put(output));
  for (const entry of plan.files) putInTx(tx, entry.path, entry.blob);
  await tx.done;
  return plan.event;
}
