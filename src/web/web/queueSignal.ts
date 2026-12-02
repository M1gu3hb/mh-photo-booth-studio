/**
 * "Run the upload queue now" (a new key or site URL was saved). A module-level
 * signal, so it survives the web context being rebuilt with a new connection.
 */
const listeners = new Set<() => void>();

export function onQueueRunRequest(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function requestQueueRun(): void {
  for (const listener of listeners) listener();
}
