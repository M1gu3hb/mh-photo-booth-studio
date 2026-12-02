import { describe, it, expect } from 'vitest';
import { WebSocket } from 'ws';
import { RemoteBridge } from '../../src/main/services/remote/RemoteBridge';
import type { LiveSessionState } from '../../src/shared/types/live';

function makeState(over: Partial<LiveSessionState> = {}): LiveSessionState {
  return {
    phase: 'idle',
    photoIndex: 0,
    photoCount: 0,
    countdown: null,
    poseText: '',
    autoMode: false,
    eventName: 'Test',
    qrDataUrl: null,
    folio: null,
    publishStatus: 'idle',
    qrInsteadOfPrint: false,
    printStatus: 'idle',
    cameraDeviceId: null,
    mirrored: false,
    rotation: 0,
    zoom: 1,
    ...over
  };
}

interface Msg {
  type: string;
  state?: LiveSessionState;
  reason?: string;
  venue?: string;
}

function waitFor<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`timeout: ${label}`)), ms))
  ]);
}

describe('RemoteBridge (LAN phone remote)', () => {
  it('authenticates by PIN, replays state, pushes updates, and relays commands', async () => {
    const commands: unknown[] = [];
    let lastState: LiveSessionState | null = makeState();
    const bridge = new RemoteBridge({
      getVenueName: () => 'Jardines',
      getLastState: () => lastState,
      onCommand: (c) => commands.push(c),
      onClientsChanged: () => undefined
    });

    const info = await bridge.start(0);
    expect(info.running).toBe(true);
    expect(info.pin).toMatch(/^\d{6}$/);

    try {
      const client = new WebSocket(`ws://127.0.0.1:${info.port}?pin=${info.pin}`);
      const seen: Msg[] = [];
      await waitFor(
        new Promise<void>((resolve, reject) => {
          client.on('message', (raw) => {
            const m = JSON.parse(String(raw)) as Msg;
            seen.push(m);
            if (m.type === 'state') resolve();
          });
          client.on('error', reject);
        }),
        3000,
        'hello+state'
      );

      expect(seen.find((m) => m.type === 'hello')?.venue).toBe('Jardines');
      expect(seen.find((m) => m.type === 'state')?.state?.eventName).toBe('Test');

      // Command from phone → relayed to the app.
      client.send(JSON.stringify({ type: 'command', command: 'start' }));
      await waitFor(
        new Promise<void>((resolve) => {
          const t = setInterval(() => {
            if (commands.includes('start')) {
              clearInterval(t);
              resolve();
            }
          }, 20);
        }),
        2000,
        'command relay'
      );
      expect(commands).toContain('start');

      // A live pushState reaches the phone.
      const gotPush = new Promise<Msg>((resolve) => {
        client.on('message', (raw) => {
          const m = JSON.parse(String(raw)) as Msg;
          if (m.type === 'state' && m.state?.phase === 'countdown') resolve(m);
        });
      });
      lastState = makeState({ phase: 'countdown', countdown: 3 });
      bridge.pushState(lastState);
      const push = await waitFor(gotPush, 2000, 'pushState');
      expect(push.state?.countdown).toBe(3);

      client.close();
    } finally {
      bridge.stop();
      expect(bridge.isRunning()).toBe(false);
    }
  });

  it('rejects a wrong PIN and closes with code 4001', async () => {
    const bridge = new RemoteBridge({
      getVenueName: () => 'x',
      getLastState: () => null,
      onCommand: () => undefined,
      onClientsChanged: () => undefined
    });
    const info = await bridge.start(0);
    try {
      const client = new WebSocket(`ws://127.0.0.1:${info.port}?pin=000000wrong`);
      const closeCode = await waitFor(
        new Promise<number>((resolve, reject) => {
          client.on('open', () => client.send(JSON.stringify({ type: 'command', command: 'start' })));
          client.on('close', (code) => resolve(code));
          client.on('error', reject);
        }),
        3000,
        'reject close'
      );
      expect(closeCode).toBe(4001);
    } finally {
      bridge.stop();
    }
  });
});
