import { useCallback, useEffect, useState } from 'react';
import { Icon } from '@renderer/components/ui';
import { useCamera } from '@renderer/hooks/useCamera';
import { useRotatedVideoStyle } from '@renderer/hooks/useRotatedVideoStyle';
import { normalizeRotation, normalizeZoom } from '@renderer/lib/camera/rotation';
import { useBranding } from '@renderer/theme/ThemeProvider';
import { useEvents } from '@renderer/state/EventsProvider';
import { publicPrintMessage } from '@shared/lib/livePrint';
import {
  GUEST_FINALIZE_GRACE_MS,
  canGuestFinalize,
  publicPublishMessage
} from '@shared/lib/livePublish';
import { useSlowUpload } from '@renderer/hooks/useSlowUpload';
import type { LiveSessionState } from '@shared/types/live';
import type { CameraStatus } from '@renderer/lib/camera/health';
import type { CameraErrorInfo } from '@renderer/lib/camera/types';
import './publicview.css';

interface CameraNoticeProps {
  status: CameraStatus;
  error: CameraErrorInfo | null;
  onRetry: () => void;
}

/**
 * Guest-friendly notice while the public camera is not live (GAP4-01 / REN-08):
 * never a silent black screen. The hook keeps retrying with backoff; the button
 * forces a fresh attempt and never starts a session (stopPropagation).
 */
function PublicCameraNotice({ status, error, onRetry }: CameraNoticeProps) {
  // 'idle' = config still loading when the window opens: not a failure.
  const preparing = status === 'idle' || status === 'starting';
  const busy = preparing || status === 'reconnecting';
  const title = preparing ? 'Preparando la cámara…' : busy ? 'Reconectando la cámara…' : 'Estamos ajustando la cámara';
  return (
    // A guest tapping the notice must not start a session behind it.
    <div className="pb-public__camnotice" role="status" aria-live="polite" onClick={(e) => e.stopPropagation()}>
      <Icon name="camera" size={56} />
      <strong>{title}</strong>
      <span>{busy ? 'Un momento, por favor.' : 'En un momento volvemos. ¡Gracias por la paciencia!'}</span>
      {!busy && error && <small className="pb-public__camdetail">{error.userMessage}</small>}
      {!busy && (
        <button
          type="button"
          className="pb-public__btn pb-public__btn--ghost"
          onClick={(e) => {
            e.stopPropagation();
            onRetry();
          }}
        >
          <Icon name="retry" size={26} /> Reintentar
        </button>
      )}
    </div>
  );
}

/**
 * Guest-facing display (Fase 14/15), shown on the second monitor. No admin
 * controls. Mirrors the operator's live session (countdown / flash / final),
 * shows a framing guide matching the current photo's template slot, and — in
 * automatic mode — lets guests start and print by tapping the screen or using a
 * button box (Enter / Space / P keys).
 */
export function PublicViewScreen() {
  const branding = useBranding();
  const { activeEvent } = useEvents();
  const [state, setState] = useState<LiveSessionState | null>(null);
  // Mirror the operator's photo-session camera: the operator broadcasts the
  // device it is REALLY using (after any fallback), so this opens exactly that
  // one and never another camera. Before the operator is live it broadcasts its
  // pinned device (dual mode) or null → the global camera config. Both windows
  // share the physical device (Chromium opens it once for the whole app and fans
  // the frames out), so this window cannot lock the operator out. Only the
  // operator saves a re-found device id, never this guest-facing window.
  const mirroredId = state?.cameraDeviceId ?? null;
  const camera = useCamera(true, mirroredId ? { deviceId: mirroredId } : null, {
    persistDeviceFix: false,
    allowDefaultFallback: !mirroredId
  });
  const [photoAspects, setPhotoAspects] = useState<number[]>([]);
  // Camera frame aspect (w/h) and screen aspect — used to place the framing
  // guide EXACTLY over the region the photo will keep.
  const [frameAspect, setFrameAspect] = useState(0);
  const [stageAspect, setStageAspect] = useState(() =>
    typeof window !== 'undefined' && window.innerHeight > 0
      ? window.innerWidth / window.innerHeight
      : 1.6
  );

  // Mirror the operator's camera config so the guest sees EXACTLY what the operator
  // frames in Sesión: same rotation + zoom + mirror AND the same object-fit ('cover'
  // for rot 0 → fills the screen, cropped + zoomed, no surrounding dead space).
  const pubRotation = normalizeRotation(state?.rotation ?? 0);
  const pubZoom = normalizeZoom(state?.zoom ?? 1);
  const pubMirror = state?.mirrored ?? false;
  const { wrapRef, style: videoStyle } = useRotatedVideoStyle(pubRotation, pubMirror, pubZoom);

  useEffect(() => window.photoBooth.live.onState(setState), []);

  useEffect(() => {
    const onResize = () => setStageAspect(window.innerWidth / Math.max(1, window.innerHeight));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Load the active event template's photo-slot aspect ratios (same order the
  // composition uses) so the framing guide matches each photo's real footprint.
  useEffect(() => {
    const templateId = activeEvent?.templateId;
    if (!templateId) {
      setPhotoAspects([]);
      return;
    }
    let on = true;
    void window.photoBooth.templates.get(templateId).then((r) => {
      if (!on || !r.ok) return;
      const aspects = r.data.slots
        .filter((s) => s.slotType === 'photo')
        .sort((a, b) => a.slotKey.localeCompare(b.slotKey, undefined, { numeric: true }))
        .map((s) => (s.height > 0 ? s.width / s.height : 1));
      setPhotoAspects(aspects);
    });
    return () => {
      on = false;
    };
  }, [activeEvent?.templateId]);

  const phase = state?.phase ?? 'idle';
  const auto = state?.autoMode ?? false;
  const photoCount = state?.photoCount ?? 0;

  const sendCommand = useCallback((command: 'start' | 'print' | 'finalize') => {
    void window.photoBooth.live.sendCommand(command);
  }, []);

  const qrOnly = Boolean(state?.qrInsteadOfPrint);
  // Older senders do not broadcast it: treat as not printed yet.
  const printStatus = state?.printStatus ?? 'idle';
  // Each session prints at most once from here (the operator can reprint).
  const canPrint = auto && phase === 'review' && !qrOnly && printStatus === 'idle';
  const printNote = phase === 'review' ? publicPrintMessage(printStatus) : null;
  // Older senders do not broadcast it: treat as nothing pending.
  const publishStatus = state?.publishStatus ?? 'idle';
  const slowUpload = useSlowUpload(phase === 'review' ? publishStatus : 'idle');
  const publishNote = phase === 'review' ? publicPublishMessage(publishStatus, qrOnly, slowUpload) : null;
  // QR mode: "Siguiente" once the QR is on screen, the upload failed, or the
  // upload outlasted the short grace period (a hanging Wi-Fi never traps guests).
  const canNext =
    auto &&
    phase === 'review' &&
    qrOnly &&
    canGuestFinalize(qrOnly, publishStatus, slowUpload ? GUEST_FINALIZE_GRACE_MS : 0);

  const isLive = phase === 'idle' || phase === 'countdown' || phase === 'capturing' || phase === 'flash';
  // Only over the live stage: review/composing keep their own centered screens.
  const showCameraNotice = isLive && !camera.isMock && !camera.isLive;

  // Tap anywhere starts a session (idle). It NEVER prints and NEVER ends the QR
  // screen — touching the QR to scan it must not reset it (REN-09); "Siguiente"
  // needs its own button or the button box key. No session starts while guests
  // cannot see themselves (camera notice up).
  const canStart = auto && phase === 'idle' && !showCameraNotice;
  const backgroundTap = useCallback(() => {
    if (canStart) sendCommand('start');
  }, [canStart, sendCommand]);

  // Button box / touchscreen: Enter or Space = primary action (start, print once
  // in review, or Siguiente in QR mode), P = print. A held key never fires again.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (canPrint) sendCommand('print');
        else if (canNext) sendCommand('finalize');
        else backgroundTap();
      } else if (e.key.toLowerCase() === 'p' && canPrint) {
        sendCommand('print');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [backgroundTap, canNext, canPrint, sendCommand]);

  const cameraNode = camera.isMock ? (
    <div className="pb-public__mock">
      <Icon name="camera" size={64} />
      <span>Cámara simulada</span>
    </div>
  ) : (
    <div ref={wrapRef} className="pb-public__videowrap">
      <video
        ref={camera.setVideo}
        className="pb-public__video"
        // Rotation + zoom + mirror applied here so the public view matches the
        // operator's framing and the captured photo (Fase B fix).
        style={videoStyle}
        autoPlay
        muted
        playsInline
        onLoadedMetadata={(e) =>
          setFrameAspect(e.currentTarget.videoWidth / Math.max(1, e.currentTarget.videoHeight))
        }
      />
    </div>
  );

  const showCountdown = phase === 'countdown' && state?.countdown != null && state.countdown > 0;
  const showReady = phase === 'flash';

  // Framing guide sized to the EXACT region the photo keeps: the capture uses the
  // full camera frame and the composition fits it into the slot with 'cover', so
  // the kept region is the centered crop of the frame at the slot's aspect. We
  // then map that onto the on-screen frame (shown 'contain') as % of the screen.
  const slotAspect = isLive ? (photoAspects[state?.photoIndex ?? 0] ?? photoAspects[0] ?? null) : null;
  let guideStyle: { width: string; height: string } | null = null;
  if (slotAspect && !camera.isMock && camera.isLive && frameAspect > 0) {
    // Map the slot's kept region onto the on-screen video. Zoom does NOT enter:
    // CSS scale(z) magnifies the shown frame by z while the capture keeps only the
    // central 1/z — the two cancel, so the kept region (as a fraction of the screen)
    // is zoom-independent. The public video uses the SAME object-fit as the operator
    // preview: 'cover' for rot 0, 'contain' for 90/180/270 (see useRotatedVideoStyle).
    const swap = pubRotation === 90 || pubRotation === 270;
    const tf = swap ? 1 / frameAspect : frameAspect; // rotated frame aspect
    const sl = slotAspect;
    const sa = stageAspect;
    // The slot cover-crops the rotated frame (composeSession uses cover): kept fraction.
    const slotW = sl <= tf ? sl / tf : 1;
    const slotH = sl <= tf ? 1 : tf / sl;
    let gw: number;
    let gh: number;
    if (pubRotation === 0) {
      // Display also cover-crops the frame to the stage; guide = slot-crop / display-crop.
      const dispW = sa >= tf ? 1 : sa / tf;
      const dispH = sa >= tf ? tf / sa : 1;
      gw = Math.min(1, slotW / dispW);
      gh = Math.min(1, slotH / dispH);
    } else {
      // Display 'contain's the whole frame (letterboxed); guide = slot-crop × frame-box.
      const frameW = sa >= tf ? tf / sa : 1;
      const frameH = sa >= tf ? 1 : sa / tf;
      gw = slotW * frameW;
      gh = slotH * frameH;
    }
    guideStyle = {
      width: `${(gw * 100).toFixed(3)}%`,
      height: `${(gh * 100).toFixed(3)}%`
    };
  }

  return (
    <div
      className="pb-public"
      role="button"
      tabIndex={0}
      onClick={backgroundTap}
      onKeyDown={() => undefined}
    >
      <div className="pb-public__stage">
        {/* The final image is NEVER shown publicly — guests see it printed or by
            scanning the QR. The stage always keeps the live camera. */}
        {cameraNode}

        {showCameraNotice && (
          <PublicCameraNotice status={camera.status} error={camera.error} onRetry={camera.restart} />
        )}

        {/* Imaginary framing guide: no border — just a subtle dim over everything
            outside the exact region the photo will keep. */}
        {guideStyle && <div className="pb-public__guide" style={guideStyle} aria-hidden />}

        {showCountdown && (
          <div className="pb-public__countdown" key={state?.countdown} aria-live="assertive">
            {state?.countdown}
          </div>
        )}

        {showReady && <div className="pb-public__ready">¡Listo!</div>}

        {phase === 'composing' && <div className="pb-public__composing">Preparando tu foto…</div>}

        {/* Review: centered QR screen (both modes) — QR + folio only, no photo. */}
        {phase === 'review' &&
          (state?.qrDataUrl || state?.folio ? (
            <div className="pb-public__qrscreen">
              <h2>¡Escanea tu foto!</h2>
              {state.qrDataUrl ? (
                <img src={state.qrDataUrl} alt="QR para descargar tu foto" />
              ) : (
                <p className="pb-public__hint">Preparando tu código…</p>
              )}
              {state.folio && <p className="pb-public__qrfolio">Folio: {state.folio}</p>}
              <p className="pb-public__qrhint">Guarda tu folio para descargarla después.</p>
            </div>
          ) : publishNote ? (
            <div className="pb-public__composing" aria-live="polite">
              {publishNote}
            </div>
          ) : (
            <div className="pb-public__ready">¡Tu foto está lista!</div>
          ))}

        {phase === 'flash' && <div className="pb-public__flash" aria-hidden />}
      </div>

      {/* Decorative brass frame around the whole screen. */}
      <div className="pb-public__frame" aria-hidden />

      <header className="pb-public__top">
        <strong>{branding.venueName}</strong>
        {photoCount > 0 && <span className="pb-public__count">{photoCount} fotos por sesión</span>}
      </header>

      <footer className="pb-public__cta">
        {phase === 'idle' &&
          (auto ? (
            canStart && (
              <button
                type="button"
                className="pb-public__btn pb-public__btn--pulse"
                onClick={(e) => {
                  e.stopPropagation();
                  sendCommand('start');
                }}
              >
                <Icon name="camera" size={30} /> Toca para empezar
              </button>
            )
          ) : (
            <span className="pb-public__hint">¡Prepárate! El operador iniciará la sesión.</span>
          ))}

        {phase === 'review' &&
          (auto ? (
            qrOnly ? (
              canNext ? (
                <button
                  type="button"
                  className="pb-public__btn pb-public__btn--pulse"
                  onClick={(e) => {
                    e.stopPropagation();
                    sendCommand('finalize');
                  }}
                >
                  <Icon name="next" size={28} /> Siguiente
                </button>
              ) : (
                <span className="pb-public__hint" aria-live="polite">
                  Espera tu código QR…
                </span>
              )
            ) : (
              <div className="pb-public__btnrow">
                {canPrint ? (
                  <button
                    type="button"
                    className="pb-public__btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      sendCommand('print');
                    }}
                  >
                    <Icon name="print" size={26} /> Imprimir
                  </button>
                ) : (
                  printNote && (
                    <span className="pb-public__hint" aria-live="polite">
                      {printNote}
                    </span>
                  )
                )}
                <button
                  type="button"
                  className="pb-public__btn pb-public__btn--ghost"
                  onClick={(e) => {
                    e.stopPropagation();
                    sendCommand('finalize');
                  }}
                >
                  <Icon name="check" size={26} /> Nueva sesión
                </button>
              </div>
            )
          ) : (
            <span className="pb-public__hint" aria-live="polite">
              {printNote ?? '¡Tu foto está lista!'}
            </span>
          ))}
      </footer>
    </div>
  );
}
