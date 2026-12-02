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

// In-memory for now; a later stage persists it to the IndexedDB 'logs' store.
const entries: RingLogEntry[] = [];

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
  entries.push({
    timestamp: payload.timestamp,
    code: payload.code,
    module: payload.module,
    userMessage: payload.userMessage
  });
  if (entries.length > RING_LOG_CAPACITY) {
    entries.splice(0, entries.length - RING_LOG_CAPACITY);
  }
}

/** Oldest-first copy of the ring. */
export function readRingLog(): readonly RingLogEntry[] {
  return entries.map((entry) => ({ ...entry }));
}

export function clearRingLog(): void {
  entries.length = 0;
  loggedOnce.clear();
}
