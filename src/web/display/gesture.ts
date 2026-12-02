/**
 * Fullscreen and window.open need a user activation (final spec §9). EventModeScreen
 * asks for both from its mount effect: the first usually runs at once (the click on
 * "Modo evento" is still active) and consumes the activation; the second waits for
 * the operator's next tap. Inputs are caught in the capture phase on window, before
 * any screen handler sees them.
 */

export interface GestureEnv {
  /** Whether the page has transient user activation right now. */
  isActive(): boolean;
  /** Starts listening for user input; returns the function that stops it. */
  listen(onInput: () => void): () => void;
}

export interface GestureRunner {
  /** Runs `task` now if the page has activation, else on the next activating input. */
  runNowOrOnNextGesture<T>(task: () => T, hint?: string): Promise<T>;
  /**
   * Drops `task` if it is still waiting for a tap (it is no longer needed) and
   * resolves its promise with `value`. False when it already ran or was never queued.
   */
  withdraw<T>(task: () => T, value: T): boolean;
  /** Hints of the tasks still waiting for a tap (shown to the operator). */
  pendingHints(): string[];
  onPendingChange(listener: (hints: string[]) => void): () => void;
}

interface Pending {
  task: () => unknown;
  run: () => void;
  settle: (value: unknown) => void;
  hint: string | null;
}

/** Events that can carry activation: pointerdown (mouse), pointerup/click (touch), keydown. */
const INPUT_EVENTS = ['pointerdown', 'pointerup', 'click', 'keydown'] as const;

export function createGestureRunner(env: GestureEnv): GestureRunner {
  const queue: Pending[] = [];
  const listeners = new Set<(hints: string[]) => void>();
  let stopListening: (() => void) | null = null;

  const hints = (): string[] => queue.flatMap((item) => (item.hint ? [item.hint] : []));
  const changed = (): void => {
    for (const listener of listeners) listener(hints());
  };

  const stopIfIdle = (): void => {
    if (queue.length > 0) return;
    stopListening?.();
    stopListening = null;
  };

  const onInput = (): void => {
    if (!env.isActive()) return;
    // The first waiting task always gets this input; the next ones only while activation lasts.
    do {
      queue.shift()?.run();
    } while (queue.length > 0 && env.isActive());
    stopIfIdle();
    changed();
  };

  function settle<T>(task: () => T, resolve: (value: T) => void, reject: (reason: unknown) => void): void {
    try {
      resolve(task());
    } catch (err) {
      reject(err);
    }
  }

  return {
    runNowOrOnNextGesture<T>(task: () => T, hint?: string): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        if (queue.length === 0 && env.isActive()) {
          settle(task, resolve, reject);
          return;
        }
        queue.push({ task, run: () => settle(task, resolve, reject), settle: (value) => resolve(value as T), hint: hint ?? null });
        stopListening ??= env.listen(onInput);
        changed();
      });
    },
    withdraw<T>(task: () => T, value: T): boolean {
      const index = queue.findIndex((item) => item.task === task);
      if (index < 0) return false;
      const [item] = queue.splice(index, 1);
      item.settle(value);
      stopIfIdle();
      changed();
      return true;
    },
    pendingHints: hints,
    onPendingChange(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    }
  };
}

/** The browser: navigator.userActivation (Chrome/Edge ≥72); without it, try at once. */
export const browserGestureEnv: GestureEnv = {
  isActive: () => navigator.userActivation?.isActive ?? true,
  listen(onInput) {
    const handler = (): void => onInput();
    for (const type of INPUT_EVENTS) window.addEventListener(type, handler, { capture: true });
    return () => {
      for (const type of INPUT_EVENTS) window.removeEventListener(type, handler, { capture: true });
    };
  }
};

let shared: GestureRunner | null = null;

/** The page-wide runner (created on first use, so specs without a window never touch it). */
export function gestures(): GestureRunner {
  shared ??= createGestureRunner(browserGestureEnv);
  return shared;
}

export function runNowOrOnNextGesture<T>(task: () => T, hint?: string): Promise<T> {
  return gestures().runNowOrOnNextGesture(task, hint);
}
