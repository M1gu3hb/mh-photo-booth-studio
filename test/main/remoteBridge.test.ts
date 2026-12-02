import { createHash } from 'node:crypto';
import type { NetworkInterfaceInfo } from 'node:os';
import { afterEach, describe, it, expect } from 'vitest';
import { RemoteBridge } from '../../src/main/services/remote/RemoteBridge';
import { AppError } from '../../src/shared/errors/appError';
import {
  QR,
  cleanupRemote,
  http,
  makeState,
  pairedPhone,
  phone,
  sleep,
  startHarness,
  trackBridge,
  within,
  wrongPin
} from '../helpers/remoteHarness';

afterEach(cleanupRemote);

describe('RemoteBridge HTTP side', () => {
  it('serves the phone page with a strict CSP and security headers', async () => {
    const h = await startHarness();
    const res = await http(h.info.port, '/');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    const csp = String(res.headers['content-security-policy']);
    const script = /<script>([\s\S]*?)<\/script>/.exec(res.body)?.[1] ?? '';
    const hash = createHash('sha256').update(script, 'utf8').digest('base64');
    expect(csp).toContain(`script-src 'sha256-${hash}'`);
    expect(csp).toContain(`connect-src ws://127.0.0.1:${h.info.port}`);
    expect(res.body).toContain('Tomar foto');
  });

  it('answers health, 404, 405, HEAD and refuses foreign Host headers', async () => {
    const h = await startHarness();
    const health = await http(h.info.port, '/health');
    expect(health.status).toBe(200);
    expect(JSON.parse(health.body)).toEqual({ ok: true, app: 'MH Photo Booth Studio', protocol: 1 });
    expect((await http(h.info.port, '/nope')).status).toBe(404);
    expect((await http(h.info.port, '/favicon.ico')).status).toBe(204);
    expect((await http(h.info.port, '/', 'POST')).status).toBe(405);
    const head = await http(h.info.port, '/', 'HEAD');
    expect(head.status).toBe(200);
    expect(head.body).toBe('');
    expect((await http(h.info.port, '/', 'GET', `evil.example:${h.info.port}`)).status).toBe(400);
  });

  it('pairs through an http URL with the PIN in the fragment, Wi-Fi before virtual adapters', async () => {
    const nic = (address: string): NetworkInterfaceInfo => ({
      address,
      netmask: '255.255.255.0',
      family: 'IPv4',
      mac: '00:00:00:00:00:00',
      internal: false,
      cidr: null
    });
    const h = await startHarness({
      interfaces: () => ({ 'vEthernet (Default Switch)': [nic('172.25.160.1')], 'Wi-Fi': [nic('192.168.1.34')] })
    });
    const info = await h.bridge.getInfo();
    expect(info.primaryUrl).toMatch(/^http:\/\/[\d.]+:\d+\/#pin=\d{6}$/);
    expect(info.primaryUrl).toBe(`http://192.168.1.34:${info.port}/#pin=${info.pin}`);
    expect(info.addresses).toEqual(['192.168.1.34']);
    expect(info.endpoints[0]?.pageUrl).toBe(`http://192.168.1.34:${info.port}/`);
    expect(info.qrDataUrl?.startsWith('data:image/png;base64,')).toBe(true);
  });
});

describe('RemoteBridge WebSocket handshake', () => {
  it('refuses upgrades off /ws and from a foreign Origin, accepts its own Origin', async () => {
    const h = await startHarness();
    const offPath = phone(`ws://127.0.0.1:${h.info.port}/`);
    expect(await offPath.failed).toMatch(/400/);
    const foreign = phone(h.url, { origin: 'http://evil.example' });
    expect(await foreign.failed).toMatch(/403/);
    const own = phone(h.url, { origin: `http://127.0.0.1:${h.info.port}` });
    await own.opened();
  });

  it('authenticates by PIN and sends hello, the state and the last guest', async () => {
    const h = await startHarness();
    const p = phone(h.url);
    await p.opened();
    p.send({ type: 'auth', pin: h.pin, protocol: 1 });
    const hello = await p.take((m) => m.type === 'hello', 'hello');
    expect(hello).toEqual({ type: 'hello', ok: true, protocol: 1, venue: 'Jardines' });
    const state = await p.take((m) => m.type === 'state', 'state');
    expect(state.snapshot).toEqual({ photo: null, video: null, screens: { photo: false, video: false } });
    expect(await p.take((m) => m.type === 'guest', 'guest')).toEqual({ type: 'guest', guest: null });
    expect((await h.bridge.getInfo()).clients).toBe(1);
  });

  it('closes an idle unauthenticated socket after the auth timeout (4008), PIN in the URL no longer works', async () => {
    const h = await startHarness({ limits: { authTimeoutMs: 150 } });
    const p = phone(`${h.url}?pin=${h.pin}`);
    await p.opened();
    const closed = await within(p.closed, 'auth timeout close');
    expect(closed.code).toBe(4008);
    expect(p.received((m) => m.type === 'error')[0]?.code).toBe('auth_timeout');
  });

  it('closes a wrong-PIN socket with 4001 and locks the address after 5 failures', async () => {
    const h = await startHarness();
    for (let i = 1; i <= 5; i += 1) {
      const p = phone(h.url);
      await p.opened();
      p.send({ type: 'auth', pin: wrongPin(h.pin) });
      const closed = await within(p.closed, `wrong pin ${i}`);
      expect(closed.code).toBe(i < 5 ? 4001 : 4003);
      expect(p.received((m) => m.type === 'error')[0]?.code).toBe('bad_pin');
    }
    // Locked: even the right PIN is refused until the lock expires.
    const locked = phone(h.url);
    await locked.opened();
    const lockedClose = await within(locked.closed, 'locked close');
    expect(lockedClose.code).toBe(4003);
    const err = locked.received((m) => m.type === 'error')[0];
    expect(err?.code).toBe('locked');
    expect(err?.retryAfterSec).toBe(60);
    const info = await h.bridge.getInfo();
    expect(info.failedAttempts10min).toBe(5);
    expect(info.lockedAddresses).toBe(1);

    h.clock.now += 60_000;
    await pairedPhone(h);
  });

  it('warns the operator after 20 failed PINs in 10 minutes', async () => {
    const h = await startHarness({ limits: { lockoutFailures: 100, alertFailures: 3 } });
    for (let i = 0; i < 4; i += 1) {
      const p = phone(h.url);
      await p.opened();
      p.send({ type: 'auth', pin: wrongPin(h.pin) });
      await within(p.closed, 'wrong pin');
    }
    expect(h.alerts).toEqual([3]); // once per window
  });

  it('admits at most 3 phones (the 4th gets 4009) and caps raw sockets', async () => {
    const h = await startHarness({ limits: { maxSockets: 4 } });
    await pairedPhone(h);
    await pairedPhone(h);
    await pairedPhone(h);
    const fourth = phone(h.url);
    await fourth.opened();
    fourth.send({ type: 'auth', pin: h.pin });
    expect((await within(fourth.closed, '4th phone')).code).toBe(4009);
    await sleep(50);
    const a = phone(h.url);
    await a.opened();
    const b = phone(h.url);
    expect(await b.failed).toMatch(/503/);
  });
});

describe('RemoteBridge messages and commands', () => {
  it('closes with 1009 on an oversized message and never relays it', async () => {
    const h = await startHarness();
    const p = await pairedPhone(h);
    p.send(JSON.stringify({ type: 'command', id: 'big', command: 'photo.start', pad: 'x'.repeat(5000) }));
    expect((await within(p.closed, 'payload close')).code).toBe(1009);
    expect(h.commands).toEqual([]);
  });

  it('answers binary/invalid messages with bad_message and closes after 3 in a row (4002)', async () => {
    const h = await startHarness();
    const p = await pairedPhone(h);
    p.ws.send(Buffer.from([1, 2, 3]), { binary: true });
    p.send('{oops');
    p.send({ type: 'launch-missiles' });
    expect((await within(p.closed, 'invalid close')).code).toBe(4002);
    expect(p.received((m) => m.type === 'error' && m.code === 'bad_message')).toHaveLength(3);
    expect(h.commands).toEqual([]);
  });

  it('requires authentication before any command (4001)', async () => {
    const h = await startHarness();
    const p = phone(h.url);
    await p.opened();
    p.send({ type: 'command', id: 'c1', command: 'photo.start' });
    expect((await within(p.closed, 'unauth command')).code).toBe(4001);
    expect(h.commands).toEqual([]);
  });

  it('relays a whitelisted command with an internal id and returns the operator ack', async () => {
    const h = await startHarness();
    const p = await pairedPhone(h);
    p.send({ type: 'command', id: 'phone-1', command: 'photo.start' });
    await within(
      (async () => {
        while (h.commands.length === 0) await sleep(10);
      })(),
      'dispatch'
    );
    const envelope = h.commands[0];
    expect(envelope?.command).toBe('photo.start');
    expect(envelope?.id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(h.bridge.ack(envelope?.id ?? '', true)).toBe(true);
    expect(await p.take((m) => m.type === 'ack', 'ack')).toEqual({ type: 'ack', id: 'phone-1', ok: true });
    // Unknown / repeated acks are ignored.
    expect(h.bridge.ack(envelope?.id ?? '', true)).toBe(false);
  });

  it('rejects commands outside the whitelist without relaying them', async () => {
    const h = await startHarness();
    const p = await pairedPhone(h);
    for (const command of ['retake', 'photo.retake', 'settings.update', 'photo.delete']) {
      p.send({ type: 'command', id: `x-${command.replace('.', '_')}`, command });
      const ack = await p.take((m) => m.type === 'ack', `ack ${command}`);
      expect(ack.ok).toBe(false);
      expect(ack.reason).toBe('Comando no válido');
    }
    expect(h.commands).toEqual([]);
  });

  it('times out an unanswered command with "La PC no respondió" and reports undelivered ones', async () => {
    const h = await startHarness({ limits: { ackTimeoutMs: 120 } });
    const p = await pairedPhone(h);
    p.send({ type: 'command', id: 'slow', command: 'photo.print' });
    expect(await p.take((m) => m.type === 'ack', 'timeout ack')).toEqual({
      type: 'ack',
      id: 'slow',
      ok: false,
      reason: 'La PC no respondió'
    });
    h.dispatch.result = { delivered: false, reason: 'Abre Sesión de fotos en la PC' };
    p.send({ type: 'command', id: 'nobody', command: 'photo.next' });
    expect(await p.take((m) => m.type === 'ack', 'undelivered ack')).toEqual({
      type: 'ack',
      id: 'nobody',
      ok: false,
      reason: 'Abre Sesión de fotos en la PC'
    });
  });

  it('ignores a repeated id and limits each phone to 4 commands per second', async () => {
    const h = await startHarness();
    const p = await pairedPhone(h);
    p.send({ type: 'command', id: 'same', command: 'photo.start' });
    p.send({ type: 'command', id: 'same', command: 'photo.start' });
    for (const id of ['b', 'c', 'd', 'e']) p.send({ type: 'command', id, command: 'photo.next' });
    const ack = await p.take((m) => m.type === 'ack' && m.id === 'e', 'rate ack');
    expect(ack.ok).toBe(false);
    expect(ack.reason).toMatch(/rápido/);
    expect(h.commands.map((c) => c.command)).toEqual(['photo.start', 'photo.next', 'photo.next', 'photo.next']);
    // The clock moves on: the bucket refills.
    h.clock.now += 1000;
    p.send({ type: 'command', id: 'f', command: 'photo.print' });
    await within(
      (async () => {
        while (h.commands.length < 5) await sleep(10);
      })(),
      'refilled'
    );
  });

  it('pushes the projected state once per change, the guest QR and notices', async () => {
    const h = await startHarness();
    const p = await pairedPhone(h);
    await p.take((m) => m.type === 'state', 'initial state');
    h.bridge.setScreens({ photo: true, video: false });
    h.bridge.updatePhoto(makeState({ phase: 'countdown', countdown: 3 }));
    h.bridge.updatePhoto(makeState({ phase: 'countdown', countdown: 3 })); // duplicate: not resent
    const countdown = await p.take((m) => m.type === 'state' && m.snapshot.photo?.countdown === 3, 'countdown');
    expect(countdown.snapshot.screens).toEqual({ photo: true, video: false });
    expect(JSON.stringify(countdown)).not.toContain('cam-secret-id');
    expect(JSON.stringify(countdown)).not.toContain('rotation');

    h.bridge.updatePhoto(makeState({ phase: 'review', folio: 'JCH-7', qrDataUrl: QR, publishStatus: 'done' }));
    const guest = await p.take((m) => m.type === 'guest' && m.guest !== null, 'guest');
    expect(guest.guest).toEqual({ kind: 'photo', folio: 'JCH-7', qrDataUrl: QR });
    const review = await p.take((m) => m.type === 'state' && m.snapshot.photo?.phase === 'review', 'review');
    expect(review.snapshot.photo.folio).toBe('JCH-7');
    expect(JSON.stringify(review.snapshot)).not.toContain('base64');

    expect(h.bridge.notice('success', 'Foto enviada a la impresora')).toBe(true);
    expect(await p.take((m) => m.type === 'notice', 'notice')).toEqual({
      type: 'notice',
      tone: 'success',
      text: 'Foto enviada a la impresora'
    });

    p.send({ type: 'ping' });
    await p.take((m) => m.type === 'pong', 'pong');
    await sleep(50);
    expect(p.received((m) => m.type === 'state' && m.snapshot.photo?.countdown === 3)).toHaveLength(0);

    // Photo screen closed: the phone stops seeing the photo state.
    h.bridge.setScreens({ photo: false, video: false });
    const gone = await p.take((m) => m.type === 'state' && m.snapshot.screens.photo === false, 'screen gone');
    expect(gone.snapshot.photo).toBeNull();
  });
});

describe('RemoteBridge lifecycle', () => {
  it('terminates a phone that stops answering pings (heartbeat)', async () => {
    const h = await startHarness({ limits: { heartbeatMs: 80 } });
    const silent = phone(h.url, { autoPong: false });
    await silent.opened();
    silent.send({ type: 'auth', pin: h.pin });
    await silent.take((m) => m.type === 'hello', 'hello');
    const closed = await within(silent.closed, 'heartbeat terminate');
    expect(closed.code).toBe(1006);
  });

  it('stop() closes authenticated and unauthenticated sockets with 4010 and frees the port', async () => {
    const h = await startHarness();
    const authed = await pairedPhone(h);
    const pending = phone(h.url);
    await pending.opened();
    await h.bridge.stop();
    expect(h.bridge.isRunning()).toBe(false);
    expect((await within(authed.closed, 'authed close')).code).toBe(4010);
    expect((await within(pending.closed, 'pending close')).code).toBe(4010);

    const again = await h.bridge.start(h.info.port);
    expect(again.port).toBe(h.info.port);
    expect(again.pin).toMatch(/^\d{6}$/);
    const res = await http(again.port, '/health');
    expect(res.status).toBe(200);
  });

  it('reports a busy port with a friendly error instead of crashing', async () => {
    const h = await startHarness();
    const second = new RemoteBridge(
      { getVenueName: () => 'x', onCommand: () => ({ delivered: true }), onClientsChanged: () => undefined },
      { bindHost: '127.0.0.1', log: () => undefined }
    );
    trackBridge(second);
    const err = await second.start(h.info.port).then(
      () => null,
      (e: unknown) => e
    );
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).userMessage).toBe(`El puerto ${h.info.port} está ocupado`);
    expect((err as AppError).module).toBe('remote');
    expect(second.isRunning()).toBe(false);
  });

  it('survives a failing branding, network or operator lookup inside socket handlers', async () => {
    const bridge = new RemoteBridge(
      {
        getVenueName: () => {
          throw new Error('database is locked');
        },
        onCommand: () => {
          throw new Error('operator window gone');
        },
        onClientsChanged: () => undefined
      },
      {
        bindHost: '127.0.0.1',
        log: () => undefined,
        interfaces: () => {
          throw new Error('uv_interface_addresses failed');
        }
      }
    );
    trackBridge(bridge);
    const info = await bridge.start(0);
    expect(info.running).toBe(true);
    expect(info.addresses).toEqual([]);
    expect(info.primaryUrl).toBeNull();
    const p = phone(`ws://127.0.0.1:${info.port}/ws`);
    await p.opened();
    p.send({ type: 'auth', pin: info.pin });
    expect((await p.take((m) => m.type === 'hello', 'hello')).venue).toBe('MH Photo Booth');
    p.send({ type: 'command', id: 'k1', command: 'photo.start' });
    expect(await p.take((m) => m.type === 'ack', 'ack')).toEqual({
      type: 'ack',
      id: 'k1',
      ok: false,
      reason: 'La PC no respondió'
    });
  });

  it('shares one start between concurrent calls', async () => {
    const bridge = new RemoteBridge(
      { getVenueName: () => 'x', onCommand: () => ({ delivered: true }), onClientsChanged: () => undefined },
      { bindHost: '127.0.0.1', log: () => undefined }
    );
    trackBridge(bridge);
    const [a, b] = await Promise.all([bridge.start(0), bridge.start(0)]);
    expect(a.port).toBe(b.port);
    expect(a.pin).toBe(b.pin);
  });
});
