import { REMOTE_LIMITS, REMOTE_PROTOCOL_VERSION } from '@shared/constants/remote';
import { isRemoteCommand } from '@shared/remote/decide';
import type { LivePrintStatus, LivePublishStatus, LiveSessionPhase } from '@shared/types/live';
import type {
  RemoteCommandName,
  RemoteNoticeTone,
  RemotePhotoState,
  RemoteVideoState
} from '@shared/types/remote';

/**
 * Pure validation/projection helpers of the phone-remote protocol v1. Every
 * byte a phone sends and every payload the renderer publishes for the phones is
 * untrusted: it is parsed field by field here and nothing else is forwarded.
 */

/** A phone message after validation. */
export type ParsedClientMessage =
  | { kind: 'auth'; pin: string | null; protocol: number | null }
  | { kind: 'command'; id: string; command: RemoteCommandName }
  /** Well-formed id but a command outside the whitelist → ack ok:false. */
  | { kind: 'badCommand'; id: string }
  | { kind: 'ping' }
  | { kind: 'invalid' };

const PIN_RE = /^\d{6}$/;
const COMMAND_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const QR_PREFIX = 'data:image/png;base64,';
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

const PHASES: readonly LiveSessionPhase[] = ['idle', 'countdown', 'capturing', 'flash', 'composing', 'review'];
const PRINT_STATUSES: readonly LivePrintStatus[] = ['idle', 'printing', 'sent', 'saved', 'failed'];
const PUBLISH_STATUSES: readonly LivePublishStatus[] = ['idle', 'uploading', 'done', 'failed'];
const NOTICE_TONES: readonly RemoteNoticeTone[] = ['info', 'success', 'warning', 'danger'];

const MAX_TEXT = { eventName: 120, poseText: 160, folio: 64, ackReason: 120, notice: 140 } as const;

export function isPin(value: unknown): value is string {
  return typeof value === 'string' && PIN_RE.test(value);
}

export function isCommandId(value: unknown): value is string {
  return typeof value === 'string' && COMMAND_ID_RE.test(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Raw ws payload (Buffer / Buffer[] / ArrayBuffer / string) → UTF-8 text. */
function rawToText(raw: unknown): string | null {
  if (typeof raw === 'string') return raw;
  if (Buffer.isBuffer(raw)) return raw.toString('utf8');
  if (raw instanceof ArrayBuffer) return Buffer.from(raw).toString('utf8');
  if (Array.isArray(raw) && raw.every((part) => Buffer.isBuffer(part))) {
    return Buffer.concat(raw as Buffer[]).toString('utf8');
  }
  return null;
}

/**
 * Validates one phone message. Binary frames, non-JSON, arrays, unknown types
 * and malformed fields are `invalid`; extra fields are ignored. A malformed PIN
 * is still an auth attempt (`pin: null`) so it counts as a failure.
 */
export function parseClientMessage(raw: unknown, isBinary: boolean): ParsedClientMessage {
  if (isBinary) return { kind: 'invalid' };
  const text = rawToText(raw);
  if (text === null || text.length > REMOTE_LIMITS.maxPayloadBytes) return { kind: 'invalid' };
  let msg: unknown;
  try {
    msg = JSON.parse(text);
  } catch {
    return { kind: 'invalid' };
  }
  if (!isPlainObject(msg)) return { kind: 'invalid' };

  switch (msg['type']) {
    case 'ping':
      return { kind: 'ping' };
    case 'auth': {
      const protocol = msg['protocol'];
      if (protocol !== undefined && typeof protocol !== 'number') return { kind: 'invalid' };
      return {
        kind: 'auth',
        pin: isPin(msg['pin']) ? msg['pin'] : null,
        protocol: typeof protocol === 'number' ? protocol : null
      };
    }
    case 'command': {
      const id = msg['id'];
      if (!isCommandId(id)) return { kind: 'invalid' };
      const command = msg['command'];
      return isRemoteCommand(command) ? { kind: 'command', id, command } : { kind: 'badCommand', id };
    }
    default:
      return { kind: 'invalid' };
  }
}

/** The phone speaks this protocol (absent = assume v1, for hand-written clients). */
export function isSupportedProtocol(protocol: number | null): boolean {
  return protocol === null || protocol === REMOTE_PROTOCOL_VERSION;
}

/** Plain single-line text, trimmed and capped (rendered with textContent only). */
export function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  let out = '';
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    out += code < 0x20 || code === 0x7f ? ' ' : ch;
  }
  return out.trim().slice(0, max);
}

function cleanFolio(value: unknown): string | null {
  const folio = cleanText(value, MAX_TEXT.folio);
  return folio.length > 0 ? folio : null;
}

function cleanInt(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

/** Only a bounded `data:image/png;base64,…` QR is ever shown on the phone. */
export function isSafeQrDataUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (!value.startsWith(QR_PREFIX) || value.length > REMOTE_LIMITS.maxQrDataUrlChars) return false;
  const body = value.slice(QR_PREFIX.length);
  return body.length > 0 && BASE64_RE.test(body);
}

/** Folio + QR found in a published state (photo review or saved video). */
export interface GuestCandidate {
  folio: string | null;
  qrDataUrl: string | null;
}

/**
 * Projects the operator's LiveSessionState onto what a phone may see. Returns
 * null for anything that is not a state object with a known phase. Camera id,
 * rotation, zoom, mirror and every other field are dropped.
 */
export function toPhotoState(raw: unknown): { state: RemotePhotoState; guest: GuestCandidate } | null {
  if (!isPlainObject(raw)) return null;
  const phase = raw['phase'];
  if (typeof phase !== 'string' || !(PHASES as readonly string[]).includes(phase)) return null;
  const countdown = raw['countdown'];
  const folio = cleanFolio(raw['folio']);
  const state: RemotePhotoState = {
    phase: phase as LiveSessionPhase,
    photoIndex: cleanInt(raw['photoIndex'], 0, 99),
    photoCount: cleanInt(raw['photoCount'], 0, 99),
    countdown: typeof countdown === 'number' && Number.isFinite(countdown) ? cleanInt(countdown, 0, 99) : null,
    poseText: cleanText(raw['poseText'], MAX_TEXT.poseText),
    autoMode: raw['autoMode'] === true,
    eventName: cleanText(raw['eventName'], MAX_TEXT.eventName),
    folio,
    publishStatus: pick(raw['publishStatus'], PUBLISH_STATUSES, 'idle'),
    printStatus: pick(raw['printStatus'], PRINT_STATUSES, 'idle')
  };
  const qr = raw['qrDataUrl'];
  return { state, guest: { folio, qrDataUrl: isSafeQrDataUrl(qr) ? qr : null } };
}

/** Validates the renderer's `remote.publishVideoState` payload field by field. */
export function toVideoState(raw: unknown): { state: RemoteVideoState; guest: GuestCandidate } | null {
  if (!isPlainObject(raw)) return null;
  const folio = cleanFolio(raw['folio']);
  const state: RemoteVideoState = {
    available: raw['available'] === true,
    streamReady: raw['streamReady'] === true,
    recording: raw['recording'] === true,
    elapsedSec: cleanInt(raw['elapsedSec'], 0, 24 * 3600),
    saving: raw['saving'] === true,
    publishing: raw['publishing'] === true,
    eventName: cleanText(raw['eventName'], MAX_TEXT.eventName),
    folio
  };
  const qr = raw['qrDataUrl'];
  return { state, guest: { folio, qrDataUrl: isSafeQrDataUrl(qr) ? qr : null } };
}

export function cleanAckReason(value: unknown): string | undefined {
  const reason = cleanText(value, MAX_TEXT.ackReason);
  return reason.length > 0 ? reason : undefined;
}

/** Validates a `remote.notice(tone, text)` call; null = drop it. */
export function toNotice(tone: unknown, text: unknown): { tone: RemoteNoticeTone; text: string } | null {
  const clean = cleanText(text, MAX_TEXT.notice);
  if (clean.length === 0) return null;
  return { tone: pick(tone, NOTICE_TONES, 'info'), text: clean };
}

/**
 * Per-socket token bucket: `perSecond` commands per second with a burst of the
 * same size. `now` is injectable so tests can drive the clock.
 */
export class CommandRateLimiter {
  private tokens: number;
  private last: number;

  constructor(
    private readonly perSecond: number,
    private readonly now: () => number
  ) {
    this.tokens = perSecond;
    this.last = now();
  }

  take(): boolean {
    const t = this.now();
    const refill = ((t - this.last) / 1000) * this.perSecond;
    this.tokens = Math.min(this.perSecond, this.tokens + Math.max(0, refill));
    this.last = t;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}
