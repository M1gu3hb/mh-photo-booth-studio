import { useCallback, useEffect, useRef, useState } from 'react';
import type { CameraConfig } from '@shared/types/camera';
import { createAdapter } from '@renderer/lib/camera/createAdapter';
import {
  CameraCaptureError,
  describeCameraError,
  listVideoInputs,
  type CameraAdapter,
  type CameraErrorInfo,
  type CameraHealthEvent,
  type CaptureResult
} from '@renderer/lib/camera/types';
import {
  CAMERA_START_TIMEOUT_MS,
  CameraTimeoutError,
  MUTE_GRACE_MS,
  STALL_TIMEOUT_MS,
  classifyCameraError,
  createStallDetector,
  describeCaptureBlock,
  describeSignalLoss,
  reconnectDelayMs,
  shouldAutoRetry,
  shouldSwitchBack,
  statusAfterFailure,
  withTimeout,
  type ActiveCameraInfo,
  type CameraStatus
} from '@renderer/lib/camera/health';
import { frameSignature } from '@renderer/lib/camera/frameProbe';
import { takePin, type PendingPin } from '@renderer/lib/camera/restartPin';

export type { CameraStatus };

/** Pin a specific device (dual mode / Videos), overriding the global camera setting. */
export interface CameraOverride {
  deviceId: string | null;
  label?: string | null;
}

export interface UseCameraOptions {
  /** Save a camera found by its label (new USB port) as the configured device. Default true. */
  persistDeviceFix?: boolean;
  /**
   * A missing chosen camera may be replaced by the system default (with a
   * visible warning). False for a window that must mirror one exact device. Default true.
   */
  allowDefaultFallback?: boolean;
  /**
   * While true (setup, not recording), a camera running as a fallback switches
   * back by itself when the chosen one is plugged in again. Default false.
   */
  canSwitchBack?: boolean;
  /** Ideal frame rate: Videos asks for 30; photos leave it free (full resolution). */
  idealFrameRate?: number;
}

export interface RestartOptions {
  /**
   * Reopen ONLY the camera that was streaming (mid-session «Reconectar cámara»),
   * never the default one: the rest of the guest's strip stays on the same camera.
   */
  sameCamera?: boolean;
}

export interface UseCamera {
  status: CameraStatus;
  isLive: boolean;
  /** Live status read at call time (async flows outlive the render that started them). */
  isLiveNow: () => boolean;
  error: CameraErrorInfo | null;
  isMock: boolean;
  config: CameraConfig | null;
  /** Camera actually streaming (label, real resolution, fallback flag). */
  device: ActiveCameraInfo | null;
  /** Last camera that streamed (kept while it reconnects or restarts). */
  lastDevice: ActiveCameraInfo | null;
  /** Callback ref for the preview <video>; rebinds the stream on each mount. */
  setVideo: (el: HTMLVideoElement | null) => void;
  /**
   * Manual «Reconectar cámara». Default: reopens from the saved preference
   * (id → label → default). `{ sameCamera: true }`: only the camera in use.
   */
  restart: (options?: RestartOptions) => void;
  /** Throws CameraCaptureError (Spanish message) instead of saving a dead/frozen frame. */
  capture: (rotation?: number, zoom?: number, mirror?: boolean) => Promise<CaptureResult>;
}

const WATCHDOG_INTERVAL_MS = 1000;

type LossKind = Exclude<CameraHealthEvent, 'unmuted'> | 'stalled';

interface AdapterPrefs {
  allowDefault: boolean;
  canSwitchBack: boolean;
  idealFrameRate: number | null;
}

/**
 * Loads the persisted camera config and manages the adapter lifecycle while
 * `active`. Watches the track (ended / mute / unmute), device changes and frame
 * progress; a lost camera is reopened automatically with backoff (GAP3-02 /
 * REN-06). A callback ref rebinds the live stream whenever the preview <video>
 * mounts. Errors surface via state rather than throwing into the UI.
 */
export function useCamera(
  active: boolean,
  override?: CameraOverride | null,
  options: UseCameraOptions = {}
): UseCamera {
  const [config, setConfig] = useState<CameraConfig | null>(null);
  const [status, setStatus] = useState<CameraStatus>('idle');
  const [error, setError] = useState<CameraErrorInfo | null>(null);
  const [device, setDevice] = useState<ActiveCameraInfo | null>(null);
  const [lastDevice, setLastDevice] = useState<ActiveCameraInfo | null>(null);
  const [attempt, setAttempt] = useState(0);
  const statusRef = useRef<CameraStatus>('idle');
  const videoElRef = useRef<HTMLVideoElement | null>(null);
  const adapterRef = useRef<CameraAdapter | null>(null);
  const reportLossRef = useRef<(kind: LossKind) => void>(() => undefined);
  const switchBackRef = useRef<() => void>(() => undefined);
  const persistFixRef = useRef(false);
  const prefsRef = useRef<AdapterPrefs>({ allowDefault: true, canSwitchBack: false, idealFrameRate: null });
  const lastLiveRef = useRef<ActiveCameraInfo | null>(null);
  const pinRef = useRef<PendingPin | null>(null);

  const applyStatus = useCallback((next: CameraStatus) => {
    statusRef.current = next;
    setStatus(next);
  }, []);

  const bindStream = useCallback(() => {
    const el = videoElRef.current;
    const stream = adapterRef.current?.getStream() ?? null;
    if (el && stream && el.srcObject !== stream) {
      el.srcObject = stream;
      void el.play().catch(() => undefined);
    }
  }, []);

  const setVideo = useCallback(
    (el: HTMLVideoElement | null) => {
      videoElRef.current = el;
      bindStream();
    },
    [bindStream]
  );

  // A pinned device (dual mode) skips the global setting; identity by deviceId
  // so passing a fresh override object each render does not restart the stream.
  const overrideActive = override != null;
  const overrideDeviceId = override?.deviceId ?? null;
  // The label only helps to find the device again: a label arriving later (device
  // list loaded) must not restart a stream that already works.
  const overrideLabelRef = useRef<string | null>(override?.label ?? null);
  const persistDeviceFix = options.persistDeviceFix !== false && !overrideActive;
  const canSwitchBack = options.canSwitchBack === true;
  useEffect(() => {
    persistFixRef.current = persistDeviceFix;
    overrideLabelRef.current = override?.label ?? null;
    prefsRef.current = {
      allowDefault: options.allowDefaultFallback !== false,
      canSwitchBack,
      idealFrameRate: options.idealFrameRate ?? null
    };
  });

  useEffect(() => {
    if (!active) return;
    if (overrideActive) {
      setConfig({ kind: 'webcam', deviceId: overrideDeviceId, label: overrideLabelRef.current });
      return;
    }
    let on = true;
    void window.photoBooth.camera.getConfig().then((r) => {
      if (!on) return;
      setConfig(r.ok ? r.data : { kind: 'webcam', deviceId: null, label: null });
    });
    return () => {
      on = false;
    };
  }, [active, attempt, overrideActive, overrideDeviceId]);

  useEffect(() => {
    if (!active) {
      applyStatus('idle');
      setDevice(null);
      return;
    }
    if (!config) return;
    const prefs = prefsRef.current;
    const adapter = createAdapter(config, {
      allowDefault: prefs.allowDefault,
      idealFrameRate: prefs.idealFrameRate,
      pinned: takePin(pinRef, config)
    });
    adapterRef.current = adapter;
    const chosen = { deviceId: config.deviceId, label: config.label };
    setDevice(null);
    setError(null);
    let disposed = false;
    let connecting = false;
    let wasLive = false;
    let attempts = 0;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let muteTimer: ReturnType<typeof setTimeout> | null = null;
    const stall = createStallDetector(STALL_TIMEOUT_MS);

    const clearMuteTimer = () => {
      if (muteTimer) clearTimeout(muteTimer);
      muteTimer = null;
    };
    const clearRetryTimer = () => {
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
    };
    const scheduleRetry = (delayMs: number) => {
      if (disposed || retryTimer) return;
      retryTimer = setTimeout(() => {
        retryTimer = null;
        void connect();
      }, delayMs);
    };

    const markLive = () => {
      wasLive = true;
      attempts = 0;
      stall.reset();
      applyStatus('live');
      setError(null);
      const info = adapter.getActiveDevice();
      setDevice(info);
      if (info && adapter.kind === 'webcam') {
        lastLiveRef.current = info;
        setLastDevice(info);
      }
      bindStream();
      // Same camera on a new USB port: remember its new id (GAP3-03). Never a
      // fallback camera: the operator's choice stays saved.
      if (info?.match === 'label' && info.deviceId && !info.isFallback && persistFixRef.current) {
        void window.photoBooth.camera.setConfig({ kind: 'webcam', deviceId: info.deviceId, label: info.label });
      }
    };

    async function connect(): Promise<void> {
      if (disposed || connecting) return;
      clearRetryTimer();
      clearMuteTimer();
      connecting = true;
      if (!wasLive && attempts === 0) applyStatus('starting');
      try {
        // A driver that never answers must not leave «Iniciando…» forever.
        await withTimeout(adapter.start(), CAMERA_START_TIMEOUT_MS, () => new CameraTimeoutError());
        connecting = false;
        if (disposed) {
          adapter.stop();
          return;
        }
        markLive();
      } catch (err) {
        connecting = false;
        if (disposed) return;
        // Drop the hung attempt: a stream arriving late is stopped, not shown.
        if (err instanceof CameraTimeoutError) adapter.stop();
        const kind = classifyCameraError(err);
        const next = statusAfterFailure(kind, { wasLive, attempts });
        const delay = reconnectDelayMs(attempts);
        attempts += 1;
        applyStatus(next);
        setError(
          wasLive && kind === 'not-found'
            ? describeSignalLoss(next === 'reconnecting' ? 'ended' : 'gone')
            : describeCameraError(err)
        );
        if (shouldAutoRetry(kind)) scheduleRetry(delay);
      }
    }

    const reportLoss = (kind: LossKind) => {
      if (disposed || adapter.kind !== 'webcam') return;
      const current = statusRef.current;
      if (kind === 'muted') {
        if (current !== 'live') return;
        applyStatus('reconnecting');
        setError(describeSignalLoss('muted'));
        // Brief mutes recover on 'unmute'; a long one reopens the camera.
        if (!muteTimer) {
          muteTimer = setTimeout(() => {
            muteTimer = null;
            void connect();
          }, MUTE_GRACE_MS);
        }
        return;
      }
      if (current === 'live' || current === 'reconnecting') {
        applyStatus('reconnecting');
        setError(describeSignalLoss(kind));
      }
      clearMuteTimer();
      scheduleRetry(reconnectDelayMs(0));
    };
    reportLossRef.current = reportLoss;

    const onHealth = (event: CameraHealthEvent) => {
      if (disposed) return;
      if (event !== 'unmuted') {
        reportLoss(event);
        return;
      }
      clearMuteTimer();
      if (statusRef.current === 'reconnecting' && !retryTimer && !connecting) {
        stall.reset();
        applyStatus('live');
        setError(null);
      }
    };

    // Running on a fallback camera: go back to the chosen one once it is plugged
    // in again, but only where the caller allows it (setup / not recording).
    const trySwitchBack = () => {
      if (disposed || adapter.kind !== 'webcam' || statusRef.current !== 'live') return;
      if (!prefsRef.current.canSwitchBack || !adapter.getActiveDevice()?.isFallback) return;
      void listVideoInputs()
        .then((list) => {
          if (disposed || !prefsRef.current.canSwitchBack) return;
          const devices = list.map((d) => ({ deviceId: d.deviceId, label: d.label }));
          if (shouldSwitchBack(adapter.getActiveDevice(), devices, chosen)) {
            pinRef.current = null;
            setAttempt((a) => a + 1);
          }
        })
        .catch(() => undefined);
    };
    switchBackRef.current = trySwitchBack;

    // A camera plugged back in (or a new one) → retry right away.
    const onDeviceChange = () => {
      if (disposed || adapter.kind !== 'webcam') return;
      if (statusRef.current === 'live') {
        trySwitchBack();
        return;
      }
      if (statusRef.current === 'starting') return;
      clearRetryTimer();
      void connect();
    };

    // Frozen-frame watchdog: a live track whose preview stops advancing.
    const watchdog = setInterval(() => {
      if (disposed || adapter.kind !== 'webcam' || statusRef.current !== 'live') return;
      const el = videoElRef.current;
      if (!el || document.hidden || el.srcObject !== adapter.getStream()) {
        stall.reset();
        bindStream();
        return;
      }
      if (el.paused) void el.play().catch(() => undefined);
      if (stall.observe(el, frameSignature(el), performance.now())) {
        stall.reset();
        reportLoss('stalled');
      }
    }, WATCHDOG_INTERVAL_MS);

    const unsubscribe = adapter.onHealthChange(onHealth);
    const media = navigator.mediaDevices;
    media?.addEventListener?.('devicechange', onDeviceChange);
    void connect();

    return () => {
      disposed = true;
      clearRetryTimer();
      clearMuteTimer();
      clearInterval(watchdog);
      unsubscribe();
      media?.removeEventListener?.('devicechange', onDeviceChange);
      reportLossRef.current = () => undefined;
      switchBackRef.current = () => undefined;
      adapter.stop();
      if (adapterRef.current === adapter) adapterRef.current = null;
      if (videoElRef.current) videoElRef.current.srcObject = null;
    };
  }, [active, config, applyStatus, bindStream]);

  // Back in setup (or recording ended): the chosen camera may have been plugged
  // in meanwhile, while switching was not allowed.
  useEffect(() => {
    if (canSwitchBack) switchBackRef.current();
  }, [canSwitchBack]);

  const capture = useCallback(
    async (rotation = 0, zoom = 1, mirror = false): Promise<CaptureResult> => {
      const adapter = adapterRef.current;
      if (!adapter || statusRef.current !== 'live') {
        throw new CameraCaptureError('not-live', describeCaptureBlock('not-live'));
      }
      try {
        return await adapter.capture(videoElRef.current, rotation, zoom, mirror);
      } catch (err) {
        // The capture noticed the problem first: start reconnecting right away.
        if (err instanceof CameraCaptureError) {
          if (err.reason === 'ended') reportLossRef.current('ended');
          else if (err.reason === 'muted') reportLossRef.current('muted');
          else if (err.reason === 'frozen') reportLossRef.current('stalled');
        }
        throw err;
      }
    },
    []
  );

  const restart = useCallback((opts?: RestartOptions) => {
    // Called straight from onClick too (a MouseEvent): only an explicit true pins.
    const pinned = opts?.sameCamera === true ? lastLiveRef.current : null;
    pinRef.current = pinned ? { device: pinned, config: null } : null;
    setAttempt((a) => a + 1);
  }, []);
  const isLiveNow = useCallback(() => statusRef.current === 'live', []);

  return {
    status,
    isLive: status === 'live',
    isLiveNow,
    error,
    isMock: config?.kind === 'mock',
    config,
    device,
    lastDevice,
    setVideo,
    restart,
    capture
  };
}
