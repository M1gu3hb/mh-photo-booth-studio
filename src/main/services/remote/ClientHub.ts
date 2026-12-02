import { timingSafeEqual } from 'node:crypto';
import { WebSocket, type RawData } from 'ws';
import { REMOTE_CLOSE, REMOTE_REASONS, type RemoteLimits } from '@shared/constants/remote';
import type {
  RemoteCommandEnvelope,
  RemoteCommandName,
  RemoteErrorCode,
  RemoteServerMessage
} from '@shared/types/remote';
import type { AuthLimiter, FailureOutcome } from './AuthLimiter';
import { CommandRateLimiter, isSupportedProtocol, parseClientMessage } from './protocol';

/** Result of handing a phone command to the operator renderer. */
export type RemoteDispatch = { delivered: true } | { delivered: false; reason: string };

export interface ClientHubDeps {
  limits: RemoteLimits;
  now: () => number;
  limiter: AuthLimiter;
  /** hello + current state + last guest, sent right after a correct PIN. */
  welcome: () => RemoteServerMessage[];
  /** Forwards an accepted command to the operator (main checks presence). */
  dispatch: (command: RemoteCommandEnvelope) => RemoteDispatch;
  /**
   * Internal id for the operator ack. Unique for the whole bridge, not per run,
   * so a late ack of a previous run can never answer a command of this one.
   */
  nextAckId: () => string;
  onAuthedChanged: () => void;
  onAuthFailure: (address: string, outcome: FailureOutcome) => void;
  log: (message: string) => void;
}

interface RemoteClient {
  ws: WebSocket;
  address: string;
  authed: boolean;
  /** The PC already closed this socket: nothing it sends is processed any more. */
  closing: boolean;
  alive: boolean;
  invalid: number;
  rate: CommandRateLimiter;
  recentIds: string[];
  authTimer: NodeJS.Timeout | null;
  /** Destroys the socket if the peer never answers our close frame. */
  killTimer: NodeJS.Timeout | null;
}

interface PendingAck {
  client: RemoteClient;
  clientId: string;
  timer: NodeJS.Timeout;
}

/** Time a closing socket gets to finish the close handshake before terminate(). */
const CLOSE_GRACE_MS = 300;

function pinMatches(candidate: string, pin: string): boolean {
  const a = Buffer.from(candidate, 'utf8');
  const b = Buffer.from(pin, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Every WebSocket of ONE server run (a new hub — and a new PIN — per start, so
 * no socket of a previous run can ever authenticate: REM-14·v). Handles the
 * PIN handshake with lockout, the auth timeout, the authed-phone cap, the
 * command whitelist/rate limit/idempotency, the 3 s operator ack and the
 * heartbeat. Never logs the PIN.
 */
export class ClientHub {
  private readonly clients = new Map<WebSocket, RemoteClient>();
  private readonly acks = new Map<string, PendingAck>();

  constructor(
    private readonly pin: string,
    private readonly deps: ClientHubDeps
  ) {}

  get socketCount(): number {
    return this.clients.size;
  }

  /** Paired phones that are still open (a socket being closed no longer counts). */
  authedCount(): number {
    let count = 0;
    for (const client of this.clients.values()) if (client.authed && !client.closing) count += 1;
    return count;
  }

  /**
   * Sockets of `address` without a paired phone: waiting for the PIN or being
   * closed (per-host cap at the upgrade).
   */
  pendingCount(address: string): number {
    let count = 0;
    for (const client of this.clients.values()) {
      if (client.address === address && (!client.authed || client.closing)) count += 1;
    }
    return count;
  }

  attach(ws: WebSocket, address: string): void {
    const client: RemoteClient = {
      ws,
      address,
      authed: false,
      closing: false,
      alive: true,
      invalid: 0,
      rate: new CommandRateLimiter(this.deps.limits.commandsPerSecond, this.deps.now),
      recentIds: [],
      authTimer: null,
      killTimer: null
    };
    this.clients.set(ws, client);
    ws.on('message', (data: RawData, isBinary: boolean) => this.onMessage(client, data, isBinary));
    ws.on('pong', () => {
      client.alive = true;
    });
    // A protocol ping before pairing is a flood attempt (browsers never send
    // one): drop the socket at once instead of reading more (S1).
    ws.on('ping', () => {
      if (!client.authed) this.dropUnpaired(client);
    });
    ws.on('close', () => this.detach(client));
    // Oversized frames (1009), protocol errors, resets: a 'close' always follows.
    ws.on('error', () => undefined);

    const retryAfterSec = this.deps.limiter.retryAfterSec(address);
    if (retryAfterSec > 0) {
      this.lockClose(client, retryAfterSec);
      return;
    }
    client.authTimer = setTimeout(() => {
      client.authTimer = null;
      if (client.authed) return;
      this.sendError(client, 'auth_timeout', 'No se recibió el PIN a tiempo');
      this.close(client, REMOTE_CLOSE.authTimeout, 'auth timeout');
    }, this.deps.limits.authTimeoutMs);
  }

  /** Sends to every authenticated phone. */
  broadcast(msg: RemoteServerMessage): void {
    const text = JSON.stringify(msg);
    for (const client of this.clients.values()) {
      if (client.authed) this.sendText(client, text);
    }
  }

  /** Operator's answer to a dispatched command. False if unknown/expired. */
  ack(ackId: string, ok: boolean, reason?: string): boolean {
    const pending = this.acks.get(ackId);
    if (!pending) return false;
    this.acks.delete(ackId);
    clearTimeout(pending.timer);
    this.sendAck(pending.client, pending.clientId, ok, ok ? undefined : (reason ?? 'No se pudo'));
    return true;
  }

  /** Pings every socket; a socket that missed the previous pong is terminated. */
  heartbeat(): void {
    for (const client of this.clients.values()) {
      if (!client.alive) {
        client.ws.terminate();
        continue;
      }
      client.alive = false;
      try {
        client.ws.ping();
      } catch {
        client.ws.terminate();
      }
    }
  }

  /** Closes EVERY socket (authenticated or not) with `code`, then terminates it. */
  closeAll(code: number, reason: string): void {
    for (const pending of this.acks.values()) clearTimeout(pending.timer);
    this.acks.clear();
    const sockets: WebSocket[] = [];
    for (const client of this.clients.values()) {
      if (client.authTimer) clearTimeout(client.authTimer);
      client.authTimer = null;
      this.close(client, code, reason);
      sockets.push(client.ws);
    }
    const timer = setTimeout(() => {
      for (const ws of sockets) ws.terminate();
    }, CLOSE_GRACE_MS);
    timer.unref();
  }

  private onMessage(client: RemoteClient, data: RawData, isBinary: boolean): void {
    // ws keeps emitting frames that arrive after OUR close (e.g. a correct PIN
    // pipelined behind a wrong one): a socket we closed can never authenticate
    // or command, and nothing runs after Desactivar.
    if (client.closing || client.ws.readyState !== WebSocket.OPEN) return;
    const msg = parseClientMessage(data, isBinary);
    switch (msg.kind) {
      case 'invalid':
        client.invalid += 1;
        this.sendError(client, 'bad_message', 'Mensaje no válido');
        if (client.invalid >= this.deps.limits.maxInvalidMessages) {
          this.close(client, REMOTE_CLOSE.protocol, 'invalid messages');
        }
        return;
      case 'ping':
        // The phone page only pings once paired: a ping before the PIN is a
        // flood that would starve the main process (S1).
        if (!client.authed) {
          this.dropUnpaired(client);
          return;
        }
        client.invalid = 0;
        this.send(client, { type: 'pong' });
        return;
      case 'auth':
        client.invalid = 0;
        this.onAuth(client, msg.pin, msg.protocol);
        return;
      case 'command':
      case 'badCommand':
        if (!client.authed) {
          this.close(client, REMOTE_CLOSE.badPin, 'auth required');
          return;
        }
        if (msg.kind === 'badCommand') {
          this.onBadCommand(client, msg.id);
          return;
        }
        client.invalid = 0;
        this.onCommand(client, msg.id, msg.command);
        return;
    }
  }

  /** A command outside the whitelist: refused, but still under the rate limit. */
  private onBadCommand(client: RemoteClient, id: string): void {
    if (!client.rate.take()) {
      this.sendAck(client, id, false, REMOTE_REASONS.tooFast);
      return;
    }
    this.sendAck(client, id, false, REMOTE_REASONS.invalidCommand);
  }

  private onAuth(client: RemoteClient, pin: string | null, protocol: number | null): void {
    if (client.authed || client.closing) return;
    if (!isSupportedProtocol(protocol)) {
      this.sendError(client, 'protocol', 'Versión no compatible. Recarga la página.');
      this.close(client, REMOTE_CLOSE.protocol, 'protocol');
      return;
    }
    const lockedFor = this.deps.limiter.retryAfterSec(client.address);
    if (lockedFor > 0) {
      this.lockClose(client, lockedFor);
      return;
    }
    if (pin === null || !pinMatches(pin, this.pin)) {
      const outcome = this.deps.limiter.recordFailure(client.address);
      this.sendError(client, 'bad_pin', 'PIN incorrecto');
      if (outcome.locked) this.lockClose(client, outcome.retryAfterSec);
      else this.close(client, REMOTE_CLOSE.badPin, 'bad pin');
      this.deps.onAuthFailure(client.address, outcome);
      return;
    }
    if (this.authedCount() >= this.deps.limits.maxAuthedClients) {
      this.sendError(client, 'too_many', 'Ya hay 3 teléfonos conectados');
      this.close(client, REMOTE_CLOSE.tooMany, 'too many phones');
      return;
    }
    this.deps.limiter.recordSuccess(client.address);
    if (client.authTimer) clearTimeout(client.authTimer);
    client.authTimer = null;
    client.authed = true;
    for (const msg of this.deps.welcome()) this.send(client, msg);
    this.deps.onAuthedChanged();
  }

  private onCommand(client: RemoteClient, id: string, command: RemoteCommandName): void {
    if (client.recentIds.includes(id)) return; // a retried id is answered once
    if (!client.rate.take()) {
      this.sendAck(client, id, false, REMOTE_REASONS.tooFast);
      return;
    }
    client.recentIds.push(id);
    if (client.recentIds.length > this.deps.limits.recentCommandIds) client.recentIds.shift();
    this.deps.log(`Comando remoto: ${command}`);

    const ackId = this.deps.nextAckId();
    const timer = setTimeout(() => {
      if (this.acks.delete(ackId)) this.sendAck(client, id, false, REMOTE_REASONS.noResponse);
    }, this.deps.limits.ackTimeoutMs);
    // Registered BEFORE dispatch so a synchronous ack is never lost.
    this.acks.set(ackId, { client, clientId: id, timer });
    let result: RemoteDispatch;
    try {
      result = this.deps.dispatch({ id: ackId, command });
    } catch {
      result = { delivered: false, reason: REMOTE_REASONS.noResponse }; // never throw inside a socket handler
    }
    if (!result.delivered && this.acks.delete(ackId)) {
      clearTimeout(timer);
      this.sendAck(client, id, false, result.reason);
    }
  }

  private detach(client: RemoteClient): void {
    if (client.authTimer) clearTimeout(client.authTimer);
    client.authTimer = null;
    if (client.killTimer) clearTimeout(client.killTimer);
    client.killTimer = null;
    if (!this.clients.delete(client.ws)) return;
    for (const [ackId, pending] of this.acks) {
      if (pending.client === client) {
        clearTimeout(pending.timer);
        this.acks.delete(ackId);
      }
    }
    if (client.authed) this.deps.onAuthedChanged();
  }

  /** terminate(), not close(): stops reading a flood immediately. */
  private dropUnpaired(client: RemoteClient): void {
    client.closing = true;
    client.ws.terminate();
  }

  private lockClose(client: RemoteClient, retryAfterSec: number): void {
    this.sendError(client, 'locked', `Demasiados intentos. Espera ${retryAfterSec} s.`, retryAfterSec);
    this.close(client, REMOTE_CLOSE.locked, 'locked');
  }

  /**
   * Starts the close handshake and stops processing the socket. A peer that
   * never answers the close frame is destroyed after `closeTimeoutMs` instead
   * of holding a socket slot for ws's default 30 s.
   */
  private close(client: RemoteClient, code: number, reason: string): void {
    client.closing = true;
    try {
      client.ws.close(code, reason);
    } catch {
      client.ws.terminate();
      return;
    }
    if (client.killTimer) return;
    client.killTimer = setTimeout(() => {
      client.killTimer = null;
      client.ws.terminate();
    }, this.deps.limits.closeTimeoutMs);
    client.killTimer.unref();
  }

  private sendAck(client: RemoteClient, id: string, ok: boolean, reason?: string): void {
    this.send(client, reason === undefined ? { type: 'ack', id, ok } : { type: 'ack', id, ok, reason });
  }

  private sendError(client: RemoteClient, code: RemoteErrorCode, reason: string, retryAfterSec?: number): void {
    this.send(
      client,
      retryAfterSec === undefined ? { type: 'error', code, reason } : { type: 'error', code, reason, retryAfterSec }
    );
  }

  private send(client: RemoteClient, msg: RemoteServerMessage): void {
    this.sendText(client, JSON.stringify(msg));
  }

  private sendText(client: RemoteClient, text: string): void {
    if (client.ws.readyState !== WebSocket.OPEN) return;
    try {
      client.ws.send(text);
    } catch {
      /* client vanished mid-send */
    }
  }
}
