import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as DisplayApi from '../api/display';
import type * as OperatorLock from '../display/operatorLock';

/**
 * One operator window at a time (the desktop's single-instance lock): the app opened
 * twice must not start or print one guest session twice. The second window waits
 * for the Web Lock, warns, ignores the live link, and takes over when the first closes.
 */

/** navigator.locks in exclusive mode: one holder, the others wait in order. */
function fakeLocks() {
  let held = false;
  const waiting: Array<() => void> = [];
  const request = vi.fn((_name: string, callback: () => Promise<never>) => {
    const grant = (): void => {
      held = true;
      void callback();
    };
    if (held) waiting.push(grant);
    else grant();
    return new Promise<never>(() => undefined);
  });
  return {
    locks: { request } as unknown as Pick<LockManager, 'request'>,
    request,
    /** The holder window closes or reloads. */
    release() {
      held = false;
      waiting.shift()?.();
    }
  };
}

describe('operator window lock', () => {
  let lock: typeof OperatorLock;
  let timers: Array<() => void>;
  let onSecond: ReturnType<typeof vi.fn>;
  let onPrimary: ReturnType<typeof vi.fn>;

  const env = (locks: Pick<LockManager, 'request'> | undefined): OperatorLock.OperatorLockEnv => ({
    locks,
    setTimer(fn) {
      timers.push(fn);
      return () => {
        const index = timers.indexOf(fn);
        if (index >= 0) timers.splice(index, 1);
      };
    },
    onSecond,
    onPrimary
  });
  const graceEnds = () => timers.splice(0).forEach((fn) => fn());

  beforeEach(async () => {
    vi.resetModules();
    timers = [];
    onSecond = vi.fn();
    onPrimary = vi.fn();
    lock = await import('../display/operatorLock');
  });

  it('the first window takes the lock and drives the guests', () => {
    const fake = fakeLocks();
    lock.claimOperatorWindow(env(fake.locks));
    graceEnds();
    expect(fake.request).toHaveBeenCalledWith(lock.OPERATOR_LOCK, expect.any(Function));
    expect(lock.isSecondaryOperator()).toBe(false);
    expect(onSecond).not.toHaveBeenCalled();
  });

  it('a second window warns and stays out until the first one closes, then takes over', () => {
    const fake = fakeLocks();
    fake.request(lock.OPERATOR_LOCK, () => new Promise<never>(() => undefined)); // the other window
    lock.claimOperatorWindow(env(fake.locks));
    expect(lock.isSecondaryOperator()).toBe(false); // still within the reload grace
    graceEnds();
    expect(lock.isSecondaryOperator()).toBe(true);
    expect(onSecond).toHaveBeenCalledTimes(1);
    fake.release();
    expect(lock.isSecondaryOperator()).toBe(false);
    expect(onPrimary).toHaveBeenCalledTimes(1);
  });

  it('after an F5 the old page releases the lock a moment late: the reloaded window is never the second one', () => {
    const fake = fakeLocks();
    fake.request(lock.OPERATOR_LOCK, () => new Promise<never>(() => undefined)); // the page being unloaded
    lock.claimOperatorWindow(env(fake.locks));
    fake.release();
    graceEnds();
    expect(lock.isSecondaryOperator()).toBe(false);
    expect(onSecond).not.toHaveBeenCalled();
  });

  it('without Web Locks, or when they are refused, every window acts as the only one', async () => {
    lock.claimOperatorWindow(env(undefined));
    graceEnds();
    expect(lock.isSecondaryOperator()).toBe(false);
    const refused = { request: vi.fn(() => Promise.reject(new Error('SecurityError'))) } as unknown as Pick<LockManager, 'request'>;
    lock.claimOperatorWindow(env(refused));
    await Promise.resolve();
    await Promise.resolve();
    graceEnds();
    expect(lock.isSecondaryOperator()).toBe(false);
    expect(onSecond).not.toHaveBeenCalled();
  });
});

describe('live link in a second operator window', () => {
  it('ignores the public screen commands and publishes nothing, until it becomes the operator', async () => {
    vi.resetModules();
    const lock: typeof OperatorLock = await import('../display/operatorLock');
    const { liveApi }: typeof DisplayApi = await import('../api/display');
    const { createLiveChannel } = await import('../live/channel');
    const fake = fakeLocks();
    fake.request(lock.OPERATOR_LOCK, () => new Promise<never>(() => undefined));
    const timers: Array<() => void> = [];
    lock.claimOperatorWindow({
      locks: fake.locks,
      setTimer: (fn) => (timers.push(fn), () => undefined),
      onSecond: () => undefined,
      onPrimary: () => undefined
    });
    timers.forEach((fn) => fn());
    expect(lock.isSecondaryOperator()).toBe(true);

    const live = liveApi();
    const onCommand = vi.fn();
    const onState = vi.fn();
    live.onCommand(onCommand);
    live.onState(onState);
    // What the public screen sends on 'pbs-live' reaches this window's channel too.
    const publicScreen = createLiveChannel('pbs-live');
    publicScreen.sendCommand('print');
    await expect(live.publishState({ phase: 'idle', photoIndex: 0, photoCount: 3 } as never)).resolves.toEqual({ ok: true, data: { ok: true } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(onCommand).not.toHaveBeenCalled();
    expect(onState).not.toHaveBeenCalled();

    fake.release(); // the first window closed: this one is the operator now
    publicScreen.sendCommand('start');
    await vi.waitFor(() => expect(onCommand).toHaveBeenCalledWith('start'));
    expect(onCommand).toHaveBeenCalledTimes(1);
    publicScreen.close();
  });
});
