import { describe, expect, it, vi } from 'vitest';
import { createGestureRunner, type GestureEnv } from '../display/gesture';

/**
 * runNowOrOnNextGesture (final spec §9): fullscreen and the public popup need a
 * user activation. With one, the task runs at once; without, it waits for the next
 * real input that carries activation. A task that consumes the activation (a popup)
 * leaves the next one for the following tap.
 */

function fakeEnv(active = false) {
  const state = { active, listening: false };
  let input: (() => void) | null = null;
  const env: GestureEnv = {
    isActive: () => state.active,
    listen(onInput) {
      state.listening = true;
      input = onInput;
      return () => {
        state.listening = false;
        input = null;
      };
    }
  };
  /** Simulates one input event; `active` = whether the browser granted activation for it. */
  const tap = (activeNow = true): void => {
    state.active = activeNow;
    input?.();
  };
  return { env, state, tap };
}

describe('gesture runner', () => {
  it('runs at once while the page has user activation', async () => {
    const { env, state } = fakeEnv(true);
    const runner = createGestureRunner(env);
    const task = vi.fn(() => 'done');
    await expect(runner.runNowOrOnNextGesture(task)).resolves.toBe('done');
    expect(task).toHaveBeenCalledTimes(1);
    expect(state.listening).toBe(false);
  });

  it('without activation waits for the next activating input, then stops listening', async () => {
    const { env, state, tap } = fakeEnv(false);
    const runner = createGestureRunner(env);
    const task = vi.fn(() => 42);
    const result = runner.runNowOrOnNextGesture(task, 'Toca la pantalla');
    expect(task).not.toHaveBeenCalled();
    expect(state.listening).toBe(true);
    expect(runner.pendingHints()).toEqual(['Toca la pantalla']);
    tap(false); // e.g. a touch pointerdown: no activation yet
    expect(task).not.toHaveBeenCalled();
    tap(true);
    await expect(result).resolves.toBe(42);
    expect(state.listening).toBe(false);
    expect(runner.pendingHints()).toEqual([]);
  });

  it('runs queued tasks in order and leaves the rest for the next tap once activation is consumed', async () => {
    const { env, state, tap } = fakeEnv(false);
    const runner = createGestureRunner(env);
    const order: string[] = [];
    const fullscreen = runner.runNowOrOnNextGesture(() => {
      order.push('fullscreen');
      state.active = false; // the browser consumed the activation
    });
    const popup = runner.runNowOrOnNextGesture(() => order.push('popup'));
    tap(true);
    await fullscreen;
    expect(order).toEqual(['fullscreen']);
    tap(true);
    await popup;
    expect(order).toEqual(['fullscreen', 'popup']);
  });

  it('runs every queued task on one tap when the activation is not consumed', async () => {
    const { env, tap } = fakeEnv(false);
    const runner = createGestureRunner(env);
    const a = runner.runNowOrOnNextGesture(() => 'a');
    const b = runner.runNowOrOnNextGesture(() => 'b');
    tap(true);
    await expect(Promise.all([a, b])).resolves.toEqual(['a', 'b']);
  });

  it('a failing task rejects its own promise and does not block the queue', async () => {
    const { env, tap } = fakeEnv(false);
    const runner = createGestureRunner(env);
    const bad = runner.runNowOrOnNextGesture(() => {
      throw new Error('blocked');
    });
    const good = runner.runNowOrOnNextGesture(() => 'ok');
    tap(true);
    await expect(bad).rejects.toThrow('blocked');
    await expect(good).resolves.toBe('ok');
  });

  it('withdraw drops a waiting task, resolves it with the given value and clears its hint', async () => {
    const { env, state, tap } = fakeEnv(false);
    const runner = createGestureRunner(env);
    const task = vi.fn(() => 'ran');
    const result = runner.runNowOrOnNextGesture(task, 'Toca');
    expect(runner.withdraw(task, 'skipped')).toBe(true);
    await expect(result).resolves.toBe('skipped');
    expect(runner.pendingHints()).toEqual([]);
    expect(state.listening).toBe(false);
    tap(true);
    expect(task).not.toHaveBeenCalled();
    expect(runner.withdraw(task, 'again')).toBe(false);
  });

  it('a task already running "now" that throws rejects instead of throwing synchronously', async () => {
    const { env } = fakeEnv(true);
    const runner = createGestureRunner(env);
    await expect(
      runner.runNowOrOnNextGesture(() => {
        throw new Error('nope');
      })
    ).rejects.toThrow('nope');
  });
});
