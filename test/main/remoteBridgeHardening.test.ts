import { connect, type Socket } from 'node:net';
import { afterEach, describe, it, expect } from 'vitest';
import { listenError } from '../../src/main/services/remote/RemoteBridge';
import type { RemoteVideoStateInput } from '../../src/shared/types/remote';
import {
  QR,
  QR_B,
  cleanupRemote,
  makeState,
  pairedPhone,
  phone,
  sleep,
  startHarness,
  until,
  within,
  wrongPin,
  type Harness,
  type Msg,
  type Phone
} from '../helpers/remoteHarness';

const rawSockets: Socket[] = [];

afterEach(async () => {
  for (const s of rawSockets.splice(0)) s.destroy();
  await cleanupRemote();
});

function video(over: Partial<RemoteVideoStateInput> = {}): RemoteVideoStateInput {
  return {
    available: true,
    streamReady: true,
    recording: false,
    elapsedSec: 0,
    saving: false,
    publishing: false,
    eventName: 'Test',
    folio: null,
    qrDataUrl: null,
    ...over
  };
}

const isGuest = (m: Msg): boolean => m.type === 'guest';

/** The guest a phone that pairs right now would be offered. */
async function guestForNewPhone(h: Harness): Promise<Msg> {
  const p = await pairedPhone(h);
  return (await p.take(isGuest, 'welcome guest')).guest as Msg;
}

/** A paired phone whose welcome guest (null) was already consumed. */
async function watcher(h: Harness): Promise<Phone> {
  const p = await pairedPhone(h);
  expect((await p.take(isGuest, 'welcome guest')).guest).toBeNull();
  return p;
}

/** Opens a raw WebSocket that completes the handshake and then never answers anything. */
function deafSocket(port: number): Promise<Socket> {
  return within(
    new Promise<Socket>((resolve, reject) => {
      const socket = connect(port, '127.0.0.1');
      rawSockets.push(socket);
      socket.once('error', reject);
      socket.once('data', (chunk: Buffer) => {
        if (chunk.toString('latin1').startsWith('HTTP/1.1 101')) resolve(socket);
        else reject(new Error(chunk.toString('latin1').split('\r\n')[0]));
      });
      socket.write(
        `GET /ws HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
          'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n'
      );
    }),
    'raw upgrade'
  );
}

describe('RemoteBridge guest QR never crosses guests', () => {
  it('drops the previous guest when the next session starts, also through a failed upload and a restart', async () => {
    const h = await startHarness();
    const p = await watcher(h);
    h.bridge.setScreens({ photo: true, video: false });

    h.bridge.updatePhoto(makeState({ phase: 'review', folio: 'A-001', qrDataUrl: QR, publishStatus: 'done' }));
    expect((await p.take(isGuest, 'guest A')).guest).toEqual({ kind: 'photo', folio: 'A-001', qrDataUrl: QR });
    h.bridge.updatePhoto(makeState({ phase: 'idle' })); // "Siguiente": A may still be shown

    h.bridge.updatePhoto(makeState({ phase: 'countdown', countdown: 3 }));
    expect((await p.take(isGuest, 'guest cleared')).guest).toBeNull();
    h.bridge.updatePhoto(makeState({ phase: 'review', folio: null, publishStatus: 'failed' }));
    expect(await guestForNewPhone(h)).toBeNull();
    expect(h.bridge.getSnapshot().photo?.folio).toBeNull();

    // Desactivar → Activar: the new run starts with no guest even if A was current.
    h.bridge.updatePhoto(makeState({ phase: 'review', folio: 'B-002', qrDataUrl: QR_B, publishStatus: 'done' }));
    await h.bridge.stop();
    const again = await h.bridge.start(0);
    const fresh = { ...h, url: `ws://127.0.0.1:${again.port}/ws`, pin: again.pin ?? '' };
    expect(await guestForNewPhone(fresh)).toBeNull();
  });

  it('ignores a late QR that arrives during the next guest countdown (R11)', async () => {
    const h = await startHarness();
    const p = await watcher(h);
    h.bridge.setScreens({ photo: true, video: false });
    h.bridge.updatePhoto(makeState({ phase: 'review', folio: 'A-001', qrDataUrl: QR }));
    await p.take(isGuest, 'guest A');
    h.bridge.updatePhoto(makeState({ phase: 'countdown', countdown: 3 }));
    await p.take(isGuest, 'guest cleared');
    h.bridge.updatePhoto(makeState({ phase: 'countdown', countdown: 2, folio: 'A-001', qrDataUrl: QR }));
    expect(await guestForNewPhone(h)).toBeNull();
  });

  it('empties the slot for a different folio without its QR yet, and when the event changes', async () => {
    const h = await startHarness();
    const p = await watcher(h);
    h.bridge.setScreens({ photo: true, video: false });
    h.bridge.updatePhoto(makeState({ phase: 'review', folio: 'A-001', qrDataUrl: QR }));
    await p.take(isGuest, 'guest A');
    h.bridge.updatePhoto(makeState({ phase: 'review', folio: 'B-002', qrDataUrl: null, publishStatus: 'uploading' }));
    expect((await p.take(isGuest, 'guest cleared')).guest).toBeNull();

    h.bridge.updatePhoto(makeState({ phase: 'review', folio: 'B-002', qrDataUrl: QR_B, publishStatus: 'done' }));
    expect((await p.take(isGuest, 'guest B')).guest.folio).toBe('B-002');
    h.bridge.updatePhoto(makeState({ phase: 'idle', eventName: 'Otro evento' }));
    expect((await p.take(isGuest, 'event changed')).guest).toBeNull();
  });

  it('takes a video guest only once recording stopped and drops it when the next recording starts', async () => {
    const h = await startHarness();
    const p = await watcher(h);
    h.bridge.setScreens({ photo: false, video: true });
    h.bridge.updateVideo(video({ recording: true, folio: 'V-1', qrDataUrl: QR }));
    h.bridge.updateVideo(video({ recording: false, folio: 'V-1', qrDataUrl: QR }));
    expect((await p.take(isGuest, 'video guest')).guest).toEqual({ kind: 'video', folio: 'V-1', qrDataUrl: QR });
    expect(p.received(isGuest)).toHaveLength(0); // nothing was offered while recording
    h.bridge.updateVideo(video({ recording: true, folio: 'V-1', qrDataUrl: QR }));
    expect((await p.take(isGuest, 'video guest cleared')).guest).toBeNull();
  });

  it('dual mode: the stations keep re-sending their last guest, yet the phone only shows the newest', async () => {
    const h = await startHarness();
    const p = await watcher(h);
    h.bridge.setScreens({ photo: true, video: true });
    h.bridge.updateVideo(video({ folio: 'V-A', qrDataUrl: QR }));
    expect((await p.take(isGuest, 'video guest A')).guest.folio).toBe('V-A');

    h.bridge.updatePhoto(makeState({ phase: 'countdown', countdown: 3 })); // photo guest B starts
    expect((await p.take(isGuest, 'guest cleared')).guest).toBeNull();
    h.bridge.updateVideo(video({ streamReady: false, folio: 'V-A', qrDataUrl: QR })); // camera flicker
    h.bridge.updateVideo(video({ publishing: true, folio: 'V-A', qrDataUrl: QR })); // «Ver QR» on the list
    await sleep(50);
    expect(p.received(isGuest)).toHaveLength(0); // A never came back during B's countdown

    h.bridge.updatePhoto(makeState({ phase: 'review', folio: 'F-B', qrDataUrl: QR_B, publishStatus: 'done' }));
    expect((await p.take(isGuest, 'photo guest B')).guest.folio).toBe('F-B');
    h.bridge.updateVideo(video({ folio: 'V-A', qrDataUrl: QR }));
    await sleep(50);
    expect(p.received(isGuest)).toHaveLength(0); // nor did it replace B

    h.bridge.updateVideo(video({ recording: true })); // video guest C records, B still in review
    expect((await p.take(isGuest, 'guest cleared for C')).guest).toBeNull();
    h.bridge.updateVideo(video({ folio: 'V-C', qrDataUrl: QR }));
    expect((await p.take(isGuest, 'video guest C')).guest.folio).toBe('V-C');
    h.bridge.updatePhoto(
      makeState({ phase: 'review', folio: 'F-B', qrDataUrl: QR_B, publishStatus: 'done', printStatus: 'saved' })
    );
    expect((await guestForNewPhone(h)).folio).toBe('V-C'); // B's Imprimir did not take the slot back
  });
});

describe('RemoteBridge screen state', () => {
  it('forgets a closed screen state so a reopened Sesión never shows the previous review', async () => {
    const h = await startHarness();
    h.bridge.setScreens({ photo: true, video: true });
    h.bridge.updatePhoto(makeState({ phase: 'review', printStatus: 'idle' }));
    h.bridge.updateVideo(video());
    h.bridge.setScreens({ photo: false, video: true });
    h.bridge.setScreens({ photo: true, video: true });
    const snapshot = h.bridge.getSnapshot();
    expect(snapshot.photo).toBeNull(); // "Esperando a la PC" until Sesión publishes again
    expect(snapshot.video?.available).toBe(true); // the open screen keeps its state
  });
});

describe('RemoteBridge commands', () => {
  it('never reuses an operator ack id across runs, so a late ack answers nothing', async () => {
    const h = await startHarness();
    const first = await pairedPhone(h);
    first.send({ type: 'command', id: 'old', command: 'photo.start' });
    await until(() => h.commands.length === 1, 'first dispatch');
    const oldId = h.commands[0]?.id ?? '';

    await h.bridge.stop();
    const again = await h.bridge.start(0);
    const second = await pairedPhone({ ...h, url: `ws://127.0.0.1:${again.port}/ws`, pin: again.pin ?? '' });
    second.send({ type: 'command', id: 'new', command: 'photo.start' });
    await until(() => h.commands.length === 2, 'second dispatch');
    const newId = h.commands[1]?.id ?? '';

    expect(newId).not.toBe(oldId);
    expect(newId).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(h.bridge.ack(oldId, false, 'decisión vieja')).toBe(false);
    expect(h.bridge.ack(newId, true)).toBe(true);
    expect(await second.take((m) => m.type === 'ack', 'ack')).toEqual({ type: 'ack', id: 'new', ok: true });
  });

  it('keeps commands outside the whitelist under the rate limit', async () => {
    const h = await startHarness();
    const p = await pairedPhone(h);
    for (let i = 0; i < 6; i += 1) p.send({ type: 'command', id: `bad-${i}`, command: 'photo.delete' });
    const acks: Msg[] = [];
    for (let i = 0; i < 6; i += 1) acks.push(await p.take((m) => m.type === 'ack' && m.id === `bad-${i}`, `ack ${i}`));
    expect(acks.map((a) => a.reason)).toEqual([
      'Comando no válido',
      'Comando no válido',
      'Comando no válido',
      'Comando no válido',
      'Demasiado rápido. Espera un momento.',
      'Demasiado rápido. Espera un momento.'
    ]);
    expect(h.commands).toEqual([]);
  });

  it('never authenticates nor relays from a socket it already closed (PINs pipelined in one burst)', async () => {
    const h = await startHarness();
    const p = phone(h.url);
    await p.opened();
    p.send({ type: 'auth', pin: wrongPin(h.pin), protocol: 1 });
    p.send({ type: 'auth', pin: h.pin, protocol: 1 });
    p.send({ type: 'command', id: 'sneak', command: 'photo.start' });
    expect((await within(p.closed, 'bad pin close')).code).toBe(4001);
    await sleep(50);
    expect(h.commands).toEqual([]);
    expect(p.received((m) => m.type === 'hello')).toHaveLength(0);
    expect((await h.bridge.getInfo()).clients).toBe(0);
  });

  it('relays nothing once Desactivar was pressed', async () => {
    const h = await startHarness();
    const p = await pairedPhone(h);
    const stopping = h.bridge.stop();
    p.send({ type: 'command', id: 'late', command: 'photo.start' });
    await stopping;
    expect((await within(p.closed, 'stop close')).code).toBe(4010);
    expect(h.commands).toEqual([]);
  });
});

describe('RemoteBridge socket budget', () => {
  it('frees the slot of a peer that never answers the close frame', async () => {
    const h = await startHarness({ limits: { maxSockets: 1, authTimeoutMs: 100, closeTimeoutMs: 200 } });
    await deafSocket(h.info.port);
    expect(await phone(h.url).failed).toMatch(/503/);
    await sleep(600); // PIN timeout (100 ms) + close timeout (200 ms), with margin
    await pairedPhone(h);
  });

  it('caps the sockets one host may keep waiting for a PIN (429)', async () => {
    const h = await startHarness();
    const a = phone(h.url);
    await a.opened();
    const b = phone(h.url);
    await b.opened();
    expect(await phone(h.url).failed).toMatch(/429/);
    a.send({ type: 'auth', pin: h.pin, protocol: 1 });
    await a.take((m) => m.type === 'hello', 'hello');
    await phone(h.url).opened(); // a paired phone no longer counts as waiting
  });

  it('frees a locked address slot quickly even if the peer ignores the 4003', async () => {
    const h = await startHarness({ limits: { maxSockets: 1, lockoutFailures: 1, closeTimeoutMs: 200 } });
    const p = phone(h.url);
    await p.opened();
    p.send({ type: 'auth', pin: wrongPin(h.pin) });
    expect((await within(p.closed, 'lock')).code).toBe(4003);
    await deafSocket(h.info.port); // locked: told to wait, then closed
    await sleep(500);
    expect(h.bridge.isRunning()).toBe(true);
    await deafSocket(h.info.port); // the slot was freed: the handshake succeeds again
  });
});

describe('RemoteBridge pings before pairing (S1)', () => {
  it('an unpaired socket that sends {type:ping} is dropped without a pong', async () => {
    const h = await startHarness();
    const p = phone(h.url);
    await p.opened();
    p.send({ type: 'ping' });
    await within(p.closed, 'closed', 1500);
    expect(p.received((m) => m.type === 'pong')).toHaveLength(0);
  });

  it('an unpaired socket that sends a protocol ping is dropped without a pong', async () => {
    const h = await startHarness();
    const p = phone(h.url);
    await p.opened();
    let pongs = 0;
    p.ws.on('pong', () => (pongs += 1));
    p.ws.ping();
    await within(p.closed, 'closed', 1500);
    expect(pongs).toBe(0);
  });

  it('a paired phone stays connected after a protocol ping', async () => {
    const p = await pairedPhone(await startHarness());
    p.ws.ping();
    p.send({ type: 'ping' });
    await p.take((m) => m.type === 'pong', 'pong');
    expect(p.ws.readyState).toBe(p.ws.OPEN);
  });
});

describe('listenError', () => {
  it('explains a busy port, a port Windows reserved and any other failure in Spanish', () => {
    const busy = listenError(Object.assign(new Error('listen EADDRINUSE'), { code: 'EADDRINUSE' }), 41890);
    expect(busy.code).toBe('REMOTE_PORT_BUSY');
    expect(busy.userMessage).toBe('El puerto 41890 está ocupado');

    const denied = listenError(Object.assign(new Error('listen EACCES'), { code: 'EACCES' }), 41890);
    expect(denied.code).toBe('REMOTE_PORT_DENIED');
    expect(denied.userMessage).toBe('Windows no permite usar el puerto 41890');
    expect(denied.action).toMatch(/Reinicia la PC/);
    expect(denied.module).toBe('remote');

    const other = listenError(new Error('boom'), 41890);
    expect(other.code).toBe('REMOTE_START_FAILED');
    expect(other.action).toMatch(/Vuelve a intentarlo/);
  });
});
