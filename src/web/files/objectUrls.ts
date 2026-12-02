/**
 * Per-path cache of object URLs handed to the renderer (template images, finals).
 * One URL per stored path; it is revoked as soon as that file is overwritten or
 * deleted, so a stale image can never be shown and Blobs are not leaked.
 */
const cache = new Map<string, string>();

/** The cached URL for `path`, creating it from `blob` on first use. */
export function objectUrlFor(path: string, blob: Blob): string {
  const existing = cache.get(path);
  if (existing) return existing;
  const url = URL.createObjectURL(blob);
  cache.set(path, url);
  return url;
}

export function cachedObjectUrl(path: string): string | undefined {
  return cache.get(path);
}

export function revokePath(path: string): void {
  const url = cache.get(path);
  if (url === undefined) return;
  URL.revokeObjectURL(url);
  cache.delete(path);
}

/** Revokes every cached URL under `prefix/` (a deleted folder). */
export function revokePrefix(prefix: string): void {
  for (const path of [...cache.keys()]) {
    if (path.startsWith(`${prefix}/`)) revokePath(path);
  }
}
