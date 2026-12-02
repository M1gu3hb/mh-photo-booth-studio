import type { AppErrorPayload, ErrorModule } from '@shared/types/result';

/** Maximum number of entries kept (mirrors the capped IndexedDB 'logs' store). */
export const RING_LOG_CAPACITY = 500;

/**
 * One log line. Only these four fields are ever stored: never the technical
 * `message`/`details`, which may carry event names, client refs, keys, folios
 * or image data (no-PII rule).
 */
export interface RingLogEntry {
  timestamp: string;
  code: string;
  module: ErrorModule;
  userMessage: string;
}

// In memory; logStore.ts mirrors it into the IndexedDB 'logs' store once the database is open.
const entries: RingLogEntry[] = [];

type RingLogSink = (entry: RingLogEntry) => void;
let sink: RingLogSink | null = null;

/** Receives every new entry (the persistent 'logs' store); null detaches it. */
export function setRingLogSink(next: RingLogSink | null): void {
  sink = next;
}

/** Whether this page load already merged the persisted entries (cleared with the ring). */
let hydrated = false;

export function isRingLogHydrated(): boolean {
  return hydrated;
}

/** Puts entries persisted by an earlier page load in front of this load's entries (once per load). */
export function hydrateRingLog(older: readonly RingLogEntry[]): void {
  if (hydrated) return;
  hydrated = true;
  entries.unshift(...older.map((entry) => ({ ...entry })));
  if (entries.length > RING_LOG_CAPACITY) entries.splice(0, entries.length - RING_LOG_CAPACITY);
}

/** module:code pairs already logged through logErrorOnce during this page load. */
const loggedOnce = new Set<string>();

/**
 * Logs only the first entry per module + code until the ring is cleared. Used for
 * expected, repetitive results (NO_DISPONIBLE_WEB from live.publishState on every
 * session state change) so they cannot evict the real errors Diagnóstico shows.
 */
export function logErrorOnce(payload: AppErrorPayload): void {
  const key = `${payload.module}:${payload.code}`;
  if (loggedOnce.has(key)) return;
  loggedOnce.add(key);
  logError(payload);
}

export function logError(payload: AppErrorPayload): void {
  const entry: RingLogEntry = {
    timestamp: payload.timestamp,
    code: payload.code,
    module: payload.module,
    userMessage: payload.userMessage
  };
  entries.push(entry);
  if (entries.length > RING_LOG_CAPACITY) {
    entries.splice(0, entries.length - RING_LOG_CAPACITY);
  }
  sink?.({ ...entry });
}

/** Oldest-first copy of the ring. */
export function readRingLog(): readonly RingLogEntry[] {
  return entries.map((entry) => ({ ...entry }));
}

export function clearRingLog(): void {
  entries.length = 0;
  loggedOnce.clear();
  hydrated = false;
}
