import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { loadEnv, type Plugin, type ResolvedConfig } from 'vite';
import { injectPrecache, precacheList, SW_FILE } from './precache';
import { findSecrets, isTextFile, type ScannedFile } from './secretScan';
import { buildManifest, ICONS, MANIFEST_FILE, readThemeColors } from './webManifest';

/**
 * Build-time PWA plugin (runs in Node inside Vite, never shipped to the browser):
 * - emits manifest.webmanifest with colors from tokens.css (fails if they are missing);
 * - checks the icons exist in the public folder;
 * - prepends the precache list + BUILD_ID to sw.js;
 * - fails the build when an emitted text file carries a secret (final spec §10/§11).
 */
export interface PwaPluginOptions {
  /** The same id the app shows in Diagnóstico (define __PBS_BUILD_ID__); names the worker cache. */
  buildId: string;
  /** src/renderer/styles/tokens.css */
  tokensPath: string;
  /** Build-time variables to scan for; defaults to process.env plus every variable in the .env files. */
  env?: Readonly<Record<string, string | undefined>>;
}

/** Files under the public folder, as '/'-separated paths relative to it. */
function publicFiles(dir: string): string[] {
  if (!dir || !existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)).split(sep).join('/'));
}

function textOf(item: { type: 'chunk'; code: string } | { type: 'asset'; source: string | Uint8Array }): string {
  if (item.type === 'chunk') return item.code;
  return typeof item.source === 'string' ? item.source : new TextDecoder().decode(item.source);
}

export function pbsPwaPlugin(options: PwaPluginOptions): Plugin {
  let config: ResolvedConfig | null = null;

  const manifestJson = (): string => JSON.stringify(buildManifest(readThemeColors(readFileSync(options.tokensPath, 'utf8'))), null, 2);

  return {
    name: 'pbs-pwa',
    configResolved(resolved) {
      config = resolved;
    },
    configureServer(server) {
      // Dev only: the build emits the real file; without this the SPA fallback would answer HTML.
      server.middlewares.use(`/${MANIFEST_FILE}`, (_req, res) => {
        res.setHeader('Content-Type', 'application/manifest+json');
        res.end(manifestJson());
      });
    },
    generateBundle: {
      order: 'post',
      handler(_output, bundle) {
        const publicDir = config?.publicDir ?? '';
        let manifest: string;
        try {
          manifest = manifestJson();
        } catch (err) {
          this.error(err instanceof Error ? err.message : String(err));
        }
        this.emitFile({ type: 'asset', fileName: MANIFEST_FILE, source: manifest });

        const missingIcons = ICONS.filter((icon) => !existsSync(join(publicDir, icon.src)));
        if (missingIcons.length > 0) {
          this.error(`Missing PWA icon(s) in the public folder: ${missingIcons.map((icon) => icon.src).join(', ')}`);
        }

        const sw = bundle[SW_FILE];
        if (!sw || sw.type !== 'chunk') this.error(`${SW_FILE} was not built: add src/web/pwa/sw.ts as the 'sw' input.`);
        const files = precacheList([...new Set([...Object.keys(bundle), MANIFEST_FILE, ...publicFiles(publicDir)])]);
        try {
          sw.code = injectPrecache(sw.code, { buildId: options.buildId, files });
        } catch (err) {
          this.error(err instanceof Error ? err.message : String(err));
        }

        const env = options.env ?? { ...loadEnv(config?.mode ?? 'production', config?.envDir ?? process.cwd(), ''), ...process.env };
        const scanned: ScannedFile[] = Object.values(bundle)
          .filter((item) => isTextFile(item.fileName))
          .map((item) => ({ fileName: item.fileName, text: textOf(item) }));
        const problems = findSecrets(scanned, env);
        if (problems.length > 0) this.error(`Secret scan failed — the bundle would publish:\n${problems.join('\n')}`);
      }
    }
  };
}
