import type { IndexNames, StoreNames, StoreValue } from 'idb';
import { AppError } from '@shared/errors/appError';
import type { ErrorModule } from '@shared/types/result';
import type { PbsSchema, WebDb } from './schema';

/** Stores whose records are keyed by a string 'id' (everything but settings, files and logs). */
export type RecordStore = Exclude<StoreNames<PbsSchema>, 'settings' | 'files' | 'logs'>;
export type RecordOf<S extends RecordStore> = StoreValue<PbsSchema, S>;
type Stamp = 'id' | 'createdAt' | 'updatedAt';
export type CreateInput<S extends RecordStore> = Omit<RecordOf<S>, Stamp> & { id?: string };
export type Patch<S extends RecordStore> = Partial<Omit<RecordOf<S>, 'id' | 'createdAt'>>;
export type Compare<T> = (a: T, b: T) => number;

export interface RepoOptions {
  /**
   * Timestamp columns of the matching desktop table: 'both' (default), 'created'
   * (session_photos, session_outputs) or 'none' (print_template_slots).
   */
  timestamps?: 'both' | 'created' | 'none';
  /** Module of the not-found AppError. */
  module?: ErrorModule;
  /** Spanish not-found text shown to the operator. */
  notFoundMessage?: string;
}

/**
 * Comparator on one field with SQLite BINARY collation semantics (code-unit order,
 * not locale). Array.prototype.sort is stable, so ties keep their input order.
 */
export function byField<T, K extends keyof T>(field: K, direction: 'asc' | 'desc'): Compare<T> {
  const sign = direction === 'asc' ? 1 : -1;
  return (a, b) => {
    const x = a[field];
    const y = b[field];
    if (x === y) return 0;
    return (x < y ? -1 : 1) * sign;
  };
}

/** Chains comparators: the first non-zero result wins. */
export function thenBy<T>(...compares: Compare<T>[]): Compare<T> {
  return (a, b) => {
    for (const compare of compares) {
      const result = compare(a, b);
      if (result !== 0) return result;
    }
    return 0;
  };
}

/**
 * `count` fresh random UUIDs, sorted. Rows written in one batch with these ids come
 * back from an index in insertion order, matching the desktop's rowid order on ties
 * (e.g. template slots sharing a zIndex).
 */
export function orderedIds(count: number): string[] {
  return Array.from({ length: count }, () => crypto.randomUUID()).sort();
}

function stripUndefined<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/**
 * Generic typed repository over one IndexedDB store: the browser twin of the
 * desktop BaseRepository. Records keep exactly the shapes of
 * src/shared/types/entities.ts. Each method runs in its own transaction; code that
 * must write several stores atomically builds records with newRecord()/merge() and
 * puts them inside its own strict transaction.
 */
export class Repo<S extends RecordStore> {
  private readonly db: WebDb;
  readonly store: S;
  private readonly options: Required<RepoOptions>;

  constructor(db: WebDb, store: S, options: RepoOptions = {}) {
    this.db = db;
    this.store = store;
    this.options = {
      timestamps: options.timestamps ?? 'both',
      module: options.module ?? 'database',
      notFoundMessage: options.notFoundMessage ?? 'No se encontró el registro.'
    };
  }

  /** The record create() would store, built synchronously (no await). */
  newRecord(input: CreateInput<S>): RecordOf<S> {
    const now = new Date().toISOString();
    const record: Record<string, unknown> = { ...input, id: input.id ?? crypto.randomUUID() };
    if (this.options.timestamps !== 'none') record.createdAt = now;
    if (this.options.timestamps === 'both') record.updatedAt = now;
    return record as unknown as RecordOf<S>;
  }

  /** `existing` with the defined fields of `patch` applied and updatedAt bumped. */
  merge(existing: RecordOf<S>, patch: Patch<S>): RecordOf<S> {
    const merged: Record<string, unknown> = { ...existing, ...stripUndefined(patch) };
    if (this.options.timestamps === 'both') merged.updatedAt = new Date().toISOString();
    return merged as unknown as RecordOf<S>;
  }

  notFound(): AppError {
    return new AppError({
      code: 'NOT_FOUND',
      message: `${this.store} record not found`,
      userMessage: this.options.notFoundMessage,
      action: 'Actualiza la pantalla e intenta de nuevo.',
      severity: 'medium',
      module: this.options.module
    });
  }

  async create(input: CreateInput<S>): Promise<RecordOf<S>> {
    const record = this.newRecord(input);
    await this.db.put(this.store, record);
    return record;
  }

  async get(id: string): Promise<RecordOf<S> | null> {
    return (await this.db.get(this.store, id)) ?? null;
  }

  async require(id: string): Promise<RecordOf<S>> {
    const found = await this.get(id);
    if (!found) throw this.notFound();
    return found;
  }

  /** Read-merge-write in one readwrite transaction. */
  async update(id: string, patch: Patch<S>): Promise<RecordOf<S>> {
    const tx = this.db.transaction(this.store, 'readwrite');
    const existing = await tx.store.get(id);
    if (!existing) {
      tx.abort();
      await tx.done.catch(() => undefined);
      throw this.notFound();
    }
    const merged = this.merge(existing, patch);
    await tx.store.put(merged);
    await tx.done;
    return merged;
  }

  async delete(id: string): Promise<void> {
    await this.db.delete(this.store, id);
  }

  async list(compare?: Compare<RecordOf<S>>): Promise<RecordOf<S>[]> {
    const rows = await this.db.getAll(this.store);
    return compare ? rows.sort(compare) : rows;
  }

  async listByIndex(
    index: IndexNames<PbsSchema, S>,
    key: string,
    compare?: Compare<RecordOf<S>>
  ): Promise<RecordOf<S>[]> {
    const rows = await this.db.getAllFromIndex(this.store, index, key as never);
    return compare ? rows.sort(compare) : rows;
  }

  async count(index?: IndexNames<PbsSchema, S>, key?: string): Promise<number> {
    if (index === undefined) return this.db.count(this.store);
    return this.db.countFromIndex(this.store, index, key as never);
  }
}
