import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * In Modo evento the public window keeps the process alive. If the operator
 * window closes (e.g. it went blank and the operator closed it), the whole app
 * must quit — otherwise a relaunch only focuses the guest window and no
 * operator window is ever recreated (cross review S5).
 */
describe('operator window lifecycle (main/index.ts)', () => {
  const source = readFileSync(resolve('src/main/index.ts'), 'utf8');

  it('quits the app when the operator window is closed', () => {
    expect(source).toMatch(/mainWindow\.on\(\s*'closed',\s*\(\)\s*=>\s*app\.quit\(\)\s*\)/);
  });

  it('still stops the phone remote through before-quit (phones see "app closed")', () => {
    expect(source).toMatch(/app\.on\(\s*'before-quit'[\s\S]*?stopRemote\(REMOTE_CLOSE\.appQuit\)/);
  });
});
