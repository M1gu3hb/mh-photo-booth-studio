import type { CameraAdapter, CameraHealthEvent, CaptureResult } from './types';
import { CameraCaptureError, canvasToResult, listVideoInputs } from './types';
import { rotatedFrameCanvas } from './frameCanvas';
import { waitForFreshFrame } from './frameProbe';
import {
  FRESH_FRAME_TIMEOUT_MS,
  classifyCameraError,
  decideCaptureReadiness,
  describeCaptureBlock,
  resolveCameraDevice,
  type ActiveCameraInfo,
  type CameraPreference,
  type DeviceLite,
  type DeviceResolution
} from './health';

const IDEAL_WIDTH = 1920;
const IDEAL_HEIGHT = 1080;

/**
 * Same constraints everywhere (Sesión, Vista al público, Videos): ideal 1080p.
 * A frame rate is only asked for by Videos: Chromium trades resolution for it,
 * so a webcam with 1080p only below 30 fps would give photos at 720p.
 */
export function buildVideoConstraints(deviceId: string | null, idealFrameRate?: number | null): MediaTrackConstraints {
  const video: MediaTrackConstraints = {
    width: { ideal: IDEAL_WIDTH },
    height: { ideal: IDEAL_HEIGHT }
  };
  if (idealFrameRate) video.frameRate = { ideal: idealFrameRate };
  if (deviceId) video.deviceId = { exact: deviceId };
  return video;
}

/**
 * One-time grant that unlocks device labels (Modo doble). It asks for the same
 * ideal 1080p as the panels: Chromium shares an open source, so a bare
 * `{ video: true }` probe would open it at 640x480 for the whole visit.
 */
export function labelProbeConstraints(): MediaStreamConstraints {
  return { video: buildVideoConstraints(null), audio: false };
}

function notFound(): DOMException {
  return new DOMException('La cámara no está conectada.', 'NotFoundError');
}

/** A start() overtaken by stop() or a newer start(): its stream is discarded. */
function superseded(): DOMException {
  return new DOMException('Se canceló la apertura de la cámara.', 'AbortError');
}

function stopAll(stream: MediaStream): void {
  stream.getTracks().forEach((t) => t.stop());
}

export interface WebcamAdapterOptions {
  /**
   * The first start may open the system default camera when the chosen one is
   * missing (manual start in setup). False = only that camera (mid-session
   * «Reconectar cámara», a public view mirroring an exact device). Default true.
   */
  allowDefault?: boolean;
  /** The device itself replaces the operator's choice: keep the fallback warning. */
  markFallback?: boolean;
  /** Ideal frame rate (Videos); photos leave it out. */
  idealFrameRate?: number | null;
}

/** USB / capture-card / virtual (iVCam) webcam via getUserMedia. */
export class WebcamAdapter implements CameraAdapter {
  readonly kind = 'webcam' as const;
  readonly label: string;
  private readonly preferred: CameraPreference;
  private readonly allowDefault: boolean;
  private readonly idealFrameRate: number | null;
  /** Device we were live on: automatic reconnects reopen only this one. */
  private sticky: CameraPreference | null = null;
  /** The live device is a fallback (carried across reconnects). */
  private carriedFallback: boolean;
  /** Bumped by every start()/stop(): a slower, older start() drops its stream. */
  private generation = 0;
  private stream: MediaStream | null = null;
  private active: ActiveCameraInfo | null = null;
  private detachTrack: (() => void) | null = null;
  private readonly listeners = new Set<(event: CameraHealthEvent) => void>();

  constructor(deviceId: string | null, label: string | null, options: WebcamAdapterOptions = {}) {
    this.preferred = { deviceId, label };
    this.label = label || 'Cámara';
    this.allowDefault = options.allowDefault !== false;
    this.carriedFallback = options.markFallback === true;
    this.idealFrameRate = options.idealFrameRate ?? null;
  }

  async start(): Promise<void> {
    this.generation += 1;
    const gen = this.generation;
    this.release();
    const reconnecting = this.sticky !== null;
    const pref = this.sticky ?? this.preferred;
    const allowDefault = this.allowDefault && !reconnecting;
    const devices = await this.listDevices();
    if (gen !== this.generation) throw superseded();
    const resolution = resolveCameraDevice(devices, pref, { allowDefault });
    if (!resolution) throw notFound();

    const { stream, used } = await this.open(resolution, allowDefault);
    const track = stream.getVideoTracks()[0];
    if (gen !== this.generation || !track) {
      stopAll(stream);
      throw gen !== this.generation ? superseded() : notFound();
    }
    const settings = track.getSettings();
    this.stream = stream;
    this.carriedFallback = used.isFallback || this.carriedFallback;
    this.active = {
      deviceId: settings.deviceId || used.deviceId,
      label: track.label || this.label,
      match: used.match,
      isFallback: this.carriedFallback,
      width: settings.width ?? 0,
      height: settings.height ?? 0
    };
    this.sticky = { deviceId: this.active.deviceId, label: track.label || pref.label };
    this.attach(track);
  }

  getStream(): MediaStream | null {
    return this.stream;
  }

  getActiveDevice(): ActiveCameraInfo | null {
    return this.active;
  }

  onHealthChange(listener: (event: CameraHealthEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  stop(): void {
    this.generation += 1;
    this.release();
    this.active = null;
  }

  async capture(
    source: HTMLVideoElement | null,
    rotation = 0,
    zoom = 1,
    mirror = false
  ): Promise<CaptureResult> {
    this.assertReady(source, true);
    // Wait for a NEW frame so a frozen camera never produces a saved photo.
    // (Skipped while the page is hidden: frames may not be presented there.)
    const fresh = source && !document.hidden ? await waitForFreshFrame(source, FRESH_FRAME_TIMEOUT_MS) : false;
    this.assertReady(source, fresh);
    // rotatedFrameCanvas handles 0/90/180/270 (swaps to portrait for 90/270) + mirror.
    return canvasToResult(rotatedFrameCanvas(source as HTMLVideoElement, rotation, zoom, mirror));
  }

  private assertReady(source: HTMLVideoElement | null, frameAdvanced: boolean): void {
    const track = this.stream?.getVideoTracks()[0] ?? null;
    const readiness = decideCaptureReadiness({
      trackState: track ? track.readyState : null,
      trackMuted: track?.muted ?? false,
      videoWidth: source?.videoWidth ?? 0,
      boundToStream: Boolean(source && this.stream && source.srcObject === this.stream),
      frameAdvanced,
      frameCheckAvailable: !document.hidden
    });
    if (!readiness.ok) throw new CameraCaptureError(readiness.reason, describeCaptureBlock(readiness.reason));
  }

  private async listDevices(): Promise<DeviceLite[]> {
    try {
      const devices = await listVideoInputs();
      return devices.map((d) => ({ deviceId: d.deviceId, label: d.label }));
    } catch {
      return [];
    }
  }

  /** Opens the resolved device; a vanished device falls back to the default camera when allowed. */
  private async open(
    resolution: DeviceResolution,
    allowDefault: boolean
  ): Promise<{ stream: MediaStream; used: DeviceResolution }> {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: buildVideoConstraints(resolution.deviceId, this.idealFrameRate),
        audio: false
      });
      return { stream, used: resolution };
    } catch (err) {
      if (!allowDefault || resolution.deviceId === null || classifyCameraError(err) !== 'not-found') throw err;
      const stream = await navigator.mediaDevices.getUserMedia({
        video: buildVideoConstraints(null, this.idealFrameRate),
        audio: false
      });
      return { stream, used: { deviceId: null, match: 'default', isFallback: true } };
    }
  }

  private attach(track: MediaStreamTrack): void {
    const onEnded = () => this.emit('ended');
    const onMute = () => this.emit('muted');
    const onUnmute = () => this.emit('unmuted');
    track.addEventListener('ended', onEnded);
    track.addEventListener('mute', onMute);
    track.addEventListener('unmute', onUnmute);
    this.detachTrack = () => {
      track.removeEventListener('ended', onEnded);
      track.removeEventListener('mute', onMute);
      track.removeEventListener('unmute', onUnmute);
    };
  }

  private emit(event: CameraHealthEvent): void {
    for (const listener of [...this.listeners]) listener(event);
  }

  /** Stops the current stream (stop() on a track never fires 'ended'). */
  private release(): void {
    this.detachTrack?.();
    this.detachTrack = null;
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
  }
}
