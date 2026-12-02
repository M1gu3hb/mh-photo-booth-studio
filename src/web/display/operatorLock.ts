import { hideBanner, showBanner } from '../pwa/banner';

/**
 * One operator window at a time, the browser twin of the desktop's single-instance
 * lock (src/main/index.ts, requestSingleInstanceLock). Every operator window hears
 * the public screen's commands on 'pbs-live', so a second window (the app launched
 * twice) would start or print the same guest session twice and could replay a stale
 * state to the guests. The first window holds the Web Lock 'pbs-operator' for its
 * whole life; another one waits for it, shows an alert and ignores the live link
 * until the first one closes, then takes over by itself.
 */

export const OPERATOR_LOCK = 'pbs-operator';
export const SECOND_WINDOW_BANNER_ID = 'pbs-second-window';
export const SECOND_WINDOW_TEXT = 'La app ya está abierta en otra ventana: ciérrala y usa solo una.';
/**
 * After an F5 the old page releases the lock a moment after the new one asks for it,
 * so a window only counts as the second one when the lock is still busy after this.
 */
export const OPERATOR_GRACE_MS = 1_500;

export interface OperatorLockEnv {
  /** navigator.locks; undefined in a browser without Web Locks (then every window acts). */
  locks: Pick<LockManager, 'request'> | undefined;
  setTimer(fn: () => void, ms: number): () => void;
  onSecond(): void;
  onPrimary(): void;
}

let secondary = false;

/** True while another operator window holds the app: this one ignores the live link. */
export function isSecondaryOperator(): boolean {
  return secondary;
}

/** Takes (or waits for) the operator lock; never rejects. */
export function claimOperatorWindow(env: OperatorLockEnv = browserOperatorEnv()): void {
  if (!env.locks) return;
  const cancelTimer = env.setTimer(() => {
    secondary = true;
    env.onSecond();
  }, OPERATOR_GRACE_MS);
  const becomeOperator = (): void => {
    cancelTimer();
    if (!secondary) return;
    secondary = false;
    env.onPrimary();
  };
  env.locks
    .request(OPERATOR_LOCK, () => {
      becomeOperator();
      // Held until this page goes away (close, reload, navigation).
      return new Promise<never>(() => undefined);
    })
    // Web Locks refused (e.g. an opaque origin): act as the only window.
    .catch(becomeOperator);
}

function browserOperatorEnv(): OperatorLockEnv {
  return {
    locks: typeof navigator !== 'undefined' && navigator.locks ? navigator.locks : undefined,
    setTimer(fn, ms) {
      const id = window.setTimeout(fn, ms);
      return () => window.clearTimeout(id);
    },
    onSecond: () => showBanner(SECOND_WINDOW_BANNER_ID, SECOND_WINDOW_TEXT),
    onPrimary: () => hideBanner(SECOND_WINDOW_BANNER_ID)
  };
}
