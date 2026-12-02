/**
 * Precache list for the service worker (final spec §10). Build-time only.
 * The list and the BUILD_ID reach sw.js through one global assignment that the
 * plugin prepends to the worker chunk; sw.ts reads `self.__PBS_PRECACHE__`.
 */

export const SW_FILE = 'sw.js';

/** Expression sw.ts reads; the plugin prepends `<this>=<json>;` to sw.js. */
export const PRECACHE_GLOBAL = 'self.__PBS_PRECACHE__';

/** Served by Vercel but never cached by the worker. */
const NOT_PRECACHED: ReadonlySet<string> = new Set([SW_FILE, 'vercel.json']);

export interface PrecacheManifest {
  buildId: string;
  files: string[];
}

/** 'assets/inter-latin-400-normal-B-2dbOfA.woff2' → 'assets/inter-latin-400-normal' (Vite hashes are 8 chars). */
export function fontBase(fileName: string): string {
  return fileName.replace(/-[\w-]{8}\.woff2?$/, '');
}

/**
 * Root-relative URLs to precache: every emitted file except sw.js and vercel.json;
 * a .woff is skipped when the same font also exists as .woff2 (Chrome only loads
 * the woff2). Sorted, so the injected list is stable between identical builds.
 */
export function precacheList(fileNames: readonly string[]): string[] {
  const woff2 = new Set(fileNames.filter((name) => name.endsWith('.woff2')).map(fontBase));
  return fileNames
    .filter((name) => !NOT_PRECACHED.has(name))
    .filter((name) => !(name.endsWith('.woff') && woff2.has(fontBase(name))))
    .map((name) => `/${name}`)
    .sort();
}

/** sw.js with the manifest assignment in front; throws when the worker does not read the placeholder. */
export function injectPrecache(code: string, manifest: PrecacheManifest): string {
  if (!code.includes('__PBS_PRECACHE__')) {
    throw new Error(`${SW_FILE} does not read ${PRECACHE_GLOBAL}: the precache list cannot be injected.`);
  }
  return `${PRECACHE_GLOBAL}=${JSON.stringify(manifest)};\n${code}`;
}
