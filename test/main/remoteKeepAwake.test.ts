import { beforeEach, describe, it, expect, vi } from 'vitest';

/**
 * startRemote/stopRemote keep the PC awake only while the LAN server runs.
 * Electron's powerSaveBlocker and the RemoteBridge are faked; the fake bridge
 * reproduces the real one's ordering: stop() waits for an in-flight start.
 */
const fake = vi.hoisted(() => {
  const active = new Set<number>();
  let nextId = 1;
  const blocker = {
    start: (): number => {
      const id = nextId;
      nextId += 1;
      active.add(id);
      return id;
    },
    stop: (id: number): void => {
      active.delete(id);
    },
    isStarted: (id: number): boolean => active.has(id)
  };

  interface Deferred {
    promise: Promise<void>;
    resolve: () => void;
    reject: (err: Error) => void;
  }
  const state: { next: Deferred | null } = { next: null };

  class FakeBridge {
    private running = false;
    private starting: Promise<{ running: boolean }> | null = null;

    setScreens(): void {
      /* presence is not under test here */
    }

    isRunning(): boolean {
      return this.running;
    }

    start(): Promise<{ running: boolean }> {
      const gate = state.next;
      this.starting = (gate ? gate.promise : Promise.resolve()).then(() => {
        this.running = true;
        return { running: true };
      });
      return this.starting;
    }

    async stop(): Promise<void> {
      if (this.starting) {
        try {
          await this.starting;
        } catch {
          /* failed start: nothing to stop */
        }
      }
      this.running = false;
    }
  }

  function gate(): Deferred {
    let resolve: () => void = () => undefined;
    let reject: (err: Error) => void = () => undefined;
    const promise = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    const deferred = { promise, resolve, reject };
    state.next = deferred;
    return deferred;
  }

  return { active, blocker, FakeBridge, gate, state };
});

vi.mock('electron', () => ({ powerSaveBlocker: fake.blocker }));
vi.mock('../../src/main/services/remote/RemoteBridge', () => ({ RemoteBridge: fake.FakeBridge }));

import { startRemote, stopRemote } from '../../src/main/services/remote';

beforeEach(async () => {
  fake.state.next = null;
  await stopRemote();
  fake.active.clear();
});

describe('remote keep-awake (power-save blocker)', () => {
  it('blocks suspension while the server runs and releases it on Desactivar', async () => {
    await startRemote(41890);
    expect(fake.active.size).toBe(1);
    await startRemote(41890); // already running: still one blocker
    expect(fake.active.size).toBe(1);
    await stopRemote();
    expect(fake.active.size).toBe(0);
  });

  it('does not leave the PC awake when Desactivar overlaps an Activar still starting', async () => {
    const gate = fake.gate();
    const starting = startRemote(41890);
    const stopping = stopRemote();
    gate.resolve();
    await starting;
    await stopping;
    expect(fake.active.size).toBe(0);
  });

  it('takes no blocker when the server could not start', async () => {
    const gate = fake.gate();
    const starting = startRemote(41890);
    gate.reject(new Error('EADDRINUSE'));
    await expect(starting).rejects.toThrow('EADDRINUSE');
    expect(fake.active.size).toBe(0);
  });
});
