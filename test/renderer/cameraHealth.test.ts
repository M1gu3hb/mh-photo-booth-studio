import { describe, it, expect, vi } from 'vitest';
import {
  CAMERA_START_TIMEOUT_MS,
  CameraTimeoutError,
  RECONNECT_BASE_MS,
  RECONNECT_GRACE_ATTEMPTS,
  RECONNECT_MAX_MS,
  classifyCameraError,
  createStallDetector,
  decideCaptureReadiness,
  describeActiveCamera,
  describeCaptureBlock,
  describeSignalLoss,
  normalizeCameraLabel,
  reconnectDelayMs,
  resolveCameraDevice,
  shouldAutoRetry,
  shouldSwitchBack,
  statusAfterFailure,
  withTimeout,
  type CaptureReadinessInput
} from '../../src/renderer/lib/camera/health';

const usbCam = { deviceId: 'id-usb-port-1', label: 'HD Pro Webcam C920 (046d:082d)' };
const laptopCam = { deviceId: 'id-integrated', label: 'Integrated Camera (04f2:b6dd)' };
const iVCam = { deviceId: 'id-ivcam', label: 'e2eSoft iVCam' };

describe('normalizeCameraLabel', () => {
  it('ignores case, extra spaces and the USB vendor:product suffix', () => {
    expect(normalizeCameraLabel('  HD Pro  Webcam C920 (046d:082d) ')).toBe('hd pro webcam c920');
    expect(normalizeCameraLabel('e2eSoft iVCam')).toBe('e2esoft ivcam');
  });

  it('returns an empty string for missing labels', () => {
    expect(normalizeCameraLabel(null)).toBe('');
    expect(normalizeCameraLabel(undefined)).toBe('');
    expect(normalizeCameraLabel('   ')).toBe('');
  });
});

describe('resolveCameraDevice', () => {
  it('uses the saved id when the device is present', () => {
    const r = resolveCameraDevice([laptopCam, usbCam], { deviceId: usbCam.deviceId, label: usbCam.label }, { allowDefault: true });
    expect(r).toEqual({ deviceId: usbCam.deviceId, match: 'exact', isFallback: false });
  });

  it('finds the same camera by label when the USB port (and so the id) changed', () => {
    const moved = { deviceId: 'id-usb-port-2', label: usbCam.label };
    const r = resolveCameraDevice([laptopCam, moved], { deviceId: usbCam.deviceId, label: usbCam.label }, { allowDefault: true });
    expect(r).toEqual({ deviceId: 'id-usb-port-2', match: 'label', isFallback: false });
  });

  it('matches a label saved without the vendor:product suffix', () => {
    const r = resolveCameraDevice([laptopCam, usbCam], { deviceId: 'stale', label: 'HD Pro Webcam C920' }, { allowDefault: true });
    expect(r?.deviceId).toBe(usbCam.deviceId);
    expect(r?.match).toBe('label');
  });

  it('falls back to the default camera (flagged) when neither id nor label match', () => {
    const r = resolveCameraDevice([laptopCam], { deviceId: 'stale', label: usbCam.label }, { allowDefault: true });
    expect(r).toEqual({ deviceId: null, match: 'default', isFallback: true });
  });

  it('never falls back to another camera while auto-reconnecting', () => {
    const r = resolveCameraDevice([laptopCam], { deviceId: iVCam.deviceId, label: iVCam.label }, { allowDefault: false });
    expect(r).toBeNull();
  });

  it('keeps the operator choice "default camera" even while reconnecting', () => {
    expect(resolveCameraDevice([], { deviceId: null, label: null }, { allowDefault: false })).toEqual({
      deviceId: null,
      match: 'default',
      isFallback: false
    });
  });

  it('treats "Cámara predeterminada" (no id) as the default camera, not a fallback', () => {
    const r = resolveCameraDevice([usbCam], { deviceId: null, label: 'Cámara predeterminada' }, { allowDefault: true });
    expect(r).toEqual({ deviceId: null, match: 'default', isFallback: false });
  });

  it('tries the saved id when the device list is unavailable (no ids to compare)', () => {
    const anonymous = [{ deviceId: '', label: '' }];
    const r = resolveCameraDevice(anonymous, { deviceId: usbCam.deviceId, label: usbCam.label }, { allowDefault: true });
    expect(r).toEqual({ deviceId: usbCam.deviceId, match: 'exact', isFallback: false });
  });

  it('never guesses between two cameras of the same model (same label)', () => {
    const twinA = { deviceId: 'id-twin-a', label: usbCam.label };
    const twinB = { deviceId: 'id-twin-b', label: 'HD Pro Webcam C920 (046d:082d)' };
    const pref = { deviceId: 'stale', label: usbCam.label };
    expect(resolveCameraDevice([twinA, twinB], pref, { allowDefault: false })).toBeNull();
    expect(resolveCameraDevice([twinA, twinB, laptopCam], pref, { allowDefault: true })).toEqual({
      deviceId: null,
      match: 'default',
      isFallback: true
    });
  });

  it('still uses the exact id when two cameras share the label', () => {
    const twinA = { deviceId: 'id-twin-a', label: usbCam.label };
    const twinB = { deviceId: 'id-twin-b', label: usbCam.label };
    const r = resolveCameraDevice([twinA, twinB], { deviceId: 'id-twin-b', label: usbCam.label }, { allowDefault: false });
    expect(r).toEqual({ deviceId: 'id-twin-b', match: 'exact', isFallback: false });
  });
});

describe('shouldSwitchBack', () => {
  const fallbackActive = {
    deviceId: laptopCam.deviceId,
    label: laptopCam.label,
    match: 'default' as const,
    isFallback: true,
    width: 1280,
    height: 720
  };
  const pref = { deviceId: usbCam.deviceId, label: usbCam.label };

  it('switches back once the chosen camera is plugged in again', () => {
    expect(shouldSwitchBack(fallbackActive, [laptopCam, usbCam], pref)).toBe(true);
    const moved = { deviceId: 'id-usb-port-2', label: usbCam.label };
    expect(shouldSwitchBack(fallbackActive, [laptopCam, moved], pref)).toBe(true);
  });

  it('stays on the fallback while the chosen camera is still missing', () => {
    expect(shouldSwitchBack(fallbackActive, [laptopCam], pref)).toBe(false);
  });

  it('does nothing when the camera in use is not a fallback', () => {
    expect(shouldSwitchBack({ ...fallbackActive, isFallback: false }, [laptopCam, usbCam], pref)).toBe(false);
    expect(shouldSwitchBack(null, [laptopCam, usbCam], pref)).toBe(false);
  });

  it('does nothing when the chosen camera is already the one streaming', () => {
    const same = { ...fallbackActive, deviceId: usbCam.deviceId };
    expect(shouldSwitchBack(same, [usbCam], pref)).toBe(false);
  });
});

describe('withTimeout', () => {
  it('resolves with the value when the promise settles in time', async () => {
    await expect(withTimeout(Promise.resolve(7), 1000, () => new Error('late'))).resolves.toBe(7);
  });

  it('passes the original rejection through', async () => {
    await expect(withTimeout(Promise.reject(new Error('boom')), 1000, () => new Error('late'))).rejects.toThrow('boom');
  });

  it('rejects with the timeout error when the promise hangs (getUserMedia stuck)', async () => {
    vi.useFakeTimers();
    try {
      const hung = new Promise<number>(() => undefined);
      const raced = withTimeout(hung, CAMERA_START_TIMEOUT_MS, () => new CameraTimeoutError());
      const check = expect(raced).rejects.toMatchObject({ name: 'TimeoutError' });
      await vi.advanceTimersByTimeAsync(CAMERA_START_TIMEOUT_MS);
      await check;
    } finally {
      vi.useRealTimers();
    }
  });

  it('a camera that never answers is treated like a busy camera (retried)', () => {
    expect(classifyCameraError(new CameraTimeoutError())).toBe('busy');
  });
});

describe('decideCaptureReadiness', () => {
  const healthy: CaptureReadinessInput = {
    trackState: 'live',
    trackMuted: false,
    videoWidth: 1920,
    boundToStream: true,
    frameAdvanced: true
  };

  it('allows the capture when the track is live, unmuted and frames advance', () => {
    expect(decideCaptureReadiness(healthy)).toEqual({ ok: true });
  });

  it('blocks when there is no stream', () => {
    expect(decideCaptureReadiness({ ...healthy, trackState: null })).toEqual({ ok: false, reason: 'no-stream' });
  });

  it('blocks a disconnected (ended) camera', () => {
    expect(decideCaptureReadiness({ ...healthy, trackState: 'ended' })).toEqual({ ok: false, reason: 'ended' });
  });

  it('blocks a muted camera (no frames arriving)', () => {
    expect(decideCaptureReadiness({ ...healthy, trackMuted: true })).toEqual({ ok: false, reason: 'muted' });
  });

  it('blocks when the preview is not showing this camera yet', () => {
    expect(decideCaptureReadiness({ ...healthy, videoWidth: 0 })).toEqual({ ok: false, reason: 'no-video' });
    expect(decideCaptureReadiness({ ...healthy, boundToStream: false })).toEqual({ ok: false, reason: 'no-video' });
  });

  it('blocks a frozen frame instead of saving it', () => {
    expect(decideCaptureReadiness({ ...healthy, frameAdvanced: false })).toEqual({ ok: false, reason: 'frozen' });
  });

  it('skips only the frozen check while the operator page is hidden', () => {
    expect(decideCaptureReadiness({ ...healthy, frameAdvanced: false, frameCheckAvailable: false })).toEqual({ ok: true });
    expect(decideCaptureReadiness({ ...healthy, trackMuted: true, frameCheckAvailable: false })).toEqual({
      ok: false,
      reason: 'muted'
    });
  });

  it('reports the most fundamental problem first', () => {
    expect(decideCaptureReadiness({ ...healthy, trackState: 'ended', trackMuted: true, frameAdvanced: false })).toEqual({
      ok: false,
      reason: 'ended'
    });
  });
});

describe('describeCaptureBlock / describeSignalLoss', () => {
  it('gives a Spanish message and an action for every reason', () => {
    for (const reason of ['no-stream', 'not-live', 'ended', 'muted', 'no-video', 'frozen'] as const) {
      const info = describeCaptureBlock(reason);
      expect(info.userMessage.length).toBeGreaterThan(5);
      expect(info.action.length).toBeGreaterThan(5);
    }
    expect(describeCaptureBlock('frozen').userMessage).toMatch(/congelada/);
    for (const kind of ['ended', 'muted', 'stalled', 'gone'] as const) {
      expect(describeSignalLoss(kind).action).toMatch(/Reconectar cámara/);
    }
  });
});

describe('reconnect policy', () => {
  it('backs off exponentially up to a cap', () => {
    expect(reconnectDelayMs(0)).toBe(RECONNECT_BASE_MS);
    expect(reconnectDelayMs(1)).toBe(RECONNECT_BASE_MS * 2);
    expect(reconnectDelayMs(2)).toBe(RECONNECT_BASE_MS * 4);
    expect(reconnectDelayMs(50)).toBe(RECONNECT_MAX_MS);
    expect(reconnectDelayMs(-3)).toBe(RECONNECT_BASE_MS);
  });

  it('classifies getUserMedia errors by name', () => {
    expect(classifyCameraError({ name: 'NotFoundError' })).toBe('not-found');
    expect(classifyCameraError({ name: 'OverconstrainedError' })).toBe('not-found');
    expect(classifyCameraError({ name: 'NotReadableError' })).toBe('busy');
    expect(classifyCameraError({ name: 'AbortError' })).toBe('busy');
    expect(classifyCameraError({ name: 'NotAllowedError' })).toBe('denied');
    expect(classifyCameraError({ name: 'SecurityError' })).toBe('denied');
    expect(classifyCameraError(new Error('x'))).toBe('other');
    expect(classifyCameraError(null)).toBe('other');
  });

  it('keeps retrying everything except a denied permission', () => {
    expect(shouldAutoRetry('not-found')).toBe(true);
    expect(shouldAutoRetry('busy')).toBe(true);
    expect(shouldAutoRetry('other')).toBe(true);
    expect(shouldAutoRetry('denied')).toBe(false);
  });

  it('shows "reconnecting" for the first retries after a live camera dropped', () => {
    expect(statusAfterFailure('not-found', { wasLive: true, attempts: 0 })).toBe('reconnecting');
    expect(statusAfterFailure('busy', { wasLive: true, attempts: RECONNECT_GRACE_ATTEMPTS - 1 })).toBe('reconnecting');
  });

  it('then reports disconnected (device gone) or error (other causes)', () => {
    expect(statusAfterFailure('not-found', { wasLive: true, attempts: RECONNECT_GRACE_ATTEMPTS })).toBe('disconnected');
    expect(statusAfterFailure('busy', { wasLive: true, attempts: RECONNECT_GRACE_ATTEMPTS })).toBe('error');
    expect(statusAfterFailure('not-found', { wasLive: false, attempts: 0 })).toBe('disconnected');
    expect(statusAfterFailure('other', { wasLive: false, attempts: 0 })).toBe('error');
  });

  it('a denied permission is an error right away', () => {
    expect(statusAfterFailure('denied', { wasLive: true, attempts: 0 })).toBe('error');
  });
});

describe('createStallDetector', () => {
  it('flags a stall only after the signature stops changing for the timeout', () => {
    const detector = createStallDetector(5000);
    const el = {};
    expect(detector.observe(el, '0.1|3', 0)).toBe(false);
    expect(detector.observe(el, '0.2|6', 1000)).toBe(false);
    expect(detector.observe(el, '0.2|6', 5900)).toBe(false);
    expect(detector.observe(el, '0.2|6', 6000)).toBe(true);
  });

  it('restarts the grace period for a new element or after reset', () => {
    const detector = createStallDetector(5000);
    const first = {};
    const second = {};
    detector.observe(first, 'a', 0);
    expect(detector.observe(second, 'a', 9000)).toBe(false);
    expect(detector.observe(second, 'a', 13999)).toBe(false);
    detector.reset();
    expect(detector.observe(second, 'a', 20000)).toBe(false);
    expect(detector.observe(second, 'a', 25000)).toBe(true);
  });
});

describe('describeActiveCamera', () => {
  it('names the camera in use with its real resolution', () => {
    const d = describeActiveCamera(
      { deviceId: 'x', label: 'HD Pro Webcam C920 (046d:082d)', match: 'exact', isFallback: false, width: 1920, height: 1080 },
      null
    );
    expect(d.text).toBe('HD Pro Webcam C920 (046d:082d) · 1920×1080');
    expect(d.warning).toBeNull();
  });

  it('warns when another camera replaced the chosen one', () => {
    const d = describeActiveCamera(
      { deviceId: 'y', label: 'Integrated Camera', match: 'default', isFallback: true, width: 1280, height: 720 },
      'HD Pro Webcam C920'
    );
    expect(d.warning).toMatch(/No se encontró «HD Pro Webcam C920»/);
    expect(d.warning).toMatch(/Integrated Camera/);
  });

  it('warns about a low capture resolution', () => {
    const d = describeActiveCamera(
      { deviceId: 'z', label: 'USB Cam', match: 'exact', isFallback: false, width: 640, height: 480 },
      null
    );
    expect(d.warning).toMatch(/640×480/);
  });
});
