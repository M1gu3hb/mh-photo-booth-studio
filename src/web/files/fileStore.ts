import type { IDBPTransaction, StoreNames } from 'idb';
import { AppError } from '@shared/errors/appError';
import type { FileRecord, PbsSchema, WebDb } from '../db/schema';
import { objectUrlFor, revokePath, revokePrefix } from './objectUrls';

/**
 * The 'files' store: every file the desktop keeps under its data root, keyed by
 * the same data-root-relative path (events/event_<e>/qr/event_qr.png, ...).
 *
 * Transaction rules (final spec §4, keep save-before-print true across a power cut):
 * - Build every Blob BEFORE opening the transaction.
 * - Inside it, await nothing but IndexedDB requests; resolve only on tx.done.
 * - File writes use { durability: 'strict' } (writeTx).
 */

/** Thumbnails, logo and QR above this size are returned as object URLs instead of data URLs. */
export const DATA_URL_MAX_BYTES = 2 * 1024 * 1024;

type Store = StoreNames<PbsSchema>;
export type WriteTx<N extends Store> = IDBPTransaction<PbsSchema, N[], 'readwrite'>;

/** The slice of a readwrite transaction that touches 'files'. */
export interface FilesTx {
  objectStore(name: 'files'): {
    put(value: FileRecord): Promise<unknown>;
    delete(key: string | IDBKeyRange): Promise<void>;
    getAllKeys(query: IDBKeyRange): Promise<string[]>;
  };
  done: Promise<void>;
}

/**
 * Queues a request inside a transaction without awaiting it. Its own rejection is
 * swallowed on purpose: the same failure aborts the transaction and surfaces once,
 * through the tx.done the caller awaits.
 */
export function queued(request: Promise<unknown>): void {
  request.catch(() => undefined);
}

/** A strict-durability readwrite transaction over `stores`. */
export function writeTx<N extends Store>(db: WebDb, stores: N[]): WriteTx<N> {
  return db.transaction(stores, 'readwrite', { durability: 'strict' });
}

/** DOMException names browsers use when the origin's storage quota or the disk is full. */
const QUOTA_ERROR_NAMES: readonly string[] = ['QuotaExceededError', 'NS_ERROR_DOM_QUOTA_REACHED'];

/** STORAGE_FULL: the operator message for a full browser storage (quota or disk). */
export function storageFullError(cause: unknown): AppError {
  return new AppError({
    code: 'STORAGE_FULL',
    message: `Browser storage full: ${cause instanceof Error ? cause.message : String(cause)}`,
    userMessage: 'El almacenamiento del navegador está lleno.',
    action: 'Exporta y archiva eventos anteriores o libera espacio en el disco; luego reintenta.',
    severity: 'critical',
    module: 'storage'
  });
}

/**
 * The operator-facing error for a browser storage failure (a strict write
 * transaction aborted because the quota or the disk is full), or null when `err`
 * is not one. Retrying cannot help there, so it must not read "error inesperado".
 */
export function storageError(err: unknown): AppError | null {
  const name = typeof err === 'object' && err !== null ? (err as { name?: unknown }).name : undefined;
  return typeof name === 'string' && QUOTA_ERROR_NAMES.includes(name) ? storageFullError(err) : null;
}

function badPath(path: string): AppError {
  return new AppError({
    code: 'INVALID_PATH',
    message: `Unsafe data path: ${path}`,
    userMessage: 'La ruta del archivo no es válida.',
    action: 'Reintenta la acción.',
    severity: 'high',
    module: 'storage'
  });
}

/** Only relative, forward-slash paths without '.', '..' or empty segments are stored. */
export function assertDataPath(path: string): void {
  const segments = path.split('/');
  const unsafe =
    path.length === 0 ||
    path.includes('\\') ||
    /^[A-Za-z]:/.test(path) ||
    segments.some((segment) => segment === '' || segment === '.' || segment === '..');
  if (unsafe) throw badPath(path);
}

/** Key range of everything strictly under `prefix/` ('_' and '%' are plain characters here). */
function subtreeRange(prefix: string): IDBKeyRange {
  return IDBKeyRange.bound(`${prefix}/`, `${prefix}/\uffff`);
}

/**
 * Queues the write of `blob` at `path` in `tx`. Errors surface through tx.done,
 * which the caller awaits; the cached object URL is revoked once it commits.
 */
export function putInTx(tx: FilesTx, path: string, blob: Blob): void {
  assertDataPath(path);
  const record: FileRecord = { path, blob, size: blob.size, type: blob.type, updatedAt: new Date().toISOString() };
  queued(tx.objectStore('files').put(record));
  tx.done.then(
    () => revokePath(path),
    () => undefined
  );
}

/** Queues the deletion of the file at `path` in `tx`; its cached object URL is revoked once it commits. */
export function deleteFileInTx(tx: FilesTx, path: string): void {
  assertDataPath(path);
  queued(tx.objectStore('files').delete(path));
  tx.done.then(
    () => revokePath(path),
    () => undefined
  );
}

/** Writes one file in its own strict transaction. */
export async function putFile(db: WebDb, path: string, blob: Blob): Promise<void> {
  const tx = writeTx(db, ['files']);
  putInTx(tx, path, blob);
  await tx.done;
}

export async function getBlob(db: WebDb, path: string): Promise<Blob | null> {
  const record = await db.get('files', path);
  return record ? record.blob : null;
}

/**
 * Cached object URL for the stored version of `path`, or null when the file does
 * not exist (a URL cached before another window deleted it is released).
 */
export async function getObjectUrl(db: WebDb, path: string): Promise<string | null> {
  const record = await db.get('files', path);
  if (!record) {
    revokePath(path);
    return null;
  }
  return objectUrlFor(path, record.blob, record.updatedAt);
}

function toBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

/** data:<type>;base64,… for files up to DATA_URL_MAX_BYTES (object URL above it); null if missing. */
export async function getDataUrl(db: WebDb, path: string): Promise<string | null> {
  const record = await db.get('files', path);
  if (!record) return null;
  if (record.size > DATA_URL_MAX_BYTES) return objectUrlFor(path, record.blob, record.updatedAt);
  const type = record.blob.type || record.type || 'application/octet-stream';
  return `data:${type};base64,${toBase64(new Uint8Array(await record.blob.arrayBuffer()))}`;
}

/** Queues deletion of everything under `prefix/`; resolves with how many files matched. */
export async function removePrefixInTx(tx: FilesTx, prefix: string): Promise<number> {
  assertDataPath(prefix);
  const store = tx.objectStore('files');
  const range = subtreeRange(prefix);
  const keys = await store.getAllKeys(range);
  queued(store.delete(range));
  tx.done.then(
    () => revokePrefix(prefix),
    () => undefined
  );
  return keys.length;
}

/** Deletes a whole folder (e.g. events/event_<e>/outputs/session_<s>); returns the count. */
export async function removePrefix(db: WebDb, prefix: string): Promise<number> {
  const tx = writeTx(db, ['files']);
  const removed = await removePrefixInTx(tx, prefix);
  await tx.done;
  return removed;
}

/** Every file stored under `prefix/`, in path order. */
export async function listPrefix(db: WebDb, prefix: string): Promise<FileRecord[]> {
  assertDataPath(prefix);
  return db.getAll('files', subtreeRange(prefix));
}

/** Total bytes stored under `prefix/`. */
export async function sizeOfPrefix(db: WebDb, prefix: string): Promise<number> {
  assertDataPath(prefix);
  const records = await db.getAll('files', subtreeRange(prefix));
  return records.reduce((sum, record) => sum + record.size, 0);
}
