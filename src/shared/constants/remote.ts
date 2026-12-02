/**
 * Phone-remote LAN protocol v1 (DEC-022). The PC serves a mobile web page at
 * http://<ip>:<port>/ and a WebSocket at /ws; the phone pairs with a 6-digit
 * PIN carried in the QR's URL fragment (#pin=…), never in the HTTP request.
 */
export const REMOTE_PROTOCOL_VERSION = 1;
export const REMOTE_DEFAULT_PORT = 41890;
export const REMOTE_WS_PATH = '/ws';

/**
 * The ONLY commands a phone may send. Nothing here deletes, retakes, changes
 * settings, rotation/zoom/mirror or switches screens (REM-05).
 */
export const REMOTE_COMMANDS = ['photo.start', 'photo.print', 'photo.next', 'video.start', 'video.stop'] as const;

export const REMOTE_LIMITS = {
  /** Largest WebSocket frame accepted from a phone (ws closes with 1009 above it). */
  maxPayloadBytes: 4096,
  /** A socket that has not sent a valid PIN by then is closed (4008). */
  authTimeoutMs: 5000,
  /** The operator renderer must ack a command within this time. */
  ackTimeoutMs: 3000,
  maxAuthedClients: 3,
  /** Every socket, authenticated or not. */
  maxSockets: 10,
  /** Sockets of ONE address still waiting for (or refused) the PIN. */
  maxPendingPerAddress: 2,
  /** A socket the PC closed is destroyed if the peer has not finished the close by then. */
  closeTimeoutMs: 1000,
  commandsPerSecond: 4,
  /** Failed PINs from one IP before the first lockout. */
  lockoutFailures: 5,
  lockoutMs: 60_000,
  lockoutMaxMs: 15 * 60_000,
  /** Window of the global failed-PIN counter. */
  failureWindowMs: 10 * 60_000,
  /** Failed PINs (all IPs) inside the window that warn the operator. */
  alertFailures: 20,
  heartbeatMs: 15_000,
  maxQrDataUrlChars: 200_000,
  /** Consecutive invalid messages before closing with 4002. */
  maxInvalidMessages: 3,
  /** Command ids remembered per socket for idempotency. */
  recentCommandIds: 50
} as const;

export type RemoteLimits = { -readonly [K in keyof typeof REMOTE_LIMITS]: number };

/** WebSocket close codes sent to the phone (the page reacts to each one). */
export const REMOTE_CLOSE = {
  appQuit: 1001,
  badPin: 4001,
  protocol: 4002,
  locked: 4003,
  authTimeout: 4008,
  tooMany: 4009,
  serverStopped: 4010
} as const;

/** Spanish ack reasons shared by main and the operator renderer. */
export const REMOTE_REASONS = {
  photoScreenMissing: 'Abre Sesión de fotos en la PC',
  videoScreenMissing: 'Abre Videos en la PC',
  noResponse: 'La PC no respondió',
  invalidCommand: 'Comando no válido',
  tooFast: 'Demasiado rápido. Espera un momento.'
} as const;
