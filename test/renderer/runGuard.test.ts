import { describe, it, expect } from 'vitest';
import { createRunGuard } from '../../src/renderer/lib/runGuard';

function deferred(): { promise: Promise<void>; resolve: () => void; reject: (err: Error) => void } {
  let resolve: () => void = () => undefined;
  let reject: (err: Error) => void = () => undefined;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('createRunGuard (REM-12)', () => {
  it('refuses a second start that lands before the first one awaited anything', async () => {
    const guard = createRunGuard();
    const gate = deferred();
    let runs = 0;
    const action = async (): Promise<void> => {
      runs += 1;
      await gate.promise;
    };
    const first = guard.run(action);
    expect(guard.isRunning()).toBe(true); // claimed synchronously
    expect(await guard.run(action)).toBe(false);
    gate.resolve();
    expect(await first).toBe(true);
    expect(runs).toBe(1);
    expect(guard.isRunning()).toBe(false);
  });

  it('is free again after a failed run, and the failure still reaches the caller', async () => {
    const guard = createRunGuard();
    const gate = deferred();
    const failing = guard.run(() => gate.promise);
    gate.reject(new Error('sessions.start failed'));
    await expect(failing).rejects.toThrow('sessions.start failed');
    expect(guard.isRunning()).toBe(false);
    expect(await guard.run(async () => undefined)).toBe(true);
  });
});
