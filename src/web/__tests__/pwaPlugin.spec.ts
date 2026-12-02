import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'vite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { pbsPwaPlugin, type PwaPluginOptions } from '../build/pwaPlugin';
import { PRECACHE_GLOBAL, precacheList, fontBase } from '../build/precache';
import { findSecrets, secretValues } from '../build/secretScan';
import { buildManifest, ICONS, readThemeColors } from '../build/webManifest';

/**
 * pwaPlugin (final spec §10/§11): manifest from the design tokens, the precache
 * list injected into sw.js, and the secret scan that fails the build. The last
 * block runs real Vite builds of a tiny fixture (in memory, nothing written).
 */

const TOKENS = ':root {\n  --green-950: #04110b;\n  --green-900: #061711;\n}\n';
const PLANTED = 'pl4nted-fake-value-1234';

describe('readThemeColors', () => {
  it('reads theme from --green-900 and background from --green-950', () => {
    expect(readThemeColors(TOKENS)).toEqual({ theme: '#061711', background: '#04110b' });
  });

  it('throws when a token is missing', () => {
    expect(() => readThemeColors(':root { --green-950: #04110b; }')).toThrow(/--green-900/);
    expect(() => readThemeColors(':root { --green-900: #061711; }')).toThrow(/--green-950/);
  });
});

describe('buildManifest', () => {
  it('has the spec fields and the three icons', () => {
    const manifest = buildManifest({ theme: '#061711', background: '#04110b' });
    expect(manifest).toMatchObject({
      name: 'MH Photo Booth Studio',
      short_name: 'MH Booth',
      lang: 'es',
      start_url: '/',
      scope: '/',
      display: 'standalone',
      theme_color: '#061711',
      background_color: '#04110b'
    });
    expect(manifest.icons.map((icon) => [icon.src, icon.sizes, icon.purpose])).toEqual([
      ['/icons/icon-192.png', '192x192', 'any'],
      ['/icons/icon-512.png', '512x512', 'any'],
      ['/icons/icon-maskable-512.png', '512x512', 'maskable']
    ]);
  });
});

describe('precacheList', () => {
  it('drops sw.js, vercel.json and a .woff that has a .woff2 twin', () => {
    const list = precacheList([
      'index.html',
      'sw.js',
      'vercel.json',
      'assets/index-AbCd1234.js',
      'assets/inter-latin-400-normal-B-2dbOfA.woff2',
      'assets/inter-latin-400-normal-DMNTwV-V.woff',
      'assets/only-woff-normal-QwErTy12.woff',
      'icons/icon-192.png'
    ]);
    expect(list).toEqual([
      '/assets/index-AbCd1234.js',
      '/assets/inter-latin-400-normal-B-2dbOfA.woff2',
      '/assets/only-woff-normal-QwErTy12.woff',
      '/icons/icon-192.png',
      '/index.html'
    ]);
  });

  it('strips the 8-character hash even when it contains a dash', () => {
    expect(fontBase('assets/cinzel-latin-500-normal-B-2dbOfA.woff2')).toBe('assets/cinzel-latin-500-normal');
    expect(fontBase('assets/cinzel-latin-500-normal-DMNTwV-V.woff')).toBe('assets/cinzel-latin-500-normal');
  });
});

describe('secret scan', () => {
  it('only watches values (8+ chars) of env vars named like keys, tokens, secrets or passwords', () => {
    const values = secretValues({
      API_KEY: 'abcdefgh',
      upload_token: 'tok-12345678',
      MY_SECRET: 'short',
      DB_PASSWORD: 'hunter2hunter2',
      HOME: 'C:/Users/someone',
      EMPTY_KEY: undefined,
      LABEL_KEY: 'UPLOAD_API_KEY'
    });
    expect(values.map((entry) => entry.name).sort()).toEqual(['API_KEY', 'DB_PASSWORD', 'upload_token']);
  });

  it('reports the file and the variable name, never the value', () => {
    const problems = findSecrets(
      [
        { fileName: 'assets/a.js', text: `const x = "${PLANTED}";` },
        { fileName: 'assets/b.js', text: 'const t = "vercel_blob_rw_abc";' },
        { fileName: 'assets/c.js', text: 'const label = "UPLOAD_API_KEY";' }
      ],
      { FAKE_API_KEY: PLANTED, UPLOAD_API_KEY: 'another-real-value' }
    );
    expect(problems).toHaveLength(2);
    expect(problems.join('\n')).toContain('FAKE_API_KEY');
    expect(problems.join('\n')).toContain('vercel_blob_rw_');
    expect(problems.join('\n')).not.toContain(PLANTED);
  });
});

describe('pbsPwaPlugin in a real Vite build', { timeout: 60_000 }, () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pbs-pwa-plugin-'));
    mkdirSync(join(root, 'public', 'icons'), { recursive: true });
    for (const icon of ICONS) writeFileSync(join(root, 'public', icon.src), 'png');
    writeFileSync(join(root, 'public', 'vercel.json'), '{}');
    writeFileSync(join(root, 'tokens.css'), TOKENS);
    writeFileSync(join(root, 'index.html'), '<!doctype html><html><body><script type="module" src="./main.js"></script></body></html>');
    writeFileSync(join(root, 'sw.js'), `self.addEventListener('install', () => console.log(${PRECACHE_GLOBAL}));\n`);
    writeMain('document.title = "MH";');
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function writeMain(code: string): void {
    writeFileSync(join(root, 'main.js'), `${code}\n`);
  }

  type Output = Array<{ fileName: string; type: 'asset' | 'chunk'; code?: string; source?: string | Uint8Array }>;

  async function runBuild(options: Partial<PwaPluginOptions> = {}): Promise<Output> {
    const result = await build({
      root,
      configFile: false,
      logLevel: 'silent',
      publicDir: join(root, 'public'),
      plugins: [pbsPwaPlugin({ buildId: 'b-test', tokensPath: join(root, 'tokens.css'), env: {}, ...options })],
      build: {
        write: false,
        outDir: join(root, 'dist'),
        rollupOptions: {
          input: { index: join(root, 'index.html'), sw: join(root, 'sw.js') },
          output: { entryFileNames: (chunk) => (chunk.name === 'sw' ? 'sw.js' : 'assets/[name]-[hash].js') }
        }
      }
    });
    const outputs = Array.isArray(result) ? result : [result];
    return outputs.flatMap((out) => ('output' in out ? (out.output as unknown as Output) : []));
  }

  it('emits the manifest and injects the precache list and build id into sw.js', async () => {
    const output = await runBuild();
    const manifest = output.find((file) => file.fileName === 'manifest.webmanifest');
    expect(JSON.parse(String(manifest?.source))).toMatchObject({ theme_color: '#061711', background_color: '#04110b' });

    const sw = output.find((file) => file.fileName === 'sw.js');
    const match = new RegExp(`^${PRECACHE_GLOBAL.replace('.', '\\.')}=(\\{.*?\\});`).exec(sw?.code ?? '');
    expect(match).not.toBeNull();
    const injected = JSON.parse(match?.[1] ?? '{}') as { buildId: string; files: string[] };
    expect(injected.buildId).toBe('b-test');
    expect(injected.files).toEqual(expect.arrayContaining(['/index.html', '/manifest.webmanifest', ...ICONS.map((i) => i.src)]));
    expect(injected.files.some((file) => /^\/assets\/index-.+\.js$/.test(file))).toBe(true);
    expect(injected.files).not.toContain('/sw.js');
    expect(injected.files).not.toContain('/vercel.json');
  });

  it('fails when a build-time secret value is planted in a chunk, without printing it', async () => {
    writeMain(`document.title = "${PLANTED}";`);
    const failure = await runBuild({ env: { FAKE_API_KEY: PLANTED } }).then(
      () => null,
      (err: unknown) => err as Error
    );
    expect(failure).toBeInstanceOf(Error);
    expect(failure?.message).toContain('FAKE_API_KEY');
    expect(failure?.message).not.toContain(PLANTED);
  });

  it('passes with the literal UPLOAD_API_KEY in a chunk', async () => {
    writeMain('document.title = "Clave UPLOAD_API_KEY";');
    await expect(runBuild({ env: { UPLOAD_API_KEY: 'UPLOAD_API_KEY', OTHER_TOKEN: 'not-in-the-bundle' } })).resolves.toBeDefined();
  });

  it('fails when a Vercel Blob read-write token is in a chunk', async () => {
    writeMain('document.title = "vercel_blob_rw_XYZ";');
    await expect(runBuild()).rejects.toThrow(/vercel_blob_rw_/);
  });

  it('fails when the theme tokens are missing', async () => {
    writeFileSync(join(root, 'tokens.css'), ':root { --green-950: #04110b; }');
    await expect(runBuild()).rejects.toThrow(/--green-900/);
  });

  it('fails when an icon file is missing', async () => {
    rmSync(join(root, 'public', 'icons', 'icon-maskable-512.png'));
    await expect(runBuild()).rejects.toThrow(/icon-maskable-512\.png/);
  });
});
