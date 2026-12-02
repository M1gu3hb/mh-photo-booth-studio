import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { NON_LITERAL, nodeGlobalUses, runtimeImports } from './fenceScan';

/**
 * Import fence for the browser build: runtime code under src/web may only reach
 * @shared, @renderer, an explicit allowlist of browser npm packages and an explicit
 * allowlist of pure src/main files. Web, allowlisted main and reached @shared files
 * are followed transitively, and none of them may read a Node-only global.
 * Type-only imports are erased at build time and are ignored. Build-time Node code
 * (src/web/build) and tests are exempt.
 */
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const WEB_DIR = join(REPO, 'src', 'web');
const MAIN_DIR = join(REPO, 'src', 'main');
const SHARED_DIR = join(REPO, 'src', 'shared');
const RENDERER_DIR = join(REPO, 'src', 'renderer');
const EXEMPT_DIRS = [join(WEB_DIR, 'build'), join(WEB_DIR, '__tests__')];
const ALIASES: ReadonlyArray<[string, string]> = [
  ['@shared/', SHARED_DIR],
  ['@renderer/', RENDERER_DIR],
  ['@main/', MAIN_DIR]
];
const MAIN_ALLOWLIST = [
  'services/templates/validateTemplate.ts',
  'services/settings/SettingsService.ts',
  'services/print/sheetHtml.ts',
  // Pure retry selection + publish-file choice of the desktop WebService (type-only imports).
  'services/web/uploadQueue.ts'
];
const FORBIDDEN_PACKAGES = ['electron', 'better-sqlite3', 'adm-zip', 'ws', 'image-size'];
/** The only npm packages browser code may import (dev tools such as fake-indexeddb or vite never ship). */
const BROWSER_PACKAGES = [
  'idb',
  'fflate',
  'qrcode',
  '@vercel/blob',
  'react',
  'react-dom',
  'react-router-dom',
  'lucide-react'
];
const NODE_BUILTINS = new Set(builtinModules);
const EXTENSIONS = ['', '.ts', '.tsx', '.d.ts', `${sep}index.ts`, `${sep}index.tsx`];

const rel = (file: string): string => relative(REPO, file).split(sep).join('/');
const isInside = (file: string, dir: string): boolean => file.startsWith(dir + sep);

function resolveFile(base: string): string | null {
  for (const ext of EXTENSIONS) {
    const candidate = base + ext;
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

function packageName(spec: string): string {
  const parts = spec.split('/');
  return spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

type Resolution = { violation: string } | { follow: string | null };

/** Where a repo file may be imported from browser code; `follow` = its imports must be checked too. */
function classifyTarget(target: string): Resolution {
  const isSource = /\.tsx?$/.test(target) && !target.endsWith('.d.ts');
  if (isInside(target, RENDERER_DIR)) return { follow: null };
  if (isInside(target, SHARED_DIR) || isInside(target, WEB_DIR)) return { follow: isSource ? target : null };
  if (isInside(target, MAIN_DIR)) {
    const mainPath = relative(MAIN_DIR, target).split(sep).join('/');
    return MAIN_ALLOWLIST.includes(mainPath)
      ? { follow: target }
      : { violation: `src/main file outside the allowlist (${mainPath})` };
  }
  return { violation: `outside the allowed roots (${rel(target)})` };
}

/** Classifies one specifier imported by `fromFile`. Aliases are resolved, so '..' cannot escape them. */
function classify(fromFile: string, spec: string): Resolution {
  if (spec === NON_LITERAL) return { violation: 'non-literal dynamic import or require()' };
  if (spec.startsWith('node:') || NODE_BUILTINS.has(packageName(spec))) {
    return { violation: `Node builtin '${spec}'` };
  }
  const alias = ALIASES.find(([prefix]) => spec.startsWith(prefix));
  if (alias || spec.startsWith('.')) {
    const base = alias ? join(alias[1], spec.slice(alias[0].length)) : resolve(dirname(fromFile), spec);
    const target = resolveFile(base);
    return target ? classifyTarget(target) : { violation: `unresolved '${spec}'` };
  }
  const name = packageName(spec);
  if (FORBIDDEN_PACKAGES.includes(name)) return { violation: `forbidden package '${name}'` };
  if (!BROWSER_PACKAGES.includes(name)) return { violation: `package '${name}' is not on the browser allowlist` };
  return { follow: null };
}

/** Walks runtime imports from `entries`, following web, @shared and allowlisted main files transitively. */
function fenceViolations(entries: Array<{ file: string; source?: string }>): string[] {
  const violations: string[] = [];
  const seen = new Set<string>();
  const queue = [...entries];
  while (queue.length > 0) {
    const { file, source } = queue.shift() as { file: string; source?: string };
    if (seen.has(file)) continue;
    seen.add(file);
    const text = source ?? readFileSync(file, 'utf8');
    for (const spec of runtimeImports(file, text)) {
      const result = classify(file, spec);
      if ('violation' in result) violations.push(`${rel(file)} -> ${result.violation}`);
      else if (result.follow) queue.push({ file: result.follow });
    }
    for (const use of nodeGlobalUses(file, text)) {
      violations.push(`${rel(file)} -> Node-only global ${use}`);
    }
  }
  return violations;
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

function runtimeWebFiles(): string[] {
  return walk(WEB_DIR).filter(
    (file) =>
      /\.tsx?$/.test(file) &&
      !file.endsWith('.d.ts') &&
      !file.endsWith('.spec.ts') &&
      !EXEMPT_DIRS.some((dir) => isInside(file, dir))
  );
}

describe('import fence (self-test on synthetic sources)', () => {
  const fake = join(WEB_DIR, 'api', '__fence_probe__.ts');
  const check = (source: string): string[] => fenceViolations([{ file: fake, source }]);
  const expectFlagged = (...sources: string[]): void => {
    for (const source of sources) expect(check(source), source).not.toEqual([]);
  };

  it('ignores type-only imports and exports', () => {
    expect(check(`import type { App } from 'electron';\nexport type { Db } from 'better-sqlite3';`)).toEqual([]);
    expect(check(`import type Ws = require('ws');`)).toEqual([]);
  });

  it('flags Node builtins with and without the node: prefix', () => {
    expectFlagged(`import { readFileSync } from 'node:fs';`, `import path from 'path';`);
  });

  it('flags forbidden packages, including side-effect, re-export and dynamic forms', () => {
    expectFlagged(
      `import 'electron';`,
      `export { default } from 'adm-zip';`,
      `const ws = await import('ws');`,
      `import { imageSize } from 'image-size';`,
      `import { type X, Y } from 'better-sqlite3';`
    );
  });

  it('flags npm packages that are not on the browser allowlist (dev tools never ship)', () => {
    expectFlagged(
      `import 'fake-indexeddb/auto';`,
      `import { defineConfig } from 'vite';`,
      `import { expect } from 'vitest';`,
      `import { defineConfig } from 'electron-vite';`,
      `import { build } from 'electron-builder';`,
      `import packager from '@electron/packager';`,
      `import ts from 'typescript';`
    );
  });

  it('flags non-literal dynamic imports, require() and import-equals require', () => {
    expectFlagged(
      `const name = 'ws';\nawait import(name);`,
      `const fs = require('fs');`,
      `import fs = require('fs');`,
      `import Database = require('better-sqlite3');`
    );
  });

  it('allows shared, renderer, browser packages and allowlisted main files', () => {
    const source = [
      `import { ok } from '@shared/types/result';`,
      `import '@renderer/main';`,
      `import { openDB } from 'idb';`,
      `import { unzipSync } from 'fflate';`,
      `import { upload } from '@vercel/blob/client';`,
      `import { validateTemplate } from '@main/services/templates/validateTemplate';`,
      `import { SettingsService } from '../../main/services/settings/SettingsService';`
    ].join('\n');
    expect(check(source)).toEqual([]);
  });

  it('flags src/main files outside the allowlist, alias traversal and paths outside the roots', () => {
    expectFlagged(
      `import { SessionService } from '@main/services/sessions/SessionService';`,
      `import { handle } from '@shared/../main/ipc/handle';`,
      `import { SessionService } from '@renderer/../main/services/sessions/SessionService';`,
      `import { x } from '../../../website/lib/folio';`
    );
  });

  it('flags value reads of Node-only globals', () => {
    expectFlagged(
      `const bytes = Buffer.from('x');`,
      `const key = process.env.KEY;`,
      `setImmediate(() => undefined);`,
      `const here = __dirname;`,
      `const g = global.fetch;`,
      `const o = { process };`
    );
  });

  it('ignores Node global names used as properties, types or typeof guards', () => {
    const source = [
      `const o = { process: 1, Buffer: 2 };`,
      `const p = o.process;`,
      `const { process: renamed } = o;`,
      `let timer: NodeJS.Timeout | undefined;`,
      `type Env = typeof process;`,
      `const hasNode = typeof process !== 'undefined';`,
      `export { p, renamed, timer, hasNode };`,
      `export type { Env };`
    ].join('\n');
    expect(check(source)).toEqual([]);
  });
});

describe('import fence (real src/web tree)', () => {
  it('runtime imports stay inside the browser-safe fence', () => {
    const files = runtimeWebFiles();
    expect(files.length).toBeGreaterThan(0);
    expect(fenceViolations(files.map((file) => ({ file })))).toEqual([]);
  });

  it('has no .js, .mjs or .cjs files under src/web', () => {
    const scripts = walk(WEB_DIR).filter((file) => /\.(c|m)?js$/.test(file)).map(rel);
    expect(scripts).toEqual([]);
  });

  it('keeps the service worker import-free', () => {
    const sw = join(WEB_DIR, 'pwa', 'sw.ts');
    if (!existsSync(sw)) return;
    expect(runtimeImports(sw, readFileSync(sw, 'utf8'))).toEqual([]);
  });

  it('browser allowlist names declared packages and never a forbidden one', () => {
    const pkg = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    const declared = new Set([...Object.keys(pkg.dependencies), ...Object.keys(pkg.devDependencies)]);
    expect(BROWSER_PACKAGES.filter((name) => !declared.has(name))).toEqual([]);
    expect(BROWSER_PACKAGES.filter((name) => FORBIDDEN_PACKAGES.includes(name))).toEqual([]);
  });
});
