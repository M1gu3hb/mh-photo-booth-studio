import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { parseEventDate, formatEventDateLong } from '../../src/shared/lib/eventDate';

let helperDir = '';
let helperUrl = '';

/**
 * The child process loads the helper compiled to plain JS with the project's
 * own TypeScript, so the regression check runs on ANY Node version (no reliance
 * on Node's built-in type stripping, which would otherwise skip it silently).
 */
beforeAll(() => {
  const source = readFileSync(resolve('src/shared/lib/eventDate.ts'), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  });
  helperDir = mkdtempSync(join(tmpdir(), 'pbs-eventdate-'));
  const file = join(helperDir, 'eventDate.mjs');
  writeFileSync(file, outputText, 'utf8');
  helperUrl = pathToFileURL(file).href;
});

afterAll(() => {
  if (helperDir) rmSync(helperDir, { recursive: true, force: true });
});

/**
 * Runs a snippet in a FRESH Node process whose local zone is `tz` and returns
 * its JSON output. A fresh process is the only reliable way to pin the zone
 * (the bug only shows in UTC-negative zones such as America/Mexico_City).
 */
function runInZone(tz: string, body: string): Record<string, unknown> {
  const script = `const m = await import(${JSON.stringify(helperUrl)});\n${body}`;
  const out = execFileSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', script], {
    env: { ...process.env, TZ: tz },
    encoding: 'utf8'
  });
  return JSON.parse(out.trim()) as Record<string, unknown>;
}

describe('parseEventDate', () => {
  it('reads yyyy-mm-dd as a LOCAL calendar day (no UTC shift)', () => {
    const date = parseEventDate('2026-12-05');
    expect(date).not.toBeNull();
    expect(date?.getFullYear()).toBe(2026);
    expect(date?.getMonth()).toBe(11);
    expect(date?.getDate()).toBe(5);
    expect(date?.getHours()).toBe(0);
  });

  it('accepts a date followed by a time and ignores the time part', () => {
    expect(parseEventDate('2026-12-05T23:30:00Z')?.getDate()).toBe(5);
  });

  it('rejects empty, malformed and overflowing dates', () => {
    expect(parseEventDate(null)).toBeNull();
    expect(parseEventDate('')).toBeNull();
    expect(parseEventDate('05/12/2026')).toBeNull();
    expect(parseEventDate('2026-02-31')).toBeNull();
    expect(parseEventDate('2026-13-01')).toBeNull();
  });
});

describe('formatEventDateLong', () => {
  it('formats in long es-MX style', () => {
    expect(formatEventDateLong('2026-12-05')).toBe('5 de diciembre de 2026');
  });

  it('returns empty for no date and the raw text when it cannot be parsed', () => {
    expect(formatEventDateLong(null)).toBe('');
    expect(formatEventDateLong('   ')).toBe('');
    expect(formatEventDateLong('sábado')).toBe('sábado');
  });

  it('shows the SAME day in America/Mexico_City (REN-01 regression)', () => {
    const result = runInZone(
      'America/Mexico_City',
      `console.log(JSON.stringify({
        zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        legacy: new Date('2026-12-05').toLocaleDateString('es-MX', { dateStyle: 'long' }),
        fixed: m.formatEventDateLong('2026-12-05'),
        day: m.parseEventDate('2026-12-05').getDate()
      }));`
    );
    expect(result.zone).toBe('America/Mexico_City');
    // The old code path really is wrong in this zone — proves the test bites.
    expect(result.legacy).toBe('4 de diciembre de 2026');
    expect(result.fixed).toBe('5 de diciembre de 2026');
    expect(result.day).toBe(5);
  });

  it('also keeps the day in a UTC-positive zone', () => {
    const result = runInZone(
      'Asia/Tokyo',
      `console.log(JSON.stringify({ fixed: m.formatEventDateLong('2026-12-05') }));`
    );
    expect(result.fixed).toBe('5 de diciembre de 2026');
  });
});
