import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearRingLog, readRingLog } from '../logging/ringLog';
import { requestQueueRun } from '../web/queueSignal';
import { QUEUE_LOCK, startRetryLoop, type RetryLoop } from '../web/retryLoop';

describe('upload retry loop (operator window heartbeat)', () => {
  let loop: RetryLoop | null = null;

  afterEach(() => {
    loop?.stop();
    loop = null;
    vi.useRealTimers();
  });

  const counter = () => {
    const drainDue = vi.fn(async () => undefined);
    return { drainDue, runner: async () => ({ drainDue }) };
  };

  it('drains at boot, on "online", on a queue request and every interval; stop() detaches all of it', async () => {
    vi.useFakeTimers();
    const { drainDue, runner } = counter();
    const target = new EventTarget();
    loop = startRetryLoop({ runner, target, locks: null, intervalMs: 60_000 });
    await vi.waitFor(() => expect(drainDue).toHaveBeenCalledTimes(1));
    target.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(drainDue).toHaveBeenCalledTimes(2));
    requestQueueRun();
    await vi.waitFor(() => expect(drainDue).toHaveBeenCalledTimes(3));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(drainDue).toHaveBeenCalledTimes(4);

    loop.stop();
    target.dispatchEvent(new Event('online'));
    requestQueueRun();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(drainDue).toHaveBeenCalledTimes(4);
  });

  it('a tick during a drain runs once more afterwards instead of in parallel', async () => {
    let release: () => void = () => undefined;
    let active = 0;
    let maxActive = 0;
    const drainDue = vi.fn(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      active -= 1;
    });
    loop = startRetryLoop({ runner: async () => ({ drainDue }), target: new EventTarget(), locks: null, intervalMs: 3_600_000 });
    await vi.waitFor(() => expect(drainDue).toHaveBeenCalledTimes(1));
    const first = loop.tick();
    void loop.tick();
    release();
    await vi.waitFor(() => expect(drainDue).toHaveBeenCalledTimes(2));
    release();
    await first;
    expect(maxActive).toBe(1);
  });

  it('uses the Web Lock with ifAvailable and skips when another window holds it', async () => {
    const { drainDue, runner } = counter();
    let held = true;
    const request = vi.fn(async (_name: string, _options: LockOptions, callback: (lock: Lock | null) => Promise<void>) =>
      callback(held ? null : ({ name: QUEUE_LOCK, mode: 'exclusive' } as Lock))
    );
    loop = startRetryLoop({ runner, target: new EventTarget(), locks: { request } as unknown as LockManager, intervalMs: 3_600_000 });
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    expect(request.mock.calls[0]?.slice(0, 2)).toEqual([QUEUE_LOCK, { ifAvailable: true }]);
    expect(drainDue).not.toHaveBeenCalled();
    held = false;
    await loop.tick();
    expect(drainDue).toHaveBeenCalledTimes(1);
  });

  it('logs a failing drain once, with only the four log fields', async () => {
    clearRingLog();
    const drainDue = vi.fn(async () => {
      throw new Error('red caída');
    });
    loop = startRetryLoop({ runner: async () => ({ drainDue }), target: new EventTarget(), locks: null, intervalMs: 3_600_000 });
    await vi.waitFor(() => expect(drainDue).toHaveBeenCalledTimes(1));
    await loop.tick();
    await loop.tick();
    const entries = readRingLog().filter((entry) => entry.code === 'UNEXPECTED_ERROR');
    expect(entries).toHaveLength(1);
    expect(Object.keys(entries[0] ?? {}).sort()).toEqual(['code', 'module', 'timestamp', 'userMessage']);
  });
});
