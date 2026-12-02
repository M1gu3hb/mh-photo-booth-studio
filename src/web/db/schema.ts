import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { AppError } from '@shared/errors/appError';
import type {
  EventRecord,
  PosePackRecord,
  PoseRecord,
  PrintJobRecord,
  PrintTemplateRecord,
  PrintTemplateSlotRecord,
  QrLinkRecord,
  SessionOutputRecord,
  SessionPhotoRecord,
  SessionRecord,
  SettingRecord,
  TemplateRecord,
  TemplateSlotRecord,
  VideoRecord,
  VideoTemplateRecord,
  WebUploadRecord
} from '@shared/types/entities';
import { showBanner } from '../pwa/banner';

/** IndexedDB database of the browser build (final spec §4). */
export const DB_NAME = 'mh-photo-booth-web';
export const DB_VERSION = 1;

/** Web-only extra fields (allowed ONLY on these two record kinds, final spec §4). */
/**
 * Web-only session fields (never sent to the renderer or into a zip):
 * - origin: 'web' = captured in this browser, 'import' = from an event zip (never re-published).
 * - publishOnWeb: the final was composed while the event had web upload ON, so the
 *   retry loop may publish it if the renderer's own publish never happened.
 */
export type WebSessionRecord = SessionRecord & { origin?: 'web' | 'import'; publishOnWeb?: boolean };
export type WebUploadWebRecord = WebUploadRecord & { attempts?: number; nextAttemptAt?: string | null };

/** One stored file, keyed by its desktop data-root-relative path (e.g. templates/template_<id>/template.png). */
export interface FileRecord {
  path: string;
  blob: Blob;
  size: number;
  type: string;
  updatedAt: string;
}

/** A persisted ring-log line: the same four fields as RingLogEntry, never more. */
export interface LogRecord {
  id?: number;
  timestamp: string;
  code: string;
  module: string;
  userMessage: string;
}

export interface PbsSchema extends DBSchema {
  settings: { key: string; value: SettingRecord };
  events: { key: string; value: EventRecord; indexes: { status: string } };
  templates: { key: string; value: TemplateRecord };
  templateSlots: { key: string; value: TemplateSlotRecord; indexes: { templateId: string } };
  printTemplates: { key: string; value: PrintTemplateRecord; indexes: { eventId: string } };
  printTemplateSlots: { key: string; value: PrintTemplateSlotRecord; indexes: { printTemplateId: string } };
  sessions: { key: string; value: WebSessionRecord; indexes: { eventId: string } };
  sessionPhotos: { key: string; value: SessionPhotoRecord; indexes: { sessionId: string } };
  sessionOutputs: { key: string; value: SessionOutputRecord; indexes: { sessionId: string } };
  printJobs: { key: string; value: PrintJobRecord; indexes: { eventId: string } };
  qrLinks: { key: string; value: QrLinkRecord; indexes: { eventId: string } };
  videos: { key: string; value: VideoRecord; indexes: { eventId: string } };
  webUploads: {
    key: string;
    value: WebUploadWebRecord;
    indexes: { eventId: string; sessionId: string; videoId: string; status: string };
  };
  videoTemplates: { key: string; value: VideoTemplateRecord };
  posePacks: { key: string; value: PosePackRecord; indexes: { eventType: string } };
  poses: { key: string; value: PoseRecord; indexes: { posePackId: string } };
  files: { key: string; value: FileRecord };
  logs: { key: number; value: LogRecord };
}

export type WebDb = IDBPDatabase<PbsSchema>;

/** Record stores keyed by 'id' and the indexes each one gets (final spec §4). */
const RECORD_STORES: ReadonlyArray<[name: string, indexes: readonly string[]]> = [
  ['events', ['status']],
  ['templates', []],
  ['templateSlots', ['templateId']],
  ['printTemplates', ['eventId']],
  ['printTemplateSlots', ['printTemplateId']],
  ['sessions', ['eventId']],
  ['sessionPhotos', ['sessionId']],
  ['sessionOutputs', ['sessionId']],
  ['printJobs', ['eventId']],
  ['qrLinks', ['eventId']],
  ['videos', ['eventId']],
  ['webUploads', ['eventId', 'sessionId', 'videoId', 'status']],
  ['videoTemplates', []],
  ['posePacks', ['eventType']],
  ['poses', ['posePackId']]
];

/** Untyped view used only while creating stores in the version-1 upgrade. */
type UpgradeDb = {
  createObjectStore(
    name: string,
    options: IDBObjectStoreParameters
  ): { createIndex(name: string, keyPath: string): unknown };
};

function createVersion1(db: UpgradeDb): void {
  db.createObjectStore('settings', { keyPath: 'key' });
  for (const [name, indexes] of RECORD_STORES) {
    const store = db.createObjectStore(name, { keyPath: 'id' });
    for (const index of indexes) store.createIndex(index, index);
  }
  db.createObjectStore('files', { keyPath: 'path' });
  db.createObjectStore('logs', { keyPath: 'id', autoIncrement: true });
}

export const BANNER_TEXTS = {
  blocking: 'Hay una versión nueva de la app abierta en otra ventana. Recarga esta ventana (F5) para seguir.',
  blocked: 'Otra ventana de la app está usando el almacenamiento. Ciérrala y recarga (F5).',
  terminated: 'Se perdió la conexión con el almacenamiento del navegador. Recarga la app (F5).'
} as const;

/**
 * Opens (and on first run creates) the database. Another window asking for a newer
 * version makes this connection close itself and ask the operator to reload; it
 * never keeps writing to a schema it does not know.
 */
export function openWebDb(name: string = DB_NAME): Promise<WebDb> {
  // indexedDB.open can throw synchronously (storage blocked by policy, no IndexedDB):
  // always answer with a promise so callers, and install.ts at load time, never crash.
  try {
    return openConnection(name);
  } catch (err) {
    return Promise.reject(err);
  }
}

function openConnection(name: string): Promise<WebDb> {
  let db: WebDb | null = null;
  const opening = openDB<PbsSchema>(name, DB_VERSION, {
    upgrade(database, oldVersion) {
      if (oldVersion < 1) createVersion1(database as unknown as UpgradeDb);
    },
    blocked() {
      showBanner('pbs-db-blocked', BANNER_TEXTS.blocked);
    },
    blocking() {
      db?.close();
      forgetConnection();
      showBanner('pbs-db-versionchange', BANNER_TEXTS.blocking);
    },
    terminated() {
      forgetConnection();
      showBanner('pbs-db-terminated', BANNER_TEXTS.terminated);
    }
  });
  return opening.then((opened) => {
    db = opened;
    return opened;
  });
}

export const STORAGE_UNAVAILABLE = 'STORAGE_UNAVAILABLE';

/** The Result every API method returns when IndexedDB cannot be opened (final spec §3). */
export function storageUnavailable(cause: unknown): AppError {
  return new AppError({
    code: STORAGE_UNAVAILABLE,
    message: `IndexedDB unavailable: ${cause instanceof Error ? cause.message : String(cause)}`,
    userMessage: 'No se pudo abrir el almacenamiento del navegador.',
    action: 'Cierra otras ventanas de la app y recarga (F5).',
    severity: 'critical',
    module: 'storage'
  });
}

let pending: Promise<WebDb> | null = null;

function forgetConnection(): void {
  pending = null;
}

/**
 * The app's single connection, opened on first use and shared by every API call.
 * Every API method awaits it. A failed open is not cached, so a later call retries;
 * the failure surfaces as STORAGE_UNAVAILABLE.
 */
export function dbReady(): Promise<WebDb> {
  if (!pending) {
    const opening = openWebDb().catch((err: unknown) => {
      if (pending === opening) pending = null;
      throw storageUnavailable(err);
    });
    pending = opening;
  }
  return pending;
}
