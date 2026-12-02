import { request } from 'node:http';
import { WebSocket, type ClientOptions } from 'ws';
import { RemoteBridge, type RemoteBridgeOptions, type RemoteDispatch } from '../../src/main/services/remote/RemoteBridge';
import type { RemoteCommandEnvelope, RemoteConnectionInfo } from '../../src/shared/types/remote';
import type { LiveSessionState } from '../../src/shared/types/live';

/** Shared harness of the RemoteBridge tests: a real bridge on loopback + test phones. */

export const QR =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
export const QR_B = 'data:image/png;base64,QkJCQkJC';

export function makeState(over: Partial<LiveSessionState> = {}): LiveSessionState {
  return {
    phase: 'idle',
    photoIndex: 0,
    photoCount: 3,
    countdown: null,
    poseText: '',
    autoMode: false,
    eventName: 'Test',
    qrDataUrl: null,
    folio: null,
    publishStatus: 'idle',
    qrInsteadOfPrint: false,
    printStatus: 'idle',
    cameraDeviceId: 'cam-secret-id',
    mirrored: false,
    rotation: 0,
    zoom: 1,
    ...over
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Msg = Record<string, any>;

export function within<T>(promise: Promise<T>, label: string, ms = 3000): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`timeout: ${label}`)), ms))
  ]);
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Test phone: queues every server message; `take` consumes the first match. */
export class Phone {
  readonly ws: WebSocket;
  private readonly inbox: Msg[] = [];
  private waiters: { match: (m: Msg) => boolean; resolve: (m: Msg) => void }[] = [];
  readonly closed: Promise<{ code: number; reason: string }>;
  readonly failed: Promise<string>;

  constructor(url: string, options?: ClientOptions) {
    this.ws = new WebSocket(url, options);
    this.ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw)) as Msg;
      const waiter = this.waiters.find((w) => w.match(msg));
      if (waiter) {
        this.waiters = this.waiters.filter((w) => w !== waiter);
        waiter.resolve(msg);
      } else {
        this.inbox.push(msg);
      }
    });
    this.closed = new Promise((resolve) => {
      this.ws.on('close', (code, reason) => resolve({ code, reason: String(reason) }));
    });
    this.failed = new Promise((resolve) => {
      this.ws.on('error', (err) => resolve(err.message));
    });
  }

  opened(): Promise<void> {
    return within(
      new Promise<void>((resolve, reject) => {
        this.ws.once('open', () => resolve());
        this.ws.once('error', reject);
      }),
      'open'
    );
  }

  take(match: (m: Msg) => boolean, label: string, ms = 3000): Promise<Msg> {
    const index = this.inbox.findIndex(match);
    if (index >= 0) return Promise.resolve(this.inbox.splice(index, 1)[0] as Msg);
    return within(new Promise<Msg>((resolve) => this.waiters.push({ match, resolve })), label, ms);
  }

  received(match: (m: Msg) => boolean): Msg[] {
    return this.inbox.filter(match);
  }

  send(msg: unknown): void {
    this.ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
  }
}

export interface Harness {
  bridge: RemoteBridge;
  info: RemoteConnectionInfo;
  commands: RemoteCommandEnvelope[];
  clock: { now: number };
  url: string;
  pin: string;
  dispatch: { result: RemoteDispatch };
  alerts: number[];
}

const bridges: RemoteBridge[] = [];
const phones: Phone[] = [];

/** Call from afterEach: terminates every test phone and stops every bridge. */
export async function cleanupRemote(): Promise<void> {
  for (const p of phones.splice(0)) p.ws.terminate();
  for (const b of bridges.splice(0)) await b.stop();
}

/** Registers a bridge built by the test itself so cleanupRemote() stops it. */
export function trackBridge(bridge: RemoteBridge): RemoteBridge {
  bridges.push(bridge);
  return bridge;
}

export async function startHarness(options: RemoteBridgeOptions = {}): Promise<Harness> {
  const commands: RemoteCommandEnvelope[] = [];
  const clock = { now: 1_000_000 };
  const dispatch: { result: RemoteDispatch } = { result: { delivered: true } };
  const alerts: number[] = [];
  const bridge = trackBridge(
    new RemoteBridge(
      {
        getVenueName: () => 'Jardines',
        onCommand: (c) => {
          commands.push(c);
          return dispatch.result;
        },
        onClientsChanged: () => undefined,
        onSecurityAlert: (a) => alerts.push(a.failedAttempts10min)
      },
      { bindHost: '127.0.0.1', now: () => clock.now, log: () => undefined, ...options }
    )
  );
  const info = await bridge.start(0);
  return {
    bridge,
    info,
    commands,
    clock,
    url: `ws://127.0.0.1:${info.port}/ws`,
    pin: info.pin ?? '',
    dispatch,
    alerts
  };
}

export function phone(url: string, options?: ClientOptions): Phone {
  const p = new Phone(url, options);
  phones.push(p);
  return p;
}

export async function pairedPhone(h: Harness): Promise<Phone> {
  const p = phone(h.url);
  await p.opened();
  p.send({ type: 'auth', pin: h.pin, protocol: 1 });
  await p.take((m) => m.type === 'hello', 'hello');
  return p;
}

export function wrongPin(pin: string): string {
  return pin === '000000' ? '111111' : '000000';
}

export interface HttpResult {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

export function http(port: number, path: string, method = 'GET', host = `127.0.0.1:${port}`): Promise<HttpResult> {
  return within(
    new Promise<HttpResult>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path, method, headers: { Host: host } }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => (body += chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      });
      req.on('error', reject);
      req.end();
    }),
    `http ${method} ${path}`
  );
}

/** Polls until `done()` is true (or fails after `ms`). */
export function until(done: () => boolean, label: string, ms = 3000): Promise<void> {
  return within(
    (async () => {
      while (!done()) await sleep(10);
    })(),
    label,
    ms
  );
}
