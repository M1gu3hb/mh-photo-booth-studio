/**
 * Pure camera-health rules (GAP3-02 / GAP3-03 / REN-06): which device to open,
 * whether a capture may run, and how to reconnect. No DOM access (nor DOM types)
 * here so it is unit-tested in Node; WebcamAdapter + useCamera apply it to the
 * real tracks.
 */

/** Friendly Spanish message + concrete action shown to the operator. */
export interface CameraErrorInfo {
  userMessage: string;
  action: string;
}

/**
 * idle = not in use; starting = first acquisition; live = frames flowing;
 * reconnecting = a live camera dropped and is being reopened automatically;
 * disconnected = no matching device is plugged in (auto-retries keep running);
 * error = the device exists but cannot be opened (busy, permission, unknown).
 */
export type CameraStatus = 'idle' | 'starting' | 'live' | 'reconnecting' | 'disconnected' | 'error';

/** Minimal shape of MediaDeviceInfo (so the rules are testable without a DOM). */
export interface DeviceLite {
  deviceId: string;
  label: string;
}

export interface CameraPreference {
  /** Saved device id; null = "Cámara predeterminada" (the system default). */
  deviceId: string | null;
  /** Saved device label; survives a USB-port change while the id does not. */
  label: string | null;
}

export type DeviceMatch = 'exact' | 'label' | 'default';

export interface DeviceResolution {
  /** Id to open with `{ exact }`, or null to let the system pick its default camera. */
  deviceId: string | null;
  match: DeviceMatch;
  /** True when the chosen camera was not found and another one is used instead. */
  isFallback: boolean;
}

/** The camera that is actually streaming (shown to the operator). */
export interface ActiveCameraInfo {
  deviceId: string | null;
  label: string;
  match: DeviceMatch;
  isFallback: boolean;
  /** Real capture size reported by the track (0 when unknown). */
  width: number;
  height: number;
}

export const RECONNECT_BASE_MS = 1000;
export const RECONNECT_MAX_MS = 10_000;
/** Failed reopen attempts shown as "reconnecting" before reporting disconnected/error. */
export const RECONNECT_GRACE_ATTEMPTS = 3;
/** A live track with no new frame for this long is treated as frozen. */
export const STALL_TIMEOUT_MS = 5000;
/** A muted track (no frames) is reopened if it does not unmute within this time. */
export const MUTE_GRACE_MS = 3000;
/** Capture waits this long for a fresh frame before refusing a frozen image. */
export const FRESH_FRAME_TIMEOUT_MS = 1500;
/** Below this width the operator is warned that the capture resolution is low. */
export const LOW_RESOLUTION_WIDTH = 1280;

const USB_ID_SUFFIX = /\s*\([0-9a-f]{4}:[0-9a-f]{4}\)\s*$/i;

/** Case/space-insensitive label without the Windows "(vid:pid)" suffix. */
export function normalizeCameraLabel(label: string | null | undefined): string {
  if (!label) return '';
  return label.replace(USB_ID_SUFFIX, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * Picks the device to open: exact saved id → same label (the id changes with
 * the USB port) → the system default camera (only when `allowDefault`; an
 * automatic reconnect must never silently swap to another camera).
 */
export function resolveCameraDevice(
  devices: readonly DeviceLite[],
  pref: CameraPreference,
  options: { allowDefault: boolean }
): DeviceResolution | null {
  if (!pref.deviceId) return { deviceId: null, match: 'default', isFallback: false };
  const usable = devices.filter((d) => d.deviceId);
  // Without ids to compare (enumeration unavailable) the saved id is tried as is.
  if (usable.length === 0) return { deviceId: pref.deviceId, match: 'exact', isFallback: false };
  if (usable.some((d) => d.deviceId === pref.deviceId)) {
    return { deviceId: pref.deviceId, match: 'exact', isFallback: false };
  }
  const wanted = normalizeCameraLabel(pref.label);
  if (wanted) {
    // Two cameras of the same model share a label: never guess between them.
    const byLabel = usable.filter((d) => normalizeCameraLabel(d.label) === wanted);
    if (byLabel.length === 1) return { deviceId: byLabel[0].deviceId, match: 'label', isFallback: false };
  }
  return options.allowDefault ? { deviceId: null, match: 'default', isFallback: true } : null;
}

/**
 * GAP3-03: a camera running as a fallback goes back to the operator's choice as
 * soon as that camera is plugged in again (callers only ask outside a session).
 */
export function shouldSwitchBack(
  active: ActiveCameraInfo | null,
  devices: readonly DeviceLite[],
  pref: CameraPreference
): boolean {
  if (!active?.isFallback) return false;
  const chosen = resolveCameraDevice(devices, pref, { allowDefault: false });
  return Boolean(chosen?.deviceId) && chosen?.deviceId !== active.deviceId;
}

/** A getUserMedia that never answers (stuck driver / virtual camera) fails after this. */
export const CAMERA_START_TIMEOUT_MS = 15_000;

/** The camera did not answer in time; classified like a busy camera (retried). */
export class CameraTimeoutError extends Error {
  constructor() {
    super('La cámara no respondió a tiempo.');
    this.name = 'TimeoutError';
  }
}

/** Rejects with `onTimeout()` if `promise` has not settled within `ms`. */
export function withTimeout<T>(promise: Promise<T>, ms: number, onTimeout: () => Error): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(onTimeout()), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export type CaptureBlockReason = 'no-stream' | 'not-live' | 'ended' | 'muted' | 'no-video' | 'frozen';

export interface CaptureReadinessInput {
  /** MediaStreamTrack.readyState, or null when there is no video track. */
  trackState: 'live' | 'ended' | null;
  trackMuted: boolean;
  /** videoWidth of the preview element (0 = no frame/metadata yet). */
  videoWidth: number;
  /** The preview element is showing THIS camera's stream. */
  boundToStream: boolean;
  /** A new frame arrived just before the capture (not a frozen image). */
  frameAdvanced: boolean;
  /**
   * False while the operator page is hidden (e.g. fully covered by the public
   * window on one monitor): Chromium may stop presenting frames there, so the
   * frozen check is skipped instead of refusing good photos. ended/muted still apply.
   */
  frameCheckAvailable?: boolean;
}

export type CaptureReadiness = { ok: true } | { ok: false; reason: CaptureBlockReason };

/** A photo is only taken from a live, unmuted, bound and advancing video. */
export function decideCaptureReadiness(input: CaptureReadinessInput): CaptureReadiness {
  if (input.trackState === null) return { ok: false, reason: 'no-stream' };
  if (input.trackState !== 'live') return { ok: false, reason: 'ended' };
  if (input.trackMuted) return { ok: false, reason: 'muted' };
  if (input.videoWidth <= 0 || !input.boundToStream) return { ok: false, reason: 'no-video' };
  if (!input.frameAdvanced && input.frameCheckAvailable !== false) return { ok: false, reason: 'frozen' };
  return { ok: true };
}

const RECONNECT_HINT = 'pulsa «Reconectar cámara» y luego «Reintentar foto».';

/** Spanish message + action for a refused capture (the photo was NOT saved). */
export function describeCaptureBlock(reason: CaptureBlockReason): CameraErrorInfo {
  switch (reason) {
    case 'no-stream':
    case 'not-live':
      return {
        userMessage: 'La cámara no está lista; no se tomó la foto.',
        action: `Espera a que vuelva la imagen o ${RECONNECT_HINT}`
      };
    case 'ended':
      return {
        userMessage: 'La cámara se desconectó; no se tomó la foto.',
        action: `Revisa el cable USB o el teléfono, ${RECONNECT_HINT}`
      };
    case 'muted':
      return {
        userMessage: 'La cámara dejó de enviar imagen; no se tomó la foto.',
        action: `Revisa la cámara (o la app del teléfono) y ${RECONNECT_HINT}`
      };
    case 'no-video':
      return {
        userMessage: 'La vista previa todavía no muestra la cámara; no se tomó la foto.',
        action: 'Espera un momento a que aparezca la imagen y pulsa «Reintentar foto».'
      };
    case 'frozen':
      return {
        userMessage: 'La imagen de la cámara está congelada; no se guardó la foto.',
        action: `Revisa la cámara y ${RECONNECT_HINT}`
      };
  }
}

export type SignalLossKind = 'ended' | 'muted' | 'stalled' | 'gone';

/** What the operator sees while a camera that was live is lost. */
export function describeSignalLoss(kind: SignalLossKind): CameraErrorInfo {
  switch (kind) {
    case 'ended':
      return {
        userMessage: 'Se perdió la conexión con la cámara.',
        action: 'Reconectando sola… Si no vuelve, revisa el cable USB o el teléfono y pulsa «Reconectar cámara».'
      };
    case 'muted':
      return {
        userMessage: 'La cámara dejó de enviar imagen.',
        action: 'Esperando a que vuelva… Revisa la cámara (o la app del teléfono) o pulsa «Reconectar cámara».'
      };
    case 'stalled':
      return {
        userMessage: 'La imagen de la cámara se congeló.',
        action: 'Reconectando sola… Si sigue congelada, pulsa «Reconectar cámara».'
      };
    case 'gone':
      return {
        userMessage: 'La cámara está desconectada.',
        action: 'Conéctala de nuevo y la app la detecta sola, o pulsa «Reconectar cámara».'
      };
  }
}

export type CameraFailureKind = 'not-found' | 'busy' | 'denied' | 'other';

/** Classifies a getUserMedia / start failure by its DOMException name. */
export function classifyCameraError(err: unknown): CameraFailureKind {
  const name =
    typeof err === 'object' && err !== null && 'name' in err ? String((err as { name: unknown }).name) : '';
  if (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'DevicesNotFoundError') {
    return 'not-found';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError' || name === 'TimeoutError') {
    return 'busy';
  }
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') return 'denied';
  return 'other';
}

/** A denied permission will not fix itself; everything else is retried. */
export function shouldAutoRetry(kind: CameraFailureKind): boolean {
  return kind !== 'denied';
}

/** Exponential backoff between reopen attempts (1 s, 2 s, 4 s, 8 s, 10 s…). */
export function reconnectDelayMs(attempt: number): number {
  const n = Math.max(0, Math.floor(attempt));
  return Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** Math.min(n, 16));
}

/** Status to show after a failed (re)open attempt. */
export function statusAfterFailure(
  kind: CameraFailureKind,
  ctx: { wasLive: boolean; attempts: number }
): CameraStatus {
  if (kind === 'denied') return 'error';
  if (ctx.wasLive && ctx.attempts < RECONNECT_GRACE_ATTEMPTS) return 'reconnecting';
  return kind === 'not-found' ? 'disconnected' : 'error';
}

export interface StallDetector {
  /** Feed the frame signature of `target`; true once it has not changed for the timeout. */
  observe(target: object | null, signature: string, now: number): boolean;
  reset(): void;
}

/** Detects a preview whose frames stopped advancing (frozen camera). */
export function createStallDetector(stallMs: number): StallDetector {
  let lastTarget: object | null = null;
  let lastSignature = '';
  let lastProgressAt = 0;
  return {
    observe(target, signature, now) {
      if (target !== lastTarget || signature !== lastSignature) {
        lastTarget = target;
        lastSignature = signature;
        lastProgressAt = now;
        return false;
      }
      return now - lastProgressAt >= stallMs;
    },
    reset() {
      lastTarget = null;
      lastSignature = '';
      lastProgressAt = 0;
    }
  };
}

/** One-line description of the camera in use + an optional warning. */
export function describeActiveCamera(
  info: ActiveCameraInfo,
  preferredLabel: string | null
): { text: string; warning: string | null } {
  const size = info.width > 0 && info.height > 0 ? ` · ${info.width}×${info.height}` : '';
  const text = `${info.label}${size}`;
  if (info.isFallback) {
    const wanted = preferredLabel?.trim();
    return {
      text,
      warning: wanted
        ? `No se encontró «${wanted}». Se usa «${info.label}».`
        : `No se encontró la cámara elegida. Se usa «${info.label}».`
    };
  }
  if (info.width > 0 && info.width < LOW_RESOLUTION_WIDTH) {
    return { text, warning: `Resolución baja (${info.width}×${info.height}): revisa la cámara o su conexión.` };
  }
  return { text, warning: null };
}
