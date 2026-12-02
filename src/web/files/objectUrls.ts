/**
 * Per-path cache of object URLs handed to the renderer (template images, finals).
 * One URL per stored path and version (the FileRecord's updatedAt). It is revoked
 * as soon as that file is overwritten or deleted in this window, and replaced when
 * a read finds a newer version (written by another window, or committed while a
 * read was in flight), so a stale image is never served and Blobs are not leaked.
 */
interface CachedUrl {
  url: string;
  version: string;
}

const cache = new Map<string, CachedUrl>();

/**
 * The cached URL for `path`, created from `blob` on first use. `version` is the
 * record's updatedAt (ISO, so it orders as text): a newer version revokes and
 * replaces the cached URL; an older one (a read that raced a write) never
 * replaces a newer URL, it gets the newer one.
 */
export function objectUrlFor(path: string, blob: Blob, version: string): string {
  const existing = cache.get(path);
  if (existing && existing.version >= version) return existing.url;
  if (existing) URL.revokeObjectURL(existing.url);
  const url = URL.createObjectURL(blob);
  cache.set(path, { url, version });
  return url;
}

export function cachedObjectUrl(path: string): string | undefined {
  return cache.get(path)?.url;
}

export function revokePath(path: string): void {
  const entry = cache.get(path);
  if (entry === undefined) return;
  URL.revokeObjectURL(entry.url);
  cache.delete(path);
}

/** Revokes every cached URL under `prefix/` (a deleted folder). */
export function revokePrefix(prefix: string): void {
  for (const path of [...cache.keys()]) {
    if (path.startsWith(`${prefix}/`)) revokePath(path);
  }
}
