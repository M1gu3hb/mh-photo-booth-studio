import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { networkInterfaces } from 'node:os';
import { randomInt } from 'node:crypto';
import { WebSocketServer } from 'ws';
import QRCode from 'qrcode';
import {
  REMOTE_CLOSE,
  REMOTE_DEFAULT_PORT,
  REMOTE_LIMITS,
  REMOTE_PROTOCOL_VERSION,
  type RemoteLimits
} from '@shared/constants/remote';
import { AppError } from '@shared/errors/appError';
import type {
  RemoteAlert,
  RemoteCommandEnvelope,
  RemoteConnectionInfo,
  RemotePhotoState,
  RemoteScreens,
  RemoteServerMessage,
  RemoteSnapshot,
  RemoteVideoState
} from '@shared/types/remote';
import { logInfo } from '../logging/logger';
import { AuthLimiter, type FailureOutcome } from './AuthLimiter';
import { ClientHub, type RemoteDispatch } from './ClientHub';
import { GuestSlot, photoSessionStarted, videoRecordingStarted } from './guest';
import { checkUpgrade, handleHttpRequest, maskAddress, normalizeAddress, rejectUpgrade } from './httpRoutes';
import { pageUrl, pairingUrl, pickLanAddresses, type InterfaceMap } from './network';
import { cleanAckReason, cleanText, toNotice, toPhotoState, toVideoState } from './protocol';

export { REMOTE_DEFAULT_PORT };
export type { RemoteDispatch };

export interface RemoteBridgeDeps {
  /** Venue/brand name shown on the phone after pairing. */
  getVenueName: () => string;
  /** Hands a whitelisted phone command to the operator (main checks presence). */
  onCommand: (command: RemoteCommandEnvelope) => RemoteDispatch;
  /** Phones connected/disconnected or PIN failures changed (refresh Config). */
  onClientsChanged: () => void;
  /** Many wrong PINs from the LAN: warn the operator (at most once per window). */
  onSecurityAlert?: (alert: RemoteAlert) => void;
}

export interface RemoteBridgeOptions {
  limits?: Partial<RemoteLimits>;
  now?: () => number;
  /** Bind address; '0.0.0.0' so phones on the LAN reach it (tests use loopback). */
  bindHost?: string;
  interfaces?: () => InterfaceMap;
  log?: (message: string) => void;
}

interface RemoteRun {
  http: Server;
  wss: WebSocketServer;
  hub: ClientHub;
  pin: string;
  port: number;
  heartbeat: NodeJS.Timeout | null;
}

const HTTP_TIMEOUTS = { requestMs: 10_000, headersMs: 5_000, keepAliveMs: 5_000, maxConnections: 20 } as const;

function newPin(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

/** listen() failure → friendly AppError (exported for tests). */
export function listenError(err: unknown, port: number): AppError {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  const detail = err instanceof Error ? err.message : String(err);
  if (code === 'EADDRINUSE') {
    return new AppError({
      code: 'REMOTE_PORT_BUSY',
      message: `Remote LAN port ${port} already in use`,
      userMessage: `El puerto ${port} está ocupado`,
      action: 'Cierra el programa (o la otra copia de la app) que usa ese puerto y vuelve a activar el control remoto.',
      module: 'remote'
    });
  }
  if (code === 'EACCES') {
    // On Windows this is usually a port inside a range reserved by Hyper-V/WSL
    // (WinNAT): retrying never helps, a reboot usually moves the reservation.
    return new AppError({
      code: 'REMOTE_PORT_DENIED',
      message: `Remote LAN server could not listen on ${port}: ${detail}`,
      userMessage: `Windows no permite usar el puerto ${port}`,
      action: 'Reinicia la PC y vuelve a activar el control remoto. Si continúa, avisa a soporte.',
      module: 'remote'
    });
  }
  return new AppError({
    code: 'REMOTE_START_FAILED',
    message: `Remote LAN server could not listen on ${port}: ${detail}`,
    userMessage: 'No se pudo activar el control remoto',
    action: 'Vuelve a intentarlo. Si continúa, reinicia la app.',
    module: 'remote'
  });
}

/**
 * LAN control server for the operator's phone (DEC-022). Serves the phone page
 * over HTTP and a PIN-gated WebSocket at /ws; mirrors a reduced session state
 * to the phones and forwards whitelisted commands to the operator. Started only
 * from Configuración → Activar; a new PIN on every start; never on the internet.
 */
export class RemoteBridge {
  private run: RemoteRun | null = null;
  private starting: Promise<RemoteConnectionInfo> | null = null;
  private stopping: Promise<void> | null = null;
  private lastPort = REMOTE_DEFAULT_PORT;
  private readonly limits: RemoteLimits;
  private readonly now: () => number;
  private readonly limiter: AuthLimiter;
  private readonly log: (message: string) => void;
  private photo: RemotePhotoState | null = null;
  private video: RemoteVideoState | null = null;
  private screens: RemoteScreens = { photo: false, video: false };
  private readonly guests = new GuestSlot();
  /** Operator-ack ids are unique for the bridge's lifetime (never reset per run). */
  private ackSeq = 0;
  private lastStateJson = '';
  private lastGuestJson = '';
  private lastAlertAt = Number.NEGATIVE_INFINITY;
  private readonly qrCache = new Map<string, string | null>();

  constructor(
    private readonly deps: RemoteBridgeDeps,
    private readonly options: RemoteBridgeOptions = {}
  ) {
    this.limits = { ...REMOTE_LIMITS, ...options.limits };
    this.now = options.now ?? Date.now;
    this.log = options.log ?? ((message) => logInfo('remote', message));
    this.limiter = new AuthLimiter({
      failures: this.limits.lockoutFailures,
      lockMs: this.limits.lockoutMs,
      maxLockMs: this.limits.lockoutMaxMs,
      windowMs: this.limits.failureWindowMs,
      now: this.now
    });
  }

  isRunning(): boolean {
    return this.run !== null;
  }

  async start(port: number = REMOTE_DEFAULT_PORT): Promise<RemoteConnectionInfo> {
    if (this.stopping) await this.stopping;
    if (this.run) return this.getInfo();
    if (!this.starting) {
      this.starting = this.doStart(port).finally(() => {
        this.starting = null;
      });
    }
    return this.starting;
  }

  /** Closes every socket (code 4010 by default, 1001 on app quit) and frees the port. */
  stop(code: number = REMOTE_CLOSE.serverStopped): Promise<void> {
    if (!this.stopping) {
      this.stopping = this.doStop(code).finally(() => {
        this.stopping = null;
      });
    }
    return this.stopping;
  }

  /** Latest operator LiveSessionState (untrusted IPC payload) → projected state. */
  updatePhoto(raw: unknown): boolean {
    const projected = toPhotoState(raw);
    if (!projected) return false;
    const next = projected.state;
    const started = photoSessionStarted(this.photo, next);
    this.photo = next;
    let guestChanged = this.guests.forgetIfEventChanged(next.eventName);
    if (started) guestChanged = this.guests.sessionStarted('photo') || guestChanged;
    // Only a finished session names the guest: a late QR that arrives during
    // the next guest's countdown is never taken (R11).
    if (next.phase === 'review') guestChanged = this.guests.offer('photo', projected.guest, next.eventName) || guestChanged;
    if (guestChanged) this.publishGuest();
    this.publishState();
    return true;
  }

  /** Latest Videos screen state from the operator renderer (untrusted). */
  updateVideo(raw: unknown): boolean {
    const projected = toVideoState(raw);
    if (!projected) return false;
    const next = projected.state;
    const started = videoRecordingStarted(this.video, next);
    this.video = next;
    let guestChanged = this.guests.forgetIfEventChanged(next.eventName);
    if (started) guestChanged = this.guests.sessionStarted('video') || guestChanged;
    if (!next.recording) guestChanged = this.guests.offer('video', projected.guest, next.eventName) || guestChanged;
    if (guestChanged) this.publishGuest();
    this.publishState();
    return true;
  }

  /**
   * Which operator screens are open (from presence). A screen that closes takes
   * its state with it, so a reopened Sesión never shows the previous session
   * (e.g. Revisión with Imprimir enabled) before it publishes its own.
   */
  setScreens(screens: RemoteScreens): void {
    if (this.screens.photo && !screens.photo) this.photo = null;
    if (this.screens.video && !screens.video) this.video = null;
    this.screens = { photo: screens.photo, video: screens.video };
    this.publishState();
  }

  /** Result toast mirrored on the phones (print result, video saved…). */
  notice(tone: unknown, text: unknown): boolean {
    const notice = toNotice(tone, text);
    if (!notice || !this.run) return false;
    this.run.hub.broadcast({ type: 'notice', tone: notice.tone, text: notice.text });
    return true;
  }

  /** Operator renderer's answer to a `remote:command`. */
  ack(id: string, ok: boolean, reason?: unknown): boolean {
    return this.run?.hub.ack(id, ok, cleanAckReason(reason)) ?? false;
  }

  getSnapshot(): RemoteSnapshot {
    return {
      photo: this.screens.photo ? this.photo : null,
      video: this.screens.video ? this.video : null,
      screens: { ...this.screens }
    };
  }

  async getInfo(): Promise<RemoteConnectionInfo> {
    const run = this.run;
    const lan = pickLanAddresses(this.readInterfaces());
    const endpoints = run
      ? await Promise.all(
          lan.map(async ({ ip, iface }) => {
            const url = pairingUrl(ip, run.port, run.pin);
            return { ip, iface, pageUrl: pageUrl(ip, run.port), url, qrDataUrl: await this.qrFor(url) };
          })
        )
      : [];
    return {
      running: run !== null,
      port: run?.port ?? this.lastPort,
      pin: run?.pin ?? null,
      addresses: lan.map((a) => a.ip),
      endpoints,
      primaryUrl: endpoints[0]?.url ?? null,
      qrDataUrl: endpoints[0]?.qrDataUrl ?? null,
      clients: run?.hub.authedCount() ?? 0,
      failedAttempts10min: this.limiter.failuresInWindow(),
      lockedAddresses: this.limiter.lockedCount()
    };
  }

  private async doStart(port: number): Promise<RemoteConnectionInfo> {
    this.limiter.reset(); // failures were against the previous PIN
    this.lastAlertAt = Number.NEGATIVE_INFINITY;
    this.lastStateJson = '';
    this.guests.clear(); // a new run never offers a guest from before it started
    this.lastGuestJson = JSON.stringify(null);
    this.qrCache.clear();
    const pin = newPin();
    const hub = new ClientHub(pin, {
      limits: this.limits,
      now: this.now,
      limiter: this.limiter,
      welcome: () => this.welcome(),
      dispatch: (command) => this.deps.onCommand(command),
      nextAckId: () => `r${(this.ackSeq += 1)}`,
      onAuthedChanged: () => this.deps.onClientsChanged(),
      onAuthFailure: (address, outcome) => this.onAuthFailure(address, outcome),
      log: this.log
    });
    const http = createServer();
    const wss = new WebSocketServer({
      noServer: true,
      maxPayload: this.limits.maxPayloadBytes,
      clientTracking: true,
      perMessageDeflate: false,
      // Never answer protocol pings: an unpaired socket that sends one is
      // dropped by ClientHub, and browsers never send them (S1).
      autoPong: false
    });
    const run: RemoteRun = { http, wss, hub, pin, port, heartbeat: null };
    http.requestTimeout = HTTP_TIMEOUTS.requestMs;
    http.headersTimeout = HTTP_TIMEOUTS.headersMs;
    http.keepAliveTimeout = HTTP_TIMEOUTS.keepAliveMs;
    http.maxConnections = HTTP_TIMEOUTS.maxConnections;
    http.on('request', (req, res) => handleHttpRequest(req, res, run.port));
    http.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => this.onUpgrade(run, req, socket, head));
    wss.on('error', (err) => this.log(`WebSocket server error: ${err.message}`));

    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (err: Error): void => {
          http.off('listening', onListening);
          reject(err);
        };
        const onListening = (): void => {
          http.off('error', onError);
          resolve();
        };
        http.once('error', onError);
        http.once('listening', onListening);
        http.listen(port, this.options.bindHost ?? '0.0.0.0');
      });
    } catch (err) {
      wss.close();
      this.log(`No se pudo abrir el puerto ${port}: ${(err as NodeJS.ErrnoException).code ?? 'error'}`);
      throw listenError(err, port);
    }

    http.on('error', (err) => this.log(`HTTP server error: ${err.message}`));
    run.port = (http.address() as AddressInfo).port; // real port when 0 was asked
    run.heartbeat = setInterval(() => hub.heartbeat(), this.limits.heartbeatMs);
    run.heartbeat.unref();
    this.run = run;
    this.lastPort = run.port;
    this.log(`Remote LAN server listening on port ${run.port}`);
    return this.getInfo();
  }

  private async doStop(code: number): Promise<void> {
    if (this.starting) {
      try {
        await this.starting;
      } catch {
        /* the start failed: nothing is listening */
      }
    }
    const run = this.run;
    if (!run) return;
    this.run = null;
    if (run.heartbeat) clearInterval(run.heartbeat);
    run.hub.closeAll(code, code === REMOTE_CLOSE.appQuit ? 'app closed' : 'remote disabled');
    run.wss.close();
    run.http.closeAllConnections();
    await new Promise<void>((resolve) => run.http.close(() => resolve()));
    this.qrCache.clear();
    this.guests.clear();
    this.log('Remote LAN server stopped');
    this.deps.onClientsChanged();
  }

  private onUpgrade(run: RemoteRun, req: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on('error', () => socket.destroy());
    if (this.run !== run) {
      rejectUpgrade(socket, 503, 'Service Unavailable');
      return;
    }
    const check = checkUpgrade(req, run.port);
    if (!check.ok) {
      rejectUpgrade(socket, check.status, check.reason);
      return;
    }
    const address = normalizeAddress(req.socket.remoteAddress);
    const refusal = this.capacityRefusal(run.hub, address);
    if (refusal) {
      rejectUpgrade(socket, refusal.status, refusal.reason);
      return;
    }
    run.wss.handleUpgrade(req, socket, head, (ws) => {
      if (this.run !== run) {
        ws.terminate();
        return;
      }
      run.hub.attach(ws, address);
    });
  }

  /**
   * Socket budget: never more than `maxSockets`, and one host may hold only
   * `maxPendingPerAddress` sockets without a paired phone. With the 5 s PIN
   * timeout and the 1 s close timeout, a LAN guest opening idle sockets cannot
   * keep the operator's phone out.
   */
  private capacityRefusal(hub: ClientHub, address: string): { status: number; reason: string } | null {
    if (hub.socketCount >= this.limits.maxSockets) return { status: 503, reason: 'Service Unavailable' };
    if (hub.pendingCount(address) >= this.limits.maxPendingPerAddress) {
      return { status: 429, reason: 'Too Many Requests' };
    }
    return null;
  }

  private onAuthFailure(address: string, outcome: FailureOutcome): void {
    const where = maskAddress(address);
    this.log(
      outcome.locked
        ? `PIN incorrecto desde ${where}; bloqueada ${outcome.retryAfterSec} s`
        : `PIN incorrecto desde ${where}`
    );
    const total = this.limiter.failuresInWindow();
    const now = this.now();
    if (total >= this.limits.alertFailures && now - this.lastAlertAt >= this.limits.failureWindowMs) {
      this.lastAlertAt = now;
      this.log(`Alerta: ${total} PIN incorrectos en 10 min`);
      this.deps.onSecurityAlert?.({
        kind: 'pin-attempts',
        failedAttempts10min: total,
        message: 'Hay intentos de PIN fallidos desde la red. Revisa quién está conectado a la Wi-Fi.'
      });
    }
    this.deps.onClientsChanged();
  }

  /** OS adapters; an OS error means "no LAN address" instead of a throw. */
  private readInterfaces(): InterfaceMap {
    try {
      return (this.options.interfaces ?? networkInterfaces)();
    } catch (err) {
      this.log(`No se pudieron leer los adaptadores de red: ${err instanceof Error ? err.message : String(err)}`);
      return {};
    }
  }

  /** Runs inside a socket handler: a branding/DB failure must not throw there. */
  private venueName(): string {
    try {
      return cleanText(this.deps.getVenueName(), 80) || 'MH Photo Booth';
    } catch {
      return 'MH Photo Booth';
    }
  }

  private welcome(): RemoteServerMessage[] {
    return [
      { type: 'hello', ok: true, protocol: REMOTE_PROTOCOL_VERSION, venue: this.venueName() },
      { type: 'state', snapshot: this.getSnapshot() },
      { type: 'guest', guest: this.guests.get() }
    ];
  }

  /** Pushes the guest slot (a guest, or null when it was emptied) when it changed. */
  private publishGuest(): void {
    if (!this.run) return;
    const guest = this.guests.get();
    const json = JSON.stringify(guest);
    if (json === this.lastGuestJson) return;
    this.lastGuestJson = json;
    this.run.hub.broadcast({ type: 'guest', guest });
  }

  /** Pushes the snapshot to the phones only when it really changed. */
  private publishState(): void {
    if (!this.run) return;
    const snapshot = this.getSnapshot();
    const json = JSON.stringify(snapshot);
    if (json === this.lastStateJson) return;
    this.lastStateJson = json;
    this.run.hub.broadcast({ type: 'state', snapshot });
  }

  private async qrFor(url: string): Promise<string | null> {
    if (this.qrCache.has(url)) return this.qrCache.get(url) ?? null;
    let qr: string | null = null;
    try {
      qr = await QRCode.toDataURL(url, { width: 420, margin: 1 });
    } catch {
      qr = null;
    }
    this.qrCache.set(url, qr);
    return qr;
  }
}
