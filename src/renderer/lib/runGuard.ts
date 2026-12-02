/**
 * Synchronous re-entry guard for an async action (REM-12). `run` claims the
 * guard before its first await, so two starts that land before React
 * re-renders (phone, public view, button) never both run; it is released when
 * the action settles, even if it throws.
 */
export interface RunGuard {
  isRunning(): boolean;
  /** Runs `action` unless another run is in flight; false when refused. */
  run(action: () => Promise<void>): Promise<boolean>;
}

export function createRunGuard(): RunGuard {
  let running = false;
  return {
    isRunning: () => running,
    async run(action) {
      if (running) return false;
      running = true;
      try {
        await action();
      } finally {
        running = false;
      }
      return true;
    }
  };
}
