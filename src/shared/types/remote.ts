/**
 * Phone-remote LAN protocol v1 (DEC-022). The PC serves a small mobile web page
 * on the local network (http://<ip>:41890/); the operator's phone opens it by
 * scanning the pairing QR with its camera — no app to install. The page talks
 * to the PC over a WebSocket (/ws), mirrors a REDUCED session state and sends a
 * short whitelist of commands. Everything stays on the LAN (offline-first).
 */
import type { REMOTE_COMMANDS } from '@shared/constants/remote';
import type { LiveSessionPhase, LivePrintStatus, LivePublishStatus } from '@shared/types/live';

export type RemoteCommandName = (typeof REMOTE_COMMANDS)[number];

/** Operator screen that owns a command family ('photo.*' / 'video.*'). */
export type RemoteScreenKind = 'photo' | 'video';

/** A phone command delivered to the operator renderer (`remote:command`). The
 * `id` is an internal ack id issued by main; answer with `remote.ack(id, …)`. */
export interface RemoteCommandEnvelope {
  id: string;
  command: RemoteCommandName;
}

/** Projection of the photo session for the phone — never camera ids, rotation,
 * zoom, mirror, file paths or web settings. */
export interface RemotePhotoState {
  phase: LiveSessionPhase;
  /** 0-based index of the photo being captured. */
  photoIndex: number;
  photoCount: number;
  countdown: number | null;
  poseText: string;
  autoMode: boolean;
  eventName: string;
  folio: string | null;
  publishStatus: LivePublishStatus;
  printStatus: LivePrintStatus;
}

/** Video screen state shown on the phone (Videos screen / dual mode). */
export interface RemoteVideoState {
  /** Videos are enabled for the active event and the screen can record. */
  available: boolean;
  streamReady: boolean;
  recording: boolean;
  elapsedSec: number;
  saving: boolean;
  publishing: boolean;
  eventName: string;
  folio: string | null;
}

/** What the operator renderer publishes with `remote.publishVideoState`. The
 * QR (if any) becomes the phone's "last guest" QR; it never rides in `state`. */
export interface RemoteVideoStateInput extends RemoteVideoState {
  qrDataUrl: string | null;
}

/** Last guest folio + QR (photo or video) so the phone can show it to the guest. */
export interface RemoteGuest {
  kind: RemoteScreenKind;
  folio: string;
  /** `data:image/png;base64,…` (validated in main) or null while uploading. */
  qrDataUrl: string | null;
}

/** Which operator screens are open right now (presence). */
export interface RemoteScreens {
  photo: boolean;
  video: boolean;
}

export interface RemoteSnapshot {
  photo: RemotePhotoState | null;
  video: RemoteVideoState | null;
  screens: RemoteScreens;
}

export type RemoteNoticeTone = 'info' | 'success' | 'warning' | 'danger';

export type RemoteErrorCode =
  | 'bad_pin'
  | 'locked'
  | 'auth_timeout'
  | 'too_many'
  | 'bad_message'
  | 'rate_limited'
  | 'protocol';

/** Messages a phone sends to the PC. */
export type RemoteClientMessage =
  | { type: 'auth'; pin: string; protocol?: number }
  | { type: 'command'; id: string; command: RemoteCommandName }
  | { type: 'ping' };

/** Messages the PC sends to a phone. */
export type RemoteServerMessage =
  | { type: 'hello'; ok: true; protocol: number; venue: string }
  | { type: 'state'; snapshot: RemoteSnapshot }
  | { type: 'guest'; guest: RemoteGuest | null }
  | { type: 'ack'; id: string; ok: boolean; reason?: string }
  | { type: 'notice'; tone: RemoteNoticeTone; text: string }
  | { type: 'pong' }
  | { type: 'error'; code: RemoteErrorCode; reason: string; retryAfterSec?: number };

/** One reachable LAN address of the PC with its pairing URL and QR. */
export interface RemoteEndpoint {
  ip: string;
  /** OS adapter name (e.g. "Wi-Fi", "Ethernet"), to tell them apart. */
  iface: string;
  /** http://<ip>:<port>/ — to type on the phone (then enter the PIN). */
  pageUrl: string;
  /** http://<ip>:<port>/#pin=<pin> — the value encoded in the pairing QR. */
  url: string;
  qrDataUrl: string | null;
}

/** Connection/pairing info surfaced to the operator's Config screen. */
export interface RemoteConnectionInfo {
  running: boolean;
  port: number;
  /** 6-digit pairing PIN (null when stopped). New on every activation. */
  pin: string | null;
  /** LAN IPv4 addresses, best first (Wi-Fi/Ethernet; virtual adapters excluded). */
  addresses: string[];
  /** One pairing URL + QR per address (same order as `addresses`). */
  endpoints: RemoteEndpoint[];
  /** Pairing URL of the best address (http://…/#pin=…), or null. */
  primaryUrl: string | null;
  /** QR of `primaryUrl`. */
  qrDataUrl: string | null;
  /** Number of connected (authenticated) phones. */
  clients: number;
  /** Failed PIN attempts from the whole LAN in the last 10 minutes. */
  failedAttempts10min: number;
  /** LAN addresses currently locked out after repeated wrong PINs. */
  lockedAddresses: number;
}

/** Security warning pushed to the operator (`remote:alert`). */
export interface RemoteAlert {
  kind: 'pin-attempts';
  failedAttempts10min: number;
  message: string;
}
