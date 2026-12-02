import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { REMOTE_PROTOCOL_VERSION, REMOTE_WS_PATH } from '@shared/constants/remote';
import { phonePageCsp, renderPhonePage } from './phonePage';

/**
 * HTTP side of the remote bridge (R9 / REM-14): GET/HEAD only, the phone page
 * at `/`, a JSON health probe, 204 for the favicon and 404/405 for the rest.
 * The Host header must be an IP literal or localhost on OUR port (defense
 * against DNS rebinding); no CORS headers are ever sent.
 */

const IPV4_RE = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

const BASE_HEADERS: Readonly<Record<string, string>> = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
};

/**
 * The validated `host:port` of a request, or null. Accepts IPv4 literals,
 * `localhost` and `[::1]`, always with the server's port.
 */
export function validHost(hostHeader: string | undefined, port: number): string | null {
  if (typeof hostHeader !== 'string' || hostHeader.length > 64) return null;
  const host = hostHeader.trim().toLowerCase();
  const m = /^(\[::1\]|localhost|[\d.]+):(\d{1,5})$/.exec(host);
  if (!m) return null;
  const name = m[1] ?? '';
  if (Number(m[2]) !== port) return null;
  if (name !== '[::1]' && name !== 'localhost' && !IPV4_RE.test(name)) return null;
  return `${name}:${port}`;
}

/** A browser Origin must be our own page (`http://<validated host>`). */
export function isAllowedOrigin(origin: string | undefined, host: string): boolean {
  if (origin === undefined) return true; // non-browser client; the PIN still applies
  return origin.trim().toLowerCase() === `http://${host}`;
}

/** `::ffff:192.168.1.5` → `192.168.1.5` (Node reports IPv4 clients mapped). */
export function normalizeAddress(address: string | undefined): string {
  if (!address) return 'unknown';
  return address.startsWith('::ffff:') ? address.slice(7) : address;
}

/** Address for logs without the host part (no device identifiers in logs). */
export function maskAddress(address: string): string {
  const parts = address.split('.');
  return parts.length === 4 ? `${parts[0]}.${parts[1]}.${parts[2]}.*` : 'LAN';
}

export function requestPath(url: string | undefined): string {
  if (!url) return '/';
  const q = url.indexOf('?');
  return q >= 0 ? url.slice(0, q) : url;
}

function send(
  res: ServerResponse,
  status: number,
  headers: Record<string, string>,
  body: string,
  headOnly: boolean
): void {
  res.writeHead(status, { ...BASE_HEADERS, ...headers, 'Content-Length': String(Buffer.byteLength(body)) });
  res.end(headOnly ? undefined : body);
}

/** Serves one HTTP request of the remote bridge. */
export function handleHttpRequest(req: IncomingMessage, res: ServerResponse, port: number): void {
  const host = validHost(req.headers.host, port);
  const text = { 'Content-Type': 'text/plain; charset=utf-8' };
  if (!host) {
    send(res, 400, text, 'Bad Request', false);
    return;
  }
  const method = req.method ?? 'GET';
  if (method !== 'GET' && method !== 'HEAD') {
    send(res, 405, { ...text, Allow: 'GET, HEAD' }, 'Method Not Allowed', false);
    return;
  }
  const headOnly = method === 'HEAD';
  switch (requestPath(req.url)) {
    case '/':
    case '/index.html':
      send(
        res,
        200,
        { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': phonePageCsp(host) },
        renderPhonePage(),
        headOnly
      );
      return;
    case '/health':
      send(
        res,
        200,
        { 'Content-Type': 'application/json; charset=utf-8' },
        JSON.stringify({ ok: true, app: 'MH Photo Booth Studio', protocol: REMOTE_PROTOCOL_VERSION }),
        headOnly
      );
      return;
    case '/favicon.ico':
      res.writeHead(204, BASE_HEADERS);
      res.end();
      return;
    default:
      send(res, 404, text, 'Not Found', headOnly);
  }
}

/** Refuses a WebSocket upgrade with a plain HTTP status and drops the socket. */
export function rejectUpgrade(socket: Duplex, status: number, reason: string): void {
  try {
    socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  } catch {
    /* peer already gone */
  }
  socket.destroy();
}

/** Upgrade checks that need no bridge state: Host, path and Origin. */
export function checkUpgrade(
  req: IncomingMessage,
  port: number
): { ok: true } | { ok: false; status: number; reason: string } {
  const host = validHost(req.headers.host, port);
  if (!host) return { ok: false, status: 400, reason: 'Bad Request' };
  if (requestPath(req.url) !== REMOTE_WS_PATH) return { ok: false, status: 400, reason: 'Bad Request' };
  const origin = req.headers.origin;
  if (!isAllowedOrigin(typeof origin === 'string' ? origin : undefined, host)) {
    return { ok: false, status: 403, reason: 'Forbidden' };
  }
  return { ok: true };
}
