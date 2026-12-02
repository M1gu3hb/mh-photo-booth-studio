import { toAppError } from '@shared/errors/appError';
import { QUEUE_INTERVAL_MS } from '../config';
import { logErrorOnce } from '../logging/ringLog';
import { onQueueRunRequest } from './queueSignal';

/**
 * The upload queue's heartbeat, in the operator window only (install.ts never
 * starts it in the #/publico popup): at boot, on 'online', every 60 s and when a
 * new key is saved. Windows of the same profile are serialized with the Web Lock
 * 'pbs-web-queue' (ifAvailable: a busy lock means another window is draining).
 */

export const QUEUE_LOCK = 'pbs-web-queue';

/** What one tick drains (WebRetryRunner.drainDue). */
export interface Drainable {
  drainDue(): Promise<void>;
}

type Target = Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;
type LockRequest = (name: string, options: LockOptions, callback: (lock: Lock | null) => Promise<void>) => Promise<void>;

export interface RetryLoopOptions {
  /** The current runner (the web context may be rebuilt with a new connection). */
  runner: () => Promise<Drainable>;
  target?: Target;
  intervalMs?: number;
  /** Web Locks; null runs unlocked (one window only). */
  locks?: Pick<LockManager, 'request'> | null;
}

export interface RetryLoop {
  /** Runs one drain now (or once more after the running one); resolves when idle. */
  tick(): Promise<void>;
  stop(): void;
}

function defaultLocks(): Pick<LockManager, 'request'> | null {
  return typeof navigator !== 'undefined' && navigator.locks ? navigator.locks : null;
}

export function startRetryLoop(options: RetryLoopOptions): RetryLoop {
  const target = options.target ?? window;
  const locks = options.locks === undefined ? defaultLocks() : options.locks;
  let running: Promise<void> | null = null;
  let again = false;

  const drainOnce = async (): Promise<void> => {
    const work = async (): Promise<void> => (await options.runner()).drainDue();
    if (!locks) return work();
    await (locks.request as LockRequest)(QUEUE_LOCK, { ifAvailable: true }, async (lock) => {
      if (lock) await work();
    });
  };

  const loop = async (): Promise<void> => {
    do {
      again = false;
      try {
        await drainOnce();
      } catch (err) {
        // Background failures are shown per row in "Página web"; log one entry, not one per minute.
        logErrorOnce(toAppError(err, 'app'));
      }
    } while (again);
  };

  const tick = (): Promise<void> => {
    if (running) {
      again = true;
      return running;
    }
    running = loop().finally(() => {
      running = null;
    });
    return running;
  };

  const onOnline = (): void => void tick();
  target.addEventListener('online', onOnline);
  const timer = setInterval(() => void tick(), options.intervalMs ?? QUEUE_INTERVAL_MS);
  const unsubscribe = onQueueRunRequest(() => void tick());
  void tick();

  return {
    tick,
    stop: () => {
      target.removeEventListener('online', onOnline);
      clearInterval(timer);
      unsubscribe();
    }
  };
}
