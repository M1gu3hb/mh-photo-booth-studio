import { describe, it, expect } from 'vitest';
import { healDualPick } from '../../src/renderer/lib/camera/dualPick';
import { takePin, type PendingPin } from '../../src/renderer/lib/camera/restartPin';
import type { CameraConfig } from '../../src/shared/types/camera';

const usbCam = { deviceId: 'id-usb', label: 'HD Pro Webcam C920 (046d:082d)' };
const laptopCam = { deviceId: 'id-laptop', label: 'Integrated Camera (04f2:b6dd)' };

describe('healDualPick (dual mode saved cameras)', () => {
  it('keeps a saved camera that is plugged in (nothing to save)', () => {
    expect(healDualPick([laptopCam, usbCam], usbCam.deviceId, usbCam.label, laptopCam.deviceId)).toEqual({
      id: usbCam.deviceId,
      persist: false,
      missing: null
    });
  });

  it('finds it again by label after a USB-port change and saves the new id', () => {
    const moved = { deviceId: 'id-usb-2', label: usbCam.label };
    expect(healDualPick([laptopCam, moved], usbCam.deviceId, usbCam.label, laptopCam.deviceId)).toEqual({
      id: 'id-usb-2',
      persist: true,
      missing: null
    });
  });

  it('uses a stand-in for a missing camera without replacing the saved choice, and names it', () => {
    expect(healDualPick([laptopCam], usbCam.deviceId, usbCam.label, laptopCam.deviceId)).toEqual({
      id: laptopCam.deviceId,
      persist: false,
      missing: usbCam.label
    });
  });

  it('never guesses between two identical cameras', () => {
    const twinA = { deviceId: 'twin-a', label: usbCam.label };
    const twinB = { deviceId: 'twin-b', label: usbCam.label };
    const r = healDualPick([twinA, twinB], 'stale', usbCam.label, 'twin-a');
    expect(r.persist).toBe(false);
    expect(r.missing).toBe(usbCam.label);
  });

  it('with nothing saved, the default is used and not saved', () => {
    expect(healDualPick([laptopCam], '', '', laptopCam.deviceId)).toEqual({
      id: laptopCam.deviceId,
      persist: false,
      missing: null
    });
  });
});

describe('takePin (mid-session «Reconectar cámara» reopens the same camera)', () => {
  const device = {
    deviceId: 'id-usb',
    label: usbCam.label,
    match: 'exact' as const,
    isFallback: false,
    width: 1920,
    height: 1080
  };
  const configA: CameraConfig = { kind: 'webcam', deviceId: 'id-usb', label: usbCam.label };
  const configB: CameraConfig = { kind: 'webcam', deviceId: 'id-other', label: 'Otra' };

  it('applies to the first config after the restart and to its re-runs', () => {
    const ref: { current: PendingPin | null } = { current: { device, config: null } };
    expect(takePin(ref, configA)).toBe(device);
    expect(takePin(ref, configA)).toBe(device);
  });

  it('is dropped once another camera config arrives (operator picked another camera)', () => {
    const ref: { current: PendingPin | null } = { current: { device, config: null } };
    takePin(ref, configA);
    expect(takePin(ref, configB)).toBeNull();
    expect(ref.current).toBeNull();
  });

  it('returns null when no pinned restart is pending', () => {
    expect(takePin({ current: null }, configA)).toBeNull();
  });
});
