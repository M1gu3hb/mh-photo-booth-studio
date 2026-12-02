/**
 * Ambient declarations for the browser/PWA build only (tsconfig.pwa.json).
 * Build-time constants are injected by `define` in vite.pwa.config.ts
 * (and stubbed in vitest.pwa.config.ts).
 */

/** package.json version + '-web', e.g. '1.0.0-web'. */
declare const __PBS_APP_VERSION__: string;

/** Git short sha + UTC build timestamp, shown in Diagnóstico and used by the service worker cache. */
declare const __PBS_BUILD_ID__: string;
