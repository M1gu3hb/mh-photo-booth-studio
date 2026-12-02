import type { CameraKind } from '@shared/types/camera';
import type { ActiveCameraInfo, CameraErrorInfo, CaptureBlockReason } from './health';

export type { CameraErrorInfo };

export interface CaptureResult {
  bytes: ArrayBuffer;
  dataUrl: string;
  width: number;
  height: number;
}

/** Track health signals an adapter reports while streaming (GAP3-02). */
export type CameraHealthEvent = 'ended' | 'muted' | 'unmuted';

/**
 * Hardware-agnostic camera adapter (renderer side, since webcam capture needs
 * getUserMedia). Webcam is the functional default; Mock generates synthetic
 * frames so the full flow runs with no hardware (HARDWARE.md). Capture-card
 * cameras appear as webcams; DSLR/watch-folder adapters are future work.
 */
export interface CameraAdapter {
  readonly kind: CameraKind;
  readonly label: string;
  /**
   * Opens the camera. The first call honours the saved device (id → label →
   * default); later calls (automatic reconnect) reopen the SAME device only.
   */
  start(): Promise<void>;
  stop(): void;
  getStream(): MediaStream | null;
  /** The camera actually streaming (after any fallback), or null when stopped. */
  getActiveDevice(): ActiveCameraInfo | null;
  /** Subscribes to track health events; returns the unsubscribe function. */
  onHealthChange(listener: (event: CameraHealthEvent) => void): () => void;
  /**
   * rotation (0/90/180/270) rotates the saved frame (dual-camera / iVCam);
   * zoom (≥1) crops toward the center; mirror flips it horizontally so the saved
   * frame matches the (possibly mirrored) live preview. Throws CameraCaptureError
   * instead of saving a frame from a disconnected, muted or frozen camera.
   */
  capture(
    source: HTMLVideoElement | null,
    rotation?: number,
    zoom?: number,
    mirror?: boolean
  ): Promise<CaptureResult>;
}

/** A capture refused because the camera is not delivering live frames. */
export class CameraCaptureError extends Error {
  readonly reason: CaptureBlockReason;
  readonly info: CameraErrorInfo;

  constructor(reason: CaptureBlockReason, info: CameraErrorInfo) {
    super(info.userMessage);
    this.name = 'CameraCaptureError';
    this.reason = reason;
    this.info = info;
  }
}

/** Friendly message for any capture failure (specific when the camera refused it). */
export function describeCaptureFailure(err: unknown): CameraErrorInfo {
  if (err instanceof CameraCaptureError) return err.info;
  return { userMessage: 'No se pudo tomar la foto.', action: 'Reintenta la foto o revisa la cámara.' };
}

/** Translate a getUserMedia failure into a friendly message + action. */
export function describeCameraError(err: unknown): CameraErrorInfo {
  const name = err instanceof DOMException || (err instanceof Error && err.name === 'TimeoutError') ? err.name : '';
  if (name === 'TimeoutError') {
    return {
      userMessage: 'La cámara no respondió.',
      action: 'Revisa que ninguna otra app la use o desconéctala y vuelve a conectarla; se reintenta sola.'
    };
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return {
      userMessage: 'No se encontró la cámara.',
      action: 'Conéctala (la app la detecta sola) o elige otra en Configuración.'
    };
  }
  if (name === 'NotReadableError' || name === 'AbortError') {
    return {
      userMessage: 'La cámara está siendo usada por otro programa.',
      action: 'Cierra otras apps que usen la cámara (Zoom, Cámara de Windows, OBS…); se reintenta sola.'
    };
  }
  if (name === 'NotAllowedError') {
    return {
      userMessage: 'No hay permiso para usar la cámara.',
      action: 'Concede permiso de cámara en Windows y pulsa «Reconectar cámara».'
    };
  }
  return {
    userMessage: 'No se pudo iniciar la vista previa.',
    action: 'Pulsa «Reconectar cámara», elige otra cámara o usa la cámara simulada en Configuración.'
  };
}

export async function listVideoInputs(): Promise<MediaDeviceInfo[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.filter((d) => d.kind === 'videoinput');
}

export async function canvasToResult(canvas: HTMLCanvasElement): Promise<CaptureResult> {
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.92)
  );
  if (!blob) throw new Error('No se pudo generar la imagen.');
  const bytes = await blob.arrayBuffer();
  return { bytes, dataUrl: canvas.toDataURL('image/jpeg', 0.85), width: canvas.width, height: canvas.height };
}
