import type { CameraConfig } from '@shared/types/camera';
import type { ActiveCameraInfo } from './health';

/**
 * A mid-session «Reconectar cámara» reopens exactly the camera that was
 * streaming (never the default one), so the rest of a guest's strip comes from
 * the same camera. The pin binds to the first config loaded after the restart.
 */
export interface PendingPin {
  device: ActiveCameraInfo;
  config: CameraConfig | null;
}

/**
 * The device a pinned restart must reopen, or null. Re-runs with the bound
 * config (StrictMode) keep it; a later config (another camera chosen) drops it.
 */
export function takePin(pinRef: { current: PendingPin | null }, config: CameraConfig): ActiveCameraInfo | null {
  const pin = pinRef.current;
  if (!pin) return null;
  if (pin.config === null) pin.config = config;
  if (pin.config === config) return pin.device;
  pinRef.current = null;
  return null;
}
