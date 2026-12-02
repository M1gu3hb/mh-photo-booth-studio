import type { ErrorModule } from '@shared/types/result';
import type { LogRecord, WebDb } from '../db/schema';
import { queued } from '../files/fileStore';
import {
  hydrateRingLog,
  isRingLogHydrated,
  readRingLog,
  RING_LOG_CAPACITY,
  setRingLogSink,
  type RingLogEntry
} from './ringLog';

/**
 * Mirrors the in-memory ring log into the IndexedDB 'logs' store (capped at 500,
 * oldest dropped), so Diagnóstico still shows the errors after a reload. Only the
 * four ring-log fields are stored. Best-effort: logging never throws into the app.
 */

const toEntry = ({ timestamp, code, module, userMessage }: LogRecord): RingLogEntry => ({
  timestamp,
  code,
  module: module as ErrorModule,
  userMessage
});

async function append(db: WebDb, entries: readonly RingLogEntry[]): Promise<void> {
  if (entries.length === 0) return;
  const tx = db.transaction('logs', 'readwrite');
  for (const { timestamp, code, module, userMessage } of entries) {
    queued(tx.store.add({ timestamp, code, module, userMessage }));
  }
  let excess = (await tx.store.count()) - RING_LOG_CAPACITY;
  let cursor = excess > 0 ? await tx.store.openCursor() : null;
  while (cursor && excess > 0) {
    queued(cursor.delete());
    excess -= 1;
    cursor = await cursor.continue();
  }
  await tx.done;
}

let writes: Promise<void> = Promise.resolve();

/** Resolves when every entry logged so far has been written (specs and diagnostics export). */
export function logStoreIdle(): Promise<void> {
  return writes;
}

/**
 * First attach of a page load: loads the entries persisted by earlier loads in front
 * of this load's and stores this load's entries so far. Every attach (including the
 * ones after a replaced connection) then persists each new entry, in order, through
 * `db`. Re-attaching never re-hydrates or re-stores, so nothing is duplicated.
 */
export async function attachLogStore(db: WebDb): Promise<void> {
  const enqueue = (entries: readonly RingLogEntry[]): void => {
    writes = writes.then(() => append(db, entries)).catch(() => undefined);
  };
  if (!isRingLogHydrated()) {
    const stored = (await db.getAll('logs')).map(toEntry);
    // A concurrent attach may have hydrated while this one was reading.
    if (!isRingLogHydrated()) {
      const thisLoad = readRingLog();
      hydrateRingLog(stored);
      enqueue(thisLoad);
    }
  }
  setRingLogSink((entry) => enqueue([entry]));
}
