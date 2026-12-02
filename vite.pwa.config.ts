import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { pbsPwaPlugin } from './src/web/build/pwaPlugin';
import { FOLIO_SITE_URL } from './src/web/config';

/**
 * Browser/PWA build of the SAME renderer (src/renderer) with window.photoBooth
 * installed by src/web/install.ts. Separate from electron.vite.config.ts, which
 * stays untouched. Output: dist/pwa (static files deployed to Vercel).
 */
const ROOT = dirname(fileURLToPath(import.meta.url));
const WEB = resolve(ROOT, 'src/web');

interface VercelHeaderBlock {
  source: string;
  headers: Array<{ key: string; value: string }>;
}

/**
 * Dev/preview proxy match for the folio API. In dev, the source folder src/web/api/ is
 * also served under /api/*.ts(x), so module requests (anything with a source-file
 * extension) are excluded; the website's /api routes never carry an extension.
 */
const FOLIO_API_PROXY = '^/api/(?!.*\\.(?:[cm]?[jt]sx?|css|json)(?:[?#]|$))';

const pkg = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8')) as { version: string };

function git(args: string): string {
  try {
    return execSync(`git ${args}`, { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    return '';
  }
}

/** Git short sha (+ '-dirty' when the tree has changes) + UTC timestamp, e.g. 6e70c20-20261202T0415Z. */
function buildId(): string {
  const sha = git('rev-parse --short HEAD') || 'nogit';
  const dirty = git('status --porcelain') ? '-dirty' : '';
  const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 13);
  return `${sha}${dirty}-${stamp}Z`;
}

/** One id per build: the app shows it in Diagnóstico and the service worker names its cache with it. */
const BUILD_ID = buildId();

/**
 * The global ('/(.*)') header block from vercel.json, so `vite preview` serves the production CSP.
 * Vercel's '/:path*' does not match the root '/', so the global block must use '/(.*)'.
 */
const GLOBAL_HEADER_SOURCE = '/(.*)';
function productionHeaders(): Record<string, string> {
  const vercel = JSON.parse(readFileSync(resolve(WEB, 'public/vercel.json'), 'utf8')) as {
    headers: VercelHeaderBlock[];
  };
  const block = vercel.headers.find((entry) => entry.source === GLOBAL_HEADER_SOURCE);
  if (!block) throw new Error(`vercel.json has no global '${GLOBAL_HEADER_SOURCE}' header block`);
  return Object.fromEntries(block.headers.map(({ key, value }) => [key, value]));
}

export default defineConfig({
  root: WEB,
  publicDir: resolve(WEB, 'public'),
  envDir: WEB,
  envPrefix: 'PBS_PUBLIC_',
  resolve: {
    alias: {
      '@renderer': resolve(ROOT, 'src/renderer'),
      '@shared': resolve(ROOT, 'src/shared'),
      '@main': resolve(ROOT, 'src/main')
    }
  },
  plugins: [react(), pbsPwaPlugin({ buildId: BUILD_ID, tokensPath: resolve(ROOT, 'src/renderer/styles/tokens.css') })],
  define: {
    __PBS_APP_VERSION__: JSON.stringify(`${pkg.version}-web`),
    __PBS_BUILD_ID__: JSON.stringify(BUILD_ID)
  },
  build: {
    outDir: resolve(ROOT, 'dist/pwa'),
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
    rollupOptions: {
      input: {
        index: resolve(WEB, 'index.html'),
        sw: resolve(WEB, 'pwa/sw.ts')
      },
      output: {
        entryFileNames: (chunk) => (chunk.name === 'sw' ? 'sw.js' : 'assets/[name]-[hash].js')
      }
    }
  },
  server: {
    port: 5174,
    strictPort: true,
    fs: { allow: [ROOT] },
    proxy: {
      [FOLIO_API_PROXY]: { target: FOLIO_SITE_URL, changeOrigin: true, secure: true }
    }
  },
  preview: {
    headers: productionHeaders()
  }
});
