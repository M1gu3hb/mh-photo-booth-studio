import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

/**
 * Specs for the browser/PWA build (src/web/**). Kept apart from the desktop
 * vitest.config.ts, which only collects *.test.ts files.
 * fake-indexeddb/auto installs an in-memory IndexedDB on globalThis.
 */
export default defineConfig({
  resolve: {
    alias: {
      '@renderer': resolve('src/renderer'),
      '@shared': resolve('src/shared'),
      '@main': resolve('src/main')
    }
  },
  define: {
    __PBS_APP_VERSION__: JSON.stringify('0.0.0-web-test'),
    __PBS_BUILD_ID__: JSON.stringify('test')
  },
  test: {
    environment: 'node',
    include: ['src/web/**/*.spec.ts'],
    setupFiles: ['fake-indexeddb/auto']
  }
});
