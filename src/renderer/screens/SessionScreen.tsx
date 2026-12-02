import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import {
  Card,
  Button,
  PrimaryButton,
  EmptyState,
  ErrorState,
  CameraPreview,
  CountdownDisplay,
  PoseCard,
  TemplatePreview,
  Toggle,
  Icon,
  useToast
} from '@renderer/components/ui';
import type { LiveCommand } from '@shared/types/live';
import { useEvents } from '@renderer/state/EventsProvider';
import { useCamera, type CameraOverride } from '@renderer/hooks/useCamera';
import { useRotatedVideoStyle } from '@renderer/hooks/useRotatedVideoStyle';
import { usePhotoCameraFraming } from '@renderer/hooks/usePhotoCameraFraming';
import { playBeep, playShutter } from '@renderer/lib/sound';
import { composeSession, CompositionError } from '@renderer/lib/composition/composeSession';
import { useLivePrint, type PrintSource } from '@renderer/hooks/useLivePrint';
import { useSessionPublish } from '@renderer/hooks/useSessionPublish';
import { useLiveStatePublisher } from '@renderer/hooks/useLiveStatePublisher';
import { sendRemoteNotice, useRemoteCommands, useRemoteProblemNotice } from '@renderer/hooks/useRemoteCommands';
import { photoCommandContext, printNotice, type RemoteCommandHandler } from '@renderer/lib/remote/remoteCommands';
import { decidePhotoCommand } from '@shared/remote/decide';
import { createRunGuard } from '@renderer/lib/runGuard';
import { buildLiveState, type SessionMode } from '@shared/lib/liveState';
import { ReviewActions } from '@renderer/components/session/ReviewActions';
import { RepeatSessionDialog } from '@renderer/components/session/RepeatSessionDialog';
import { CameraControls } from '@renderer/components/session/CameraControls';
import {
  CameraDeviceInfo,
  CameraProblem,
  CameraSignalOverlay,
  CameraStatusBadge,
  ReconnectCameraButton
} from '@renderer/components/camera/CameraHealth';
import { ReviewWebPanel } from '@renderer/components/session/ReviewWebPanel';
import { eventTypeLabel } from '@shared/constants/eventTypes';
import { formatEventDateLong } from '@shared/lib/eventDate';
import { canGuestFinalize, qrAutoResetDelayMs } from '@shared/lib/livePublish';
import type { SessionStartResult } from '@shared/types/session';
import { describeCaptureFailure, type CameraErrorInfo } from '@renderer/lib/camera/types';
import { describeCaptureBlock } from '@renderer/lib/camera/health';
import './session.css';

type Mode = SessionMode;
interface Problem {
  userMessage: string;
  action: string;
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface SessionScreenProps {
  /** Rendered inside the dual-mode grid (compact, no page chrome). */
  embedded?: boolean;
  /** Pin the photo camera to a specific device (dual mode). */
  cameraOverride?: CameraOverride | null;
}

export function SessionScreen({ embedded = false, cameraOverride = null }: SessionScreenProps = {}) {
  const navigate = useNavigate();
  const inEventMode = useLocation().pathname.startsWith('/evento');
  const { activeEvent } = useEvents();
  const { notify } = useToast();
  const ready = Boolean(activeEvent && activeEvent.templateId);
  const [mode, setMode] = useState<Mode>('setup');
  // A fallback camera goes back to the chosen one only between guests (setup).
  const camera = useCamera(ready, cameraOverride, { canSwitchBack: mode === 'setup' });
  const cameraReady = camera.isLive;
  // Mid-session «Reconectar cámara» reopens only the camera of this strip (never the default one).
  const { restart: restartCamera } = camera;
  const reconnectSameCamera = useCallback(() => restartCamera({ sameCamera: true }), [restartCamera]);

  // Fase 14 — public view (second monitor) + automatic mode.
  const [autoMode, setAutoMode] = useState(false);
  const [publicOpen, setPublicOpen] = useState(false);
  // Fase 17 — auto mode variant: show the QR instead of print/next buttons.
  const [qrInsteadOfPrint, setQrInsteadOfPrint] = useState(false);
  // Fase 17 — web publish state for the current session (folio + QR). Stale
  // results of a previous guest are ignored (REN-02). The event folio is
  // created ahead of the first guest so it is not part of the QR wait.
  const web = useSessionPublish(
    activeEvent?.webUploadEnabled && !activeEvent.webEventFolio ? activeEvent.id : null
  );
  const publish = web.state;
  // Id of the session on screen: async results of another session are dropped.
  const currentSessionIdRef = useRef<string | null>(null);
  // REN-04 — "Repetir sesión" deletes for good, so it always asks first.
  const [repeatOpen, setRepeatOpen] = useState(false);
  const [repeating, setRepeating] = useState(false);
  // Rotation (iVCam), zoom and mirror of the photo camera, remembered on this PC.
  const { rotation, zoom, mirror, rotate: rotateCamera, applyZoom, toggleMirror } = usePhotoCameraFraming();
  const { wrapRef, style: rotStyle } = useRotatedVideoStyle(rotation, mirror, zoom);

  const [soundEnabled, setSoundEnabled] = useState(true);
  const [countdownSecs, setCountdownSecs] = useState(3);
  const [session, setSession] = useState<SessionStartResult | null>(null);
  const [captures, setCaptures] = useState<(string | null)[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [poseText, setPoseText] = useState('');
  const [flashing, setFlashing] = useState(false);
  const [captureError, setCaptureError] = useState<CameraErrorInfo | null>(null);
  const [composed, setComposed] = useState<string | null>(null);
  const [composeError, setComposeError] = useState<Problem | null>(null);
  const [working, setWorking] = useState(false);
  const capturesRef = useRef<(string | null)[]>([]);
  const cancelledRef = useRef(false);
  // Synchronous guard (REM-12), claimed before any await: two starts (phone,
  // public view, button) that land before React re-renders never both run.
  // Prints use the refs of useLivePrint (isPrintingNow / statusNow).
  const [startGuard] = useState(createRunGuard);
  // One print path for the button, the live 'print' command and History reprint;
  // a guest/phone 'print' prints each session at most once.
  const livePrint = useLivePrint(session?.session.id ?? null);

  useEffect(() => {
    cancelledRef.current = false;
    void window.photoBooth.settings.get().then((r) => {
      if (r.ok) {
        setSoundEnabled(r.data.soundEnabled);
        setCountdownSecs(r.data.defaultCountdownSeconds);
      }
    });
    return () => {
      cancelledRef.current = true;
    };
  }, []);

  // Reflect whether the public window is already open (e.g. opened by event mode).
  useEffect(() => {
    void window.photoBooth.display.isPublicOpen().then((r) => {
      if (r.ok) setPublicOpen(r.data.open);
    });
  }, []);

  // Phone remote (DEC-022), manual or auto mode alike (REM-02). Registered
  // before the live publisher so the photo state is re-sent after presence returns.
  const photosUsable = Boolean(activeEvent?.enablePhotos && activeEvent.templateId);
  const remoteRef = useRef<RemoteCommandHandler>(() => ({ ok: false, reason: 'La PC no está lista' }));
  useRemoteCommands('photo', remoteRef, photosUsable);

  // Broadcast the live session state (public view + phone) on every real change;
  // an idle state when Sesión closes (REM-09).
  const liveCameraId = camera.lastDevice?.deviceId ?? cameraOverride?.deviceId ?? null;
  const liveState = buildLiveState({
    mode,
    flashing,
    countdown,
    currentIndex,
    photoCount: session?.photoCount ?? activeEvent?.defaultPhotoCount ?? 0,
    poseText,
    autoMode,
    eventName: activeEvent?.name ?? '',
    publish,
    qrInsteadOfPrint,
    printStatus: livePrint.status,
    cameraDeviceId: liveCameraId,
    mirrored: mirror,
    rotation,
    zoom
  });
  useLiveStatePublisher(liveState, photosUsable);

  // Keep the latest command handler (auto mode) without re-subscribing each render.
  const commandRef = useRef<(command: LiveCommand) => void>(() => undefined);
  useEffect(() => {
    commandRef.current = (command) => {
      // While a confirmed "Repetir sesión" is deleting, no remote command may start another.
      if (!autoMode || repeating) return;
      // 'start' works from setup OR review (a new guest can begin immediately —
      // starting from review overwrites the previous result → infinite sessions).
      if (command === 'start' && (mode === 'setup' || mode === 'review') && cameraReady && !working) {
        void startSession();
      } else if (command === 'print' && mode === 'review' && composed) {
        // Once per session; repeats are ignored with a toast (see useLivePrint).
        void quickPrint('guest');
      } else if (command === 'finalize' && mode === 'review') {
        // QR mode: a guest "Siguiente" is ignored during the first seconds of the upload.
        const uploadingFor = publish.uploadingSince ? Date.now() - publish.uploadingSince : 0;
        if (canGuestFinalize(qrInsteadOfPrint, publish.status, uploadingFor)) finalize();
      } else if (command === 'retake' && mode === 'review') {
        // Never deletes from a remote command: the operator confirms on this PC (REM-05).
        setRepeatOpen(true);
      }
    };
  });
  useEffect(() => window.photoBooth.live.onCommand((command) => commandRef.current(command)), []);

  // Phone commands: decided on synchronous refs and acked at once; the capture
  // or print keeps running and its progress reaches the phone as state/notice.
  useEffect(() => {
    remoteRef.current = (command) => {
      const sessionId = session?.session.id ?? null;
      const ctx = photoCommandContext({
        mode,
        cameraReady,
        starting: startGuard.isRunning(),
        repeating,
        working,
        hasComposed: Boolean(composed),
        printingNow: livePrint.isPrintingNow(),
        isPrinting: livePrint.isPrinting,
        printStatus: livePrint.statusNow(sessionId),
        hasError: Boolean(captureError || composeError)
      });
      const decision = decidePhotoCommand(command, ctx);
      if (!decision.ok) return decision;
      if (command === 'photo.start') void startSession();
      // Same print path as Imprimir; like any remote print, once per session.
      else if (command === 'photo.print') void quickPrint('guest');
      else finalize();
      return decision;
    };
  });
  // The ack above said ok before the work ran: a failed start, capture or
  // composition reaches the phone as a notice ("En la PC: …").
  useRemoteProblemNotice(captureError);
  useRemoteProblemNotice(composeError);

  // Fase 17 — auto mode with QR screen: reset for the next guest after a pause
  // (in case nobody presses "Siguiente" on the public screen). The short pause
  // starts only once the QR is shown or the upload failed; while uploading only
  // a safe upper bound runs (WEB-04 / REN-09).
  const finalizeRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    finalizeRef.current = finalize;
  });
  const qrResetMs = qrAutoResetDelayMs({
    autoMode,
    qrInsteadOfPrint,
    inReview: mode === 'review',
    publishStatus: activeEvent?.webUploadEnabled ? publish.status : 'idle'
  });
  useEffect(() => {
    if (qrResetMs === null) return;
    const timer = setTimeout(() => finalizeRef.current(), qrResetMs);
    return () => clearTimeout(timer);
  }, [qrResetMs, publish.status]);

  const togglePublic = useCallback(async () => {
    if (publicOpen) {
      await window.photoBooth.display.closePublic();
      setPublicOpen(false);
    } else {
      const r = await window.photoBooth.display.openPublic();
      setPublicOpen(r.ok ? r.data.open : true);
    }
  }, [publicOpen]);

  async function captureOne(active: SessionStartResult, index: number): Promise<boolean> {
    // Never count down for a camera that is not delivering images (GAP3-02).
    if (!camera.isLiveNow()) {
      setCurrentIndex(index);
      setCaptureError(describeCaptureBlock('not-live'));
      return false;
    }
    setCurrentIndex(index);
    setPoseText(active.poses[index] ?? 'Sonrían');
    setCountdown(null);
    await delay(1300);
    if (cancelledRef.current) return false;

    for (let n = countdownSecs; n >= 1; n -= 1) {
      setCountdown(n);
      if (soundEnabled) playBeep(n === 1 ? 1046 : 784, 180);
      await delay(900);
      if (cancelledRef.current) return false;
    }

    setCountdown(0);
    setFlashing(true);
    if (soundEnabled) playShutter();
    try {
      const result = await camera.capture(rotation, zoom, mirror);
      const saved = await window.photoBooth.sessions.savePhoto(
        active.session.id,
        index,
        result.bytes,
        result.width,
        result.height
      );
      if (!saved.ok) {
        setCaptureError({ userMessage: saved.error.userMessage, action: saved.error.action });
        setFlashing(false);
        return false;
      }
      capturesRef.current[index] = result.dataUrl;
      setCaptures([...capturesRef.current]);
      await delay(220);
      setFlashing(false);
      return true;
    } catch (err) {
      // A dead / muted / frozen camera is refused with its own message; the
      // operator retries this same photo (retryCurrent) once the camera is back.
      setCaptureError(describeCaptureFailure(err));
      setFlashing(false);
      return false;
    }
  }

  async function runSequence(active: SessionStartResult, indices: number[]): Promise<boolean> {
    for (const index of indices) {
      const ok = await captureOne(active, index);
      if (!ok) return false;
    }
    return true;
  }

  async function composeAndSave(active: SessionStartResult): Promise<void> {
    if (!activeEvent?.templateId) return;
    const sessionId = active.session.id;
    // A result that arrives after the screen moved to another session is dropped.
    const stillCurrent = () => currentSessionIdRef.current === sessionId;
    setComposeError(null);
    try {
      const [tplRes, imgRes] = await Promise.all([
        window.photoBooth.templates.get(activeEvent.templateId),
        window.photoBooth.templates.getImage(activeEvent.templateId)
      ]);
      if (!stillCurrent()) return;
      if (!tplRes.ok) return setComposeError({ userMessage: tplRes.error.userMessage, action: tplRes.error.action });
      if (!imgRes.ok) return setComposeError({ userMessage: imgRes.error.userMessage, action: imgRes.error.action });

      let qrDataUrl: string | null = null;
      if (activeEvent.qrEnabled) {
        const q = await window.photoBooth.qr.ensureForEvent(activeEvent.id);
        if (q.ok) qrDataUrl = q.data;
      }
      const texts: Record<string, string> = {
        '{event_name}': activeEvent.name,
        // Local calendar day: new Date('yyyy-mm-dd') printed the day before (REN-01).
        '{event_date}': formatEventDateLong(activeEvent.eventDate),
        '{event_type}': eventTypeLabel(activeEvent.eventType)
      };
      const photoUrls = capturesRef.current.filter((c): c is string => Boolean(c));
      const out = await composeSession({
        baseImageUrl: imgRes.data,
        widthPx: tplRes.data.template.widthPx,
        heightPx: tplRes.data.template.heightPx,
        slots: tplRes.data.slots,
        photoUrls,
        qrDataUrl,
        texts
      });
      const outputType = tplRes.data.template.formatLabel === 'postcard' ? 'postcard' : 'strip';
      const saved = await window.photoBooth.sessions.saveComposition(
        sessionId,
        out.png,
        out.jpg,
        out.thumb,
        out.width,
        out.height,
        outputType
      );
      if (!stillCurrent()) return;
      if (saved.ok) {
        setComposed(out.previewDataUrl);
        // Fase 17: publish to the web gallery (folio + QR) whenever the event
        // has it enabled — always, printer or not. Non-blocking for the UI.
        if (activeEvent.webUploadEnabled) {
          void web.publish(sessionId);
        }
      } else {
        setComposeError({ userMessage: saved.error.userMessage, action: saved.error.action });
      }
    } catch (err) {
      if (!stillCurrent()) return;
      if (err instanceof CompositionError) setComposeError({ userMessage: err.message, action: err.action });
      else setComposeError({ userMessage: 'No se pudo preparar la foto.', action: 'Reintenta o repite la sesión.' });
    }
  }

  async function startSession() {
    await startGuard.run(runNewSession);
  }

  async function runNewSession() {
    if (!activeEvent) return;
    web.reset();
    currentSessionIdRef.current = null;
    setRepeatOpen(false);
    setWorking(true);
    const started = await window.photoBooth.sessions.start(activeEvent.id);
    setWorking(false);
    if (!started.ok) {
      setCaptureError({ userMessage: started.error.userMessage, action: started.error.action });
      return;
    }
    const data = started.data;
    currentSessionIdRef.current = data.session.id;
    setSession(data);
    capturesRef.current = Array.from({ length: data.photoCount }, () => null);
    setCaptures([...capturesRef.current]);
    setComposed(null);
    setCaptureError(null);
    setMode('capturing');
    const ok = await runSequence(data, Array.from({ length: data.photoCount }, (_, i) => i));
    if (ok) {
      await window.photoBooth.sessions.complete(data.session.id).catch(() => undefined);
      setMode('composing');
      await composeAndSave(data);
      setMode('review');
    }
  }

  async function retakePhoto(index: number) {
    if (!session) return;
    setCaptureError(null);
    setMode('capturing');
    const ok = await captureOne(session, index);
    if (ok) {
      setMode('composing');
      await composeAndSave(session);
    }
    setMode('review');
  }

  async function retryCurrent() {
    if (!session) return;
    setCaptureError(null);
    const ok = await captureOne(session, currentIndex);
    if (!ok) return;
    const remaining = Array.from({ length: session.photoCount }, (_, i) => i).filter((i) => i > currentIndex);
    const done = await runSequence(session, remaining);
    if (done) {
      await window.photoBooth.sessions.complete(session.session.id).catch(() => undefined);
      setMode('composing');
      await composeAndSave(session);
      setMode('review');
    }
  }

  /**
   * Deletes the session (originals + row) and goes back to setup. Callers
   * confirm first via RepeatSessionDialog whenever the session already has a
   * result (REN-04); only an un-composed capture is dropped directly.
   */
  async function repeatSession() {
    const discarding = session?.session.id ?? null;
    currentSessionIdRef.current = null;
    if (discarding) {
      setRepeating(true);
      const res = await window.photoBooth.sessions.discard(discarding);
      setRepeating(false);
      if (!res.ok) {
        notify({ tone: 'warning', title: 'No se pudo borrar la sesión', message: res.error.userMessage });
      }
      // A new session started meanwhile: never wipe its state.
      if (currentSessionIdRef.current !== null) return;
    }
    web.reset();
    setRepeatOpen(false);
    setSession(null);
    setCaptures([]);
    capturesRef.current = [];
    setComposed(null);
    setCaptureError(null);
    setComposeError(null);
    setMode('setup');
  }

  async function quickPrint(source: PrintSource) {
    if (!session || !activeEvent) return;
    const outcome = await livePrint.print({ event: activeEvent, sessionId: session.session.id, kind: 'print' }, source);
    // The phone sees the same honest result as the PC toast.
    if (outcome) {
      const notice = printNotice(outcome.toast);
      sendRemoteNotice(notice.tone, notice.text);
    }
  }

  /** Capture failed mid-session: drop it directly unless it already had a result. */
  function cancelCapture() {
    if (composed) setRepeatOpen(true);
    else void repeatSession();
  }

  function finalize() {
    web.reset();
    currentSessionIdRef.current = null;
    setRepeatOpen(false);
    setSession(null);
    setCaptures([]);
    capturesRef.current = [];
    setComposed(null);
    setComposeError(null);
    setCaptureError(null);
    setCurrentIndex(0);
    setCountdown(null);
    setFlashing(false);
    setPoseText('');
    setWorking(false);
    setMode('setup');
  }

  // ---- Guards ----
  if (!activeEvent) {
    return (
      <Card>
        <EmptyState
          icon="events"
          title="Sin evento activo"
          description="Selecciona un evento para iniciar una sesión de fotos."
          action={<Button icon="events" onClick={() => navigate('/eventos')}>Ir a Eventos</Button>}
        />
      </Card>
    );
  }
  if (!activeEvent.enablePhotos) {
    return (
      <Card>
        <EmptyState
          icon="camera"
          title="Este evento es solo de videos"
          description="La sesión de fotos está desactivada para este evento. Ve a la sección Videos, o edita el evento para activar las fotos."
          action={<Button icon="camera" onClick={() => navigate('/videos')}>Ir a Videos</Button>}
        />
      </Card>
    );
  }
  if (!activeEvent.templateId) {
    return (
      <Card>
        <EmptyState
          icon="templates"
          title="El evento no tiene plantilla"
          description="Asigna una plantilla al evento para poder capturar."
          action={<Button icon="templates" onClick={() => navigate('/plantillas')}>Ir a Plantillas</Button>}
        />
      </Card>
    );
  }

  const repeatDialog = (
    <RepeatSessionDialog
      open={repeatOpen}
      busy={repeating}
      printStatus={livePrint.status}
      publishStatus={publish.status}
      folio={publish.folio}
      onCancel={() => setRepeatOpen(false)}
      onConfirm={() => void repeatSession()}
    />
  );

  const previewNode = camera.isMock ? (
    <div className="pb-mockcam">
      <Icon name="camera" size={40} />
      <span>Cámara simulada</span>
    </div>
  ) : (
    <div ref={wrapRef} style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden' }}>
      <video ref={camera.setVideo} className="pb-cam__video" style={rotStyle} autoPlay muted playsInline />
      <CameraSignalOverlay status={camera.status} />
    </div>
  );

  // ---- Capturing ----
  if (mode === 'capturing') {
    return (
      <div className="pb-capture">
        <div className="pb-capture__stage">
          <CameraPreview aspect="4 / 3">{previewNode}</CameraPreview>
          {flashing && <div className="pb-capture__flash" aria-hidden />}
          <div className="pb-capture__overlay">
            {poseText && <PoseCard pose={poseText} index={currentIndex + 1} total={session?.photoCount ?? 0} />}
            {countdown !== null && countdown > 0 && <CountdownDisplay value={countdown} />}
            {countdown === 0 && <CountdownDisplay value="¡Listo!" />}
          </div>
        </div>
        {captureError && (
          <ErrorState
            userMessage={captureError.userMessage}
            action={captureError.action}
            retry={
              <div className="pb-capture__errBtns">
                {!cameraReady && <ReconnectCameraButton size="sm" onClick={reconnectSameCamera} />}
                <Button size="sm" icon="retry" disabled={!cameraReady} onClick={() => void retryCurrent()}>
                  Reintentar foto
                </Button>
                <Button size="sm" variant="ghost" onClick={cancelCapture}>
                  Cancelar sesión
                </Button>
              </div>
            }
          />
        )}
        {repeatDialog}
      </div>
    );
  }

  // ---- Composing ----
  if (mode === 'composing') {
    return (
      <Card>
        <EmptyState icon="image" title="Preparando tu foto…" description="Componiendo el diseño final." />
      </Card>
    );
  }

  // ---- Review ----
  if (mode === 'review') {
    return (
      <div className="pb-review">
        <Card title="Tu foto está lista" icon="success">
          {composeError ? (
            <ErrorState userMessage={composeError.userMessage} action={composeError.action} />
          ) : (
            <div className="pb-review__result">
              <TemplatePreview imageUrl={composed ?? undefined} />
            </div>
          )}
          <div className="pb-review__strip">
            {captures.map((url, index) => (
              <figure key={index} className="pb-review__item">
                {url ? <img src={url} alt={`Foto ${index + 1}`} /> : <div className="pb-review__missing" />}
                <figcaption>
                  <span>Foto {index + 1}</span>
                  <Button size="sm" variant="secondary" icon="retry" onClick={() => void retakePhoto(index)}>
                    Repetir
                  </Button>
                </figcaption>
              </figure>
            ))}
          </div>
          {/* A failed "Repetir" of one photo comes back here: say why (the old photo stays). */}
          {captureError && (
            <p className="pb-session__err" role="alert">
              <Icon name="warning" size={15} /> {captureError.userMessage} {captureError.action}
            </p>
          )}
          {!cameraReady && <CameraProblem status={camera.status} error={camera.error} onReconnect={reconnectSameCamera} />}
          {Boolean(activeEvent.webUploadEnabled) && (
            <ReviewWebPanel
              publish={publish}
              onRetry={() => session && void web.publish(session.session.id)}
            />
          )}
          {/* Manual mode: the QR stays on the public view until the operator
              advances — make that explicit so nobody wonders when it clears. */}
          {!autoMode && publicOpen && publish.status === 'done' && publish.qrDataUrl && (
            <p className="pb-review__qrlive">
              <Icon name="qr" size={15} /> El QR está en la vista al público. Pulsa <strong>Siguiente</strong>{' '}
              cuando el invitado termine de escanearlo.
            </p>
          )}
          <ReviewActions
            directPrinter={livePrint.directPrinter}
            copies={activeEvent.defaultCopies}
            printing={livePrint.isPrinting}
            canPrint={Boolean(composed)}
            onPrint={() => void quickPrint('operator')}
            onRepeat={() => setRepeatOpen(true)}
            onMoreOptions={inEventMode ? null : () => navigate('/impresion')}
            finalizeLabel={!autoMode && publish.status === 'done' && publish.qrDataUrl ? 'Siguiente' : 'Finalizar'}
            onFinalize={finalize}
          />
        </Card>
        {repeatDialog}
      </div>
    );
  }

  // ---- Setup ----
  return (
    <div className={embedded ? 'pb-session pb-session--embedded' : 'pb-session'}>
      <Card title="Sesión de fotos" icon="session">
        <div className="pb-session__cols">
          <div className="pb-session__preview">
            <CameraPreview
              aspect="4 / 3"
              caption={cameraReady ? (camera.isMock ? 'Cámara simulada lista' : 'Cámara lista') : undefined}
            >
              {camera.status === 'idle' ? undefined : previewNode}
            </CameraPreview>
            <div className="pb-session__camStatus">
              <CameraStatusBadge status={camera.status} isMock={camera.isMock} />
              <CameraControls
                rotation={rotation}
                mirror={mirror}
                zoom={zoom}
                onRotate={rotateCamera}
                onToggleMirror={toggleMirror}
                onZoom={applyZoom}
              />
            </div>
            {!camera.isMock && (
              <CameraDeviceInfo
                device={camera.device}
                preferredLabel={camera.config?.label}
                isLive={cameraReady}
                onReconnect={() => restartCamera()}
              />
            )}
          </div>

          <div className="pb-session__info">
            <h3>{activeEvent.name}</h3>
            <p className="pb-session__type">
              <Icon name="events" size={15} /> {eventTypeLabel(activeEvent.eventType)}
            </p>
            <dl className="pb-session__meta">
              <div>
                <dt>Fotos por sesión</dt>
                <dd>{activeEvent.defaultPhotoCount}</dd>
              </div>
              <div>
                <dt>Copias (por defecto del evento)</dt>
                <dd>{activeEvent.defaultCopies}</dd>
              </div>
              <div>
                <dt>QR</dt>
                <dd>{activeEvent.qrEnabled ? 'Sí' : 'No'}</dd>
              </div>
            </dl>

            <CameraProblem
              status={camera.status}
              error={camera.error}
              onReconnect={() => restartCamera()}
              onConfigure={inEventMode ? null : () => navigate('/configuracion')}
            />
            <PrimaryButton size="lg" icon="session" disabled={!cameraReady || working} onClick={() => void startSession()}>
              Iniciar sesión
            </PrimaryButton>
            {captureError && cameraReady && (
              <p className="pb-session__err">
                <Icon name="warning" size={15} /> {captureError.userMessage} {captureError.action}
              </p>
            )}

            <div className="pb-session__live">
              <Button
                variant={publicOpen ? 'primary' : 'secondary'}
                icon="fullscreen"
                onClick={() => void togglePublic()}
              >
                {publicOpen ? 'Cerrar vista al público' : 'Vista al público'}
              </Button>
              <Toggle
                label="Modo automático"
                checked={autoMode}
                onChange={setAutoMode}
              />
              {autoMode && (
                <Toggle
                  label="QR al terminar (en vez de imprimir)"
                  checked={qrInsteadOfPrint}
                  onChange={setQrInsteadOfPrint}
                />
              )}
            </div>
            <p className="pb-session__livehint">
              <Icon name="info" size={14} />{' '}
              {autoMode
                ? 'El público inicia e imprime desde la pantalla (toque o botonera).'
                : 'La vista al público refleja en vivo lo que hace el operador.'}
            </p>
          </div>
        </div>
      </Card>
    </div>
  );
}
