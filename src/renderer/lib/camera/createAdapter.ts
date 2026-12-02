import type { CameraConfig } from '@shared/types/camera';
import type { CameraAdapter } from './types';
import type { ActiveCameraInfo } from './health';
import { WebcamAdapter } from './WebcamAdapter';
import { MockAdapter } from './MockAdapter';

export interface CreateAdapterOptions {
  /** A missing chosen camera may be replaced by the system default (flagged). Default true. */
  allowDefault?: boolean;
  /** Ideal frame rate (Videos only). */
  idealFrameRate?: number | null;
  /**
   * Reopen exactly this camera (mid-session «Reconectar cámara»): never another
   * one, so the rest of a guest's strip comes from the same camera.
   */
  pinned?: ActiveCameraInfo | null;
}

export function createAdapter(config: CameraConfig, options: CreateAdapterOptions = {}): CameraAdapter {
  if (config.kind === 'mock') {
    return new MockAdapter();
  }
  const idealFrameRate = options.idealFrameRate ?? null;
  if (options.pinned) {
    const { deviceId, label, isFallback } = options.pinned;
    return new WebcamAdapter(deviceId, label, { allowDefault: false, markFallback: isFallback, idealFrameRate });
  }
  // The saved label lets the adapter find the same camera after a USB-port change.
  return new WebcamAdapter(config.deviceId, config.label, {
    allowDefault: options.allowDefault !== false,
    idealFrameRate
  });
}
