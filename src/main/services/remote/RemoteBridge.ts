import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';
import { randomInt } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import QRCode from 'qrcode';
import type { LiveSessionState, LiveCommand } from '@shared/types/live';
import type {
  RemoteConnectionInfo,
  RemoteClientMessage,
  RemoteServerMessage
} from '@shared/types/remote';
import { logInfo } from '../logging/logger';

export const REMOTE_DEFAULT_PORT = 41890;

/** LAN IPv4 addresses, private ranges (192.168/10/172.16-31) first. */
function lanAddresses(): string[] {
  const nets = networkInterfaces();
  const found: string[] = [];
  for (const list of Object.values(nets)) {
    for (const ni of list ?? []) {
      if (ni.family === 'IPv4' && !ni.internal) found.push(ni.address);
    }
  }
  const isPrivate = (ip: string): boolean =>
    ip.startsWith('192.168.') || ip.startsWith('10.') || /^172\.(1[6-9]|2\d|3[01])\./.test(ip);
  return found.sort((a, b) => Number(isPrivate(b)) - Number(isPrivate(a)));
}

interface RemoteBridgeDeps {
  /** Venue/brand name shown on the phone after pairing. */
  getVenueName: () => string;
  /** The most recent live state, replayed to a phone that connects mid-session. */
  getLastState: () => LiveSessionState | null;
  /** A command from a phone → fed back into the app (same path as the public view). */
  onCommand: (command: LiveCommand) => void;
  /** Connection count changed (so the desktop can refresh its Config screen). */
  onClientsChanged: () => void;
}

/**
 * Tiny LAN control server: an HTTP server (health/pairing probe) that also hosts
 * a WebSocket endpoint. Phones authenticate with the PIN (query string or first
 * message), then receive live-state pushes and send commands back. Bound to all
 * interfaces so LAN devices reach it; PIN-gated; never exposed to the internet.
 */
export class RemoteBridge {
  private http: Server | null = null;
  private wss: WebSocketServer | null = null;
  private port = REMOTE_DEFAULT_PORT;
  private pin: string | null = null;
  private readonly authed = new Set<WebSocket>();
  private readonly deps: RemoteBridgeDeps;

  constructor(deps: RemoteBridgeDeps) {
    this.deps = deps;
  }

  isRunning(): boolean {
    return this.wss !== null;
  }

  async start(port = REMOTE_DEFAULT_PORT): Promise<RemoteConnectionInfo> {
    if (this.isRunning()) return this.getInfo();
    this.port = port;
    this.pin = String(randomInt(0, 1_000_000)).padStart(6, '0');

    const http = createServer((_req: IncomingMessage, res: ServerResponse) => {
      // Health/pairing probe: the phone can confirm reachability before upgrading.
      res.writeHead(200, {
        'content-type': 'application/json',
        'access-control-allow-origin': '*'
      });
      res.end(JSON.stringify({ app: 'MH Photo Booth Studio', role: 'remote', ok: true }));
    });

    const wss = new WebSocketServer({ server: http });
    wss.on('connection', (socket, req) => this.handleConnection(socket, req.url ?? ''));

    await new Promise<void>((resolve, reject) => {
      const onError = (err: unknown): void => reject(err);
      http.once('error', onError);
      http.listen(port, '0.0.0.0', () => {
        // Capture the actual bound port (lets callers pass 0 for an ephemeral port).
        const addr = http.address();
        if (addr && typeof addr === 'object') this.port = (addr as AddressInfo).port;
        http.off('error', onError);
        resolve();
      });
    });

    this.http = http;
    this.wss = wss;
    logInfo('remote', `Remote LAN server listening on 0.0.0.0:${port}`);
    return this.getInfo();
  }

  stop(): void {
    for (const socket of this.authed) {
      try {
        socket.close();
      } catch {
        /* socket already closing */
      }
    }
    this.authed.clear();
    this.wss?.close();
    this.wss = null;
    this.http?.close();
    this.http = null;
    this.pin = null;
    logInfo('remote', 'Remote LAN server stopped');
    this.deps.onClientsChanged();
  }

  /** Push the latest live state to every authenticated phone. */
  pushState(state: LiveSessionState): void {
    if (this.authed.size === 0) return;
    const msg: RemoteServerMessage = { type: 'state', state };
    for (const socket of this.authed) this.send(socket, msg);
  }

  async getInfo(): Promise<RemoteConnectionInfo> {
    const addresses = lanAddresses();
    const primary = addresses[0] ?? null;
    const primaryUrl = primary && this.pin ? `ws://${primary}:${this.port}?pin=${this.pin}` : null;
    let qrDataUrl: string | null = null;
    if (primaryUrl) {
      try {
        qrDataUrl = await QRCode.toDataURL(primaryUrl, { width: 420, margin: 1 });
      } catch {
        qrDataUrl = null;
      }
    }
    return {
      running: this.isRunning(),
      port: this.port,
      pin: this.pin,
      addresses,
      primaryUrl,
      qrDataUrl,
      clients: this.authed.size
    };
  }

  private handleConnection(socket: WebSocket, url: string): void {
    const authorize = (pin: string | null): boolean => {
      if (!this.pin || pin !== this.pin) return false;
      this.authed.add(socket);
      this.send(socket, { type: 'hello', ok: true, venue: this.deps.getVenueName() });
      const last = this.deps.getLastState();
      if (last) this.send(socket, { type: 'state', state: last });
      this.deps.onClientsChanged();
      return true;
    };

    // Fast path: PIN provided in the query string (?pin=…).
    const queryPin = new URLSearchParams(url.split('?')[1] ?? '').get('pin');
    if (queryPin) authorize(queryPin);

    socket.on('message', (raw: unknown) => {
      let msg: RemoteClientMessage | null = null;
      try {
        msg = JSON.parse(String(raw)) as RemoteClientMessage;
      } catch {
        return;
      }
      if (!msg) return;

      if (!this.authed.has(socket)) {
        if (msg.type === 'auth' && authorize(msg.pin)) return;
        this.send(socket, { type: 'error', reason: 'PIN incorrecto' });
        socket.close(4001, 'auth');
        return;
      }

      if (msg.type === 'command') this.deps.onCommand(msg.command);
    });

    socket.on('close', () => {
      if (this.authed.delete(socket)) this.deps.onClientsChanged();
    });
    socket.on('error', () => {
      this.authed.delete(socket);
    });
  }

  private send(socket: WebSocket, msg: RemoteServerMessage): void {
    if (socket.readyState !== WebSocket.OPEN) return;
    try {
      socket.send(JSON.stringify(msg));
    } catch {
      /* client vanished mid-send */
    }
  }
}
