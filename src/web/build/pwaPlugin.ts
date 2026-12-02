import type { Plugin } from 'vite';

/**
 * Build-time PWA plugin (runs in Node inside Vite, never shipped to the browser).
 * Stage 1 stub: registers the plugin slot only. Stage 5 adds the precache list and
 * BUILD_ID injection into sw.js, manifest.webmanifest emission (colors from
 * tokens.css) and the secret scan of every emitted chunk.
 */
export function pbsPwaPlugin(): Plugin {
  return { name: 'pbs-pwa' };
}
