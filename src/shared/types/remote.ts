/**
 * Phone-remote LAN protocol (Fase B). The desktop runs a small WebSocket server
 * on the local network; the operator's phone (the MH Photo Booth companion APK)
 * connects by IP + PIN, mirrors the live session state, and sends back commands.
 * Everything stays on the LAN — no internet, matching the offline-first rule.
 */
import type { LiveSessionState, LiveCommand } from './live';

/** Connection/pairing info surfaced to the desktop Config screen. */
export interface RemoteConnectionInfo {
  running: boolean;
  port: number;
  /** 6-digit pairing PIN (null when stopped). */
  pin: string | null;
  /** LAN IPv4 addresses the phone can reach (private ranges first). */
  addresses: string[];
  /** ws://<primary>:<port>?pin=<pin> — the value encoded in the pairing QR. */
  primaryUrl: string | null;
  /** Data-URL QR of `primaryUrl`, so the phone can join by scanning. */
  qrDataUrl: string | null;
  /** Number of connected (authenticated) phones. */
  clients: number;
}

/** Messages the desktop sends to a connected phone. */
export type RemoteServerMessage =
  | { type: 'hello'; ok: true; venue: string }
  | { type: 'state'; state: LiveSessionState }
  | { type: 'error'; reason: string };

/** Messages a phone sends to the desktop. */
export type RemoteClientMessage =
  | { type: 'auth'; pin: string }
  | { type: 'command'; command: LiveCommand };
