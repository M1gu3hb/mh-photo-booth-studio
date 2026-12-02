import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Card,
  Button,
  PrimaryButton,
  DangerButton,
  Select,
  Modal,
  EmptyState,
  StatusBadge,
  Icon,
  useToast
} from '@renderer/components/ui';
import { useEvents } from '@renderer/state/EventsProvider';
import { parseVideoTemplateConfig, type VideoOverlayItem } from '@shared/types/videoTemplates';
import { useRotatedVideoStyle } from '@renderer/hooks/useRotatedVideoStyle';
import { useCamera } from '@renderer/hooks/useCamera';
import { listVideoInputs } from '@renderer/lib/camera/types';
import { isSwapped, nextRotation, normalizeRotation, normalizeZoom } from '@renderer/lib/camera/rotation';
import { CameraDeviceInfo, CameraProblem, CameraSignalOverlay } from '@renderer/components/camera/CameraHealth';
import { MUTE_GRACE_MS } from '@renderer/lib/camera/health';
import { sendRemoteNotice, useRemoteCommands, useRemoteVideoState } from '@renderer/hooks/useRemoteCommands';
import {
  buildRemoteVideoState,
  noticeText,
  type RemoteCommandHandler,
  type RemoteVideoGuest
} from '@renderer/lib/remote/remoteCommands';
import { decideVideoCommand } from '@shared/remote/decide';
import { REMOTE_REASONS } from '@shared/constants/remote';
import type { VideoRecord, WebUploadRecord } from '@shared/types/entities';
import './videos.css';

const FRAME_W = 1280;
const FRAME_H = 720;
/** Camera + recording frame rate. */
const VIDEO_FPS = 30;
/** A camera hiccup shorter than this does not cut a recording (same grace as a mute). */
const RECORDING_LOSS_GRACE_MS = MUTE_GRACE_MS;

const OVERLAY_FONTS: Record<string, string> = {
  display: 'Cinzel, "Times New Roman", serif',
  script: '"Pinyon Script", "Segoe Script", cursive',
  ui: 'Inter, system-ui, sans-serif'
};

interface QrModal {
  folio: string;
  pageUrl: string;
  qrDataUrl: string;
}

function formatSize(bytes: number | null): string {
  if (!bytes) return '—';
  return bytes > 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;
}

/**
 * Videos mode (Fase 17): connect any camera (USB / Bluetooth / WiFi cameras all
 * appear as video devices), record with the event's overlay template burned in,
 * or import an existing file — then publish to the web gallery (folio + QR).
 */
interface VideosScreenProps {
  /** Rendered inside the dual-mode grid (compact; camera picked by the parent). */
  embedded?: boolean;
  /** Controlled camera device (dual mode); hides the in-panel selector. */
  deviceId?: string;
  /** Label of the controlled device (finds it again after a USB-port change). */
  deviceLabel?: string | null;
}

const STAGE_ASPECT = 16 / 9;

/** Box (as % of the 16:9 stage) of the frame that is actually recorded. */
function frameBoxStyle(frameAspect: number): React.CSSProperties {
  return frameAspect >= STAGE_ASPECT
    ? { width: '100%', height: `${(STAGE_ASPECT / frameAspect) * 100}%` }
    : { height: '100%', width: `${(frameAspect / STAGE_ASPECT) * 100}%` };
}

export function VideosScreen({
  embedded = false,
  deviceId: deviceIdProp,
  deviceLabel: deviceLabelProp = null
}: VideosScreenProps = {}) {
  const navigate = useNavigate();
  const { activeEvent } = useEvents();
  const { notify } = useToast();

  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceIdState, setDeviceId] = useState('');
  // In dual mode the parent assigns the camera; otherwise use the local picker.
  const deviceId = embedded && deviceIdProp !== undefined ? deviceIdProp : deviceIdState;
  const [recording, setRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [saving, setSaving] = useState(false);
  // The stopped clip has not reached its onstop/save yet: Grabar waits for it.
  const [finishing, setFinishing] = useState(false);
  const [videos, setVideos] = useState<VideoRecord[]>([]);
  const [uploads, setUploads] = useState<WebUploadRecord[]>([]);
  const [qrModal, setQrModal] = useState<QrModal | null>(null);
  const [publishingId, setPublishingId] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const rafRef = useRef(0);
  const startedAtRef = useRef(0);
  // Synchronous twins of `recording` / "the last clip is still being finalized"
  // (REM-12): two Grabar (phone + button) before React re-renders never open two recorders.
  const recordingRef = useRef(false);
  const finishingRef = useRef(false);
  // Phone remote: the clip recorded at this station and its folio + QR (the
  // phone's "último invitado"); a QR opened from the list is never sent.
  const lastRecordedIdRef = useRef<string | null>(null);
  const clipSeqRef = useRef(0);
  const [remoteGuest, setRemoteGuest] = useState<RemoteVideoGuest | null>(null);
  const overlayItemsRef = useRef<VideoOverlayItem[]>([]);
  const [overlayItems, setOverlayItems] = useState<VideoOverlayItem[]>([]);
  const [videoAspect, setVideoAspect] = useState(16 / 9);
  // Fase 21 — video camera rotation (iVCam is landscape-only).
  const [videoRotation, setVideoRotation] = useState<number>(() =>
    normalizeRotation(Number(localStorage.getItem('pb.rot.video')) || 0)
  );
  const rotationRef = useRef(videoRotation);
  const [videoZoom, setVideoZoom] = useState<number>(() =>
    normalizeZoom(Number(localStorage.getItem('pb.zoom.video')) || 1)
  );
  const zoomRef = useRef(videoZoom);
  // Fase A — per-camera horizontal flip (mirror); default OFF. Applied to the live
  // preview AND baked into the recording (via mirrorRef) so saved = shown.
  const [videoMirror, setVideoMirror] = useState<boolean>(
    () => localStorage.getItem('pb.mirror.video') === '1'
  );
  const mirrorRef = useRef(videoMirror);
  // 'contain' inside a box sized to the recorded frame: preview = recording (REN-12).
  const { wrapRef, style: rotStyle } = useRotatedVideoStyle(videoRotation, videoMirror, videoZoom, 'contain');
  const overlayImagesRef = useRef<Map<string, HTMLImageElement>>(new Map());

  const eventId = activeEvent?.id ?? null;
  const videosEnabled = Boolean(activeEvent?.enableVideos);
  const uploadEnabled = Boolean(activeEvent?.webUploadEnabled);

  // Same camera stack as Sesión (GAP3-04 / REN-M4): ideal 1920×1080@30, health
  // watch + auto-reconnect, and an error state with «Reconectar cámara».
  const selectedLabel = embedded
    ? deviceLabelProp
    : (devices.find((d) => d.deviceId === deviceId)?.label ?? null);
  // A fallback camera goes back to the chosen one only while not recording.
  const camera = useCamera(
    videosEnabled,
    { deviceId: deviceId || null, label: selectedLabel },
    { idealFrameRate: VIDEO_FPS, canSwitchBack: !recording }
  );
  const { setVideo: bindCameraVideo, isLive: cameraLive, status: cameraStatus, restart: restartCamera } = camera;
  const setVideoEl = useCallback(
    (el: HTMLVideoElement | null) => {
      videoRef.current = el;
      bindCameraVideo(el);
    },
    [bindCameraVideo]
  );

  const refresh = useCallback(async () => {
    if (!eventId) return;
    const [v, u] = await Promise.all([
      window.photoBooth.videos.list(eventId),
      window.photoBooth.web.listUploads(eventId)
    ]);
    if (v.ok) setVideos(v.data);
    if (u.ok) setUploads(u.data);
  }, [eventId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Another event: the previous event's guest is never offered on the phone.
  useEffect(() => {
    lastRecordedIdRef.current = null;
    setRemoteGuest(null);
  }, [eventId]);

  // Load the event's overlay template (items + preloaded images).
  useEffect(() => {
    const templateId = activeEvent?.videoTemplateId;
    overlayItemsRef.current = [];
    overlayImagesRef.current = new Map();
    setOverlayItems([]);
    if (!templateId) return;
    let on = true;
    void window.photoBooth.videoTemplates.get(templateId).then((res) => {
      if (!on || !res.ok) return;
      const config = parseVideoTemplateConfig(res.data.configJson);
      overlayItemsRef.current = config.items;
      setOverlayItems(config.items);
      for (const item of config.items) {
        if (item.kind === 'image') {
          const img = new window.Image();
          img.src = item.dataUrl;
          overlayImagesRef.current.set(item.id, img);
        }
      }
    });
    return () => {
      on = false;
    };
  }, [activeEvent?.videoTemplateId]);

  // Camera list for the picker: on mount, when the camera goes live (labels) and on plug/unplug.
  useEffect(() => {
    if (!videosEnabled) return;
    let on = true;
    const refreshDevices = () => {
      void listVideoInputs()
        .then((list) => {
          if (on) setDevices(list);
        })
        .catch(() => undefined);
    };
    refreshDevices();
    navigator.mediaDevices?.addEventListener?.('devicechange', refreshDevices);
    return () => {
      on = false;
      navigator.mediaDevices?.removeEventListener?.('devicechange', refreshDevices);
    };
  }, [videosEnabled, cameraLive]);

  /** Stops the active clip (it is saved by its onstop) and clears the sync guards. */
  const stopRecorder = useCallback((): void => {
    const recorder = recorderRef.current;
    recorderRef.current = null;
    recordingRef.current = false;
    setRecording(false);
    if (!recorder || recorder.state === 'inactive') return;
    finishingRef.current = true;
    setFinishing(true);
    try {
      recorder.stop();
    } catch {
      // No onstop will come: end this clip's draw loop and free Grabar here.
      cancelAnimationFrame(rafRef.current);
      finishingRef.current = false;
      setFinishing(false);
    }
  }, []);

  // The camera dropped mid-recording: stop and keep what was recorded. A short
  // hiccup ('reconnecting', e.g. a Wi-Fi blip) gets a few seconds to come back
  // before the guest's clip is cut; a lost camera stops it at once.
  useEffect(() => {
    if (!recording || cameraLive) return;
    const waitMs = cameraStatus === 'reconnecting' ? RECORDING_LOSS_GRACE_MS : 0;
    const timer = setTimeout(() => {
      stopRecorder();
      notify({
        tone: 'warning',
        title: 'Se perdió la cámara',
        message: 'La grabación se detuvo; se guarda lo grabado hasta ese momento.'
      });
      sendRemoteNotice('warning', 'Se perdió la cámara de video. Se guarda lo grabado.');
    }, waitMs);
    return () => clearTimeout(timer);
  }, [recording, cameraLive, cameraStatus, notify, stopRecorder]);

  // Elapsed timer while recording.
  useEffect(() => {
    if (!recording) return;
    const timer = setInterval(() => {
      setElapsed(Math.round((Date.now() - startedAtRef.current) / 1000));
    }, 500);
    return () => clearInterval(timer);
  }, [recording]);

  useEffect(() => {
    rotationRef.current = videoRotation;
  }, [videoRotation]);
  useEffect(() => {
    zoomRef.current = videoZoom;
  }, [videoZoom]);
  useEffect(() => {
    mirrorRef.current = videoMirror;
  }, [videoMirror]);
  const toggleVideoMirror = useCallback(() => {
    setVideoMirror((m) => {
      const next = !m;
      localStorage.setItem('pb.mirror.video', next ? '1' : '0');
      return next;
    });
  }, []);
  const rotateVideoCam = useCallback(() => {
    setVideoRotation((r) => {
      const next = nextRotation(r);
      localStorage.setItem('pb.rot.video', String(next));
      return next;
    });
  }, []);
  const applyVideoZoom = useCallback((value: number) => {
    const z = normalizeZoom(value);
    setVideoZoom(z);
    localStorage.setItem('pb.zoom.video', String(z));
  }, []);

  // Safety net: if the screen unmounts mid-recording (another screen, Modo
  // doble closed), stop the draw loop and the recorder so nothing keeps running
  // in the background. The guest's clip is still SAVED by its onstop
  // (persistRecording works after unmount, with the clip's own event) and the
  // phone hears "Video guardado" — the person who pressed Grabar may not be at the PC.
  useEffect(() => {
    return () => {
      cancelAnimationFrame(rafRef.current);
      const rec = recorderRef.current;
      if (rec && rec.state !== 'inactive') {
        try {
          rec.stop();
        } catch {
          /* already stopping */
        }
      }
      recorderRef.current = null;
    };
  }, []);

  /** Overlay drawn INSIDE the video frame: coordinates are fractions of the
   * actual frame, and images keep their natural aspect (no distortion). */
  function drawOverlay(ctx: CanvasRenderingContext2D, frameW: number, frameH: number): void {
    for (const item of overlayItemsRef.current) {
      ctx.globalAlpha = item.opacity;
      if (item.kind === 'image') {
        const img = overlayImagesRef.current.get(item.id);
        if (img?.complete && img.naturalHeight > 0) {
          const w = item.width * frameW;
          const h = w / (img.naturalWidth / img.naturalHeight);
          ctx.drawImage(img, item.x * frameW, item.y * frameH, w, h);
        }
      } else {
        ctx.font = `600 ${Math.max(10, item.size * frameH)}px ${OVERLAY_FONTS[item.font] ?? OVERLAY_FONTS.ui}`;
        ctx.fillStyle = item.color;
        ctx.textBaseline = 'top';
        ctx.fillText(item.text, item.x * frameW, item.y * frameH);
      }
    }
    ctx.globalAlpha = 1;
  }

  /** Starts a clip; false when it could not (no live camera, recording, last clip still finishing). */
  function startRecording(): boolean {
    const source = videoRef.current;
    if (!source || !camera.isLiveNow() || recording || recordingRef.current || finishingRef.current) return false;

    // The recording canvas matches the CAMERA's real format (detected from the
    // stream) — no letterbox, so the overlay always lands inside the video.
    const rot = normalizeRotation(rotationRef.current);
    const zoom = normalizeZoom(zoomRef.current);
    const mirror = mirrorRef.current;
    const swap = rot === 90 || rot === 270;
    const vw = source.videoWidth || FRAME_W;
    const vh = source.videoHeight || FRAME_H;
    const outW = swap ? vh : vw;
    const outH = swap ? vw : vh;
    const scale = Math.min(1, 1920 / Math.max(outW, outH));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(2, Math.round((outW * scale) / 2) * 2);
    canvas.height = Math.max(2, Math.round((outH * scale) / 2) * 2);
    const ctx = canvas.getContext('2d');
    if (!ctx) return false;

    // This clip's own frame handle: another clip's onstop can never cancel it.
    let frameId = 0;
    const draw = () => {
      ctx.save();
      ctx.translate(canvas.width / 2, canvas.height / 2);
      ctx.rotate((rot * Math.PI) / 180);
      // scaleX carries both the horizontal mirror and the zoom (scaleY = zoom).
      if (mirror || zoom !== 1) ctx.scale(mirror ? -zoom : zoom, zoom);
      const dw = swap ? canvas.height : canvas.width;
      const dh = swap ? canvas.width : canvas.height;
      ctx.drawImage(source, -dw / 2, -dh / 2, dw, dh);
      ctx.restore();
      drawOverlay(ctx, canvas.width, canvas.height);
      frameId = requestAnimationFrame(draw);
      rafRef.current = frameId; // for the unmount safety net
    };
    draw();

    const canvasStream = canvas.captureStream(VIDEO_FPS);
    const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
      ? 'video/webm;codecs=vp9'
      : 'video/webm';
    const recorder = new MediaRecorder(canvasStream, { mimeType: mime, videoBitsPerSecond: 6_000_000 });
    // Each clip owns its chunks and start time: a new clip that starts before
    // the previous one finished saving never mixes into it.
    const chunks: Blob[] = [];
    const startedAt = Date.now();
    clipSeqRef.current += 1;
    const clip = clipSeqRef.current;
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };
    recorder.onstop = () => {
      cancelAnimationFrame(frameId);
      void persistRecording(chunks, startedAt, clip).finally(() => {
        finishingRef.current = false;
        setFinishing(false);
      });
    };
    recorder.start(1000);
    recorderRef.current = recorder;
    recordingRef.current = true;
    startedAtRef.current = startedAt;
    setElapsed(0);
    setRecording(true);
    // A new guest: the phone stops offering the previous clip's QR.
    lastRecordedIdRef.current = null;
    setRemoteGuest(null);
    return true;
  }

  function stopRecording(): void {
    stopRecorder();
  }

  async function persistRecording(chunks: Blob[], startedAt: number, clip: number): Promise<void> {
    if (!eventId) return;
    setSaving(true);
    try {
      const blob = new Blob(chunks, { type: 'video/webm' });
      const bytes = await blob.arrayBuffer();
      const durationMs = Date.now() - startedAt;
      const saved = await window.photoBooth.videos.saveRecorded(eventId, bytes, 'webm', durationMs);
      if (!saved.ok) {
        notify({ tone: 'danger', title: 'No se pudo guardar el video', message: saved.error.userMessage });
        sendRemoteNotice('danger', noticeText('No se pudo guardar el video', saved.error.userMessage));
        return;
      }
      const seconds = `${Math.round(durationMs / 1000)} s`;
      notify({ tone: 'success', title: 'Video guardado', message: seconds });
      sendRemoteNotice('success', noticeText('Video guardado', seconds));
      // Still the latest clip of this station: its folio/QR may go to the phone.
      if (clip === clipSeqRef.current) lastRecordedIdRef.current = saved.data.id;
      await refresh();
      if (uploadEnabled) await publishVideo(saved.data.id);
    } finally {
      setSaving(false);
    }
  }

  async function handleImport(): Promise<void> {
    if (!eventId) return;
    const res = await window.photoBooth.videos.importVideo(eventId);
    if (res.ok && res.data) {
      notify({ tone: 'success', title: 'Video importado', message: '' });
      await refresh();
      if (uploadEnabled) await publishVideo(res.data.id);
    } else if (!res.ok) {
      notify({ tone: 'danger', title: 'No se pudo importar', message: res.error.userMessage });
    }
  }

  async function publishVideo(videoId: string): Promise<void> {
    setPublishingId(videoId);
    try {
      const res = await window.photoBooth.web.publishVideo(videoId);
      // Only the clip just recorded here is this guest's (never one opened from the list).
      const isGuestClip = videoId === lastRecordedIdRef.current;
      if (res.ok) {
        setQrModal({ folio: res.data.folio, pageUrl: res.data.pageUrl, qrDataUrl: res.data.qrDataUrl });
        if (isGuestClip) {
          setRemoteGuest({ folio: res.data.folio, qrDataUrl: res.data.qrDataUrl });
          sendRemoteNotice('success', `Video publicado · Folio ${res.data.folio}`);
        }
      } else {
        notify({ tone: 'warning', title: 'Subida pendiente', message: res.error.userMessage });
        if (isGuestClip) sendRemoteNotice('warning', noticeText('Subida del video pendiente', res.error.userMessage));
      }
      await refresh();
    } finally {
      setPublishingId(null);
    }
  }

  async function handleDelete(videoId: string): Promise<void> {
    const res = await window.photoBooth.videos.delete(videoId);
    if (res.ok) {
      notify({ tone: 'success', title: 'Video borrado', message: '' });
      await refresh();
    }
  }

  function uploadFor(videoId: string): WebUploadRecord | undefined {
    return uploads.find((u) => u.videoId === videoId && u.status === 'done');
  }

  // Phone remote (DEC-022): Grabar / Detener from the phone in any mode, decided
  // on the synchronous refs; the screen state (REC, saving, last QR) is mirrored.
  const videoPresent = videosEnabled && eventId !== null;
  const remoteRef = useRef<RemoteCommandHandler>(() => ({ ok: false, reason: REMOTE_REASONS.videoScreenMissing }));
  useRemoteCommands('video', remoteRef, videoPresent);
  useEffect(() => {
    remoteRef.current = (command) => {
      const decision = decideVideoCommand(command, {
        available: videoPresent,
        streamReady: camera.isLiveNow(),
        recording: recordingRef.current,
        saving: saving || finishingRef.current
      });
      if (!decision.ok) return decision;
      if (command === 'video.stop') {
        stopRecording();
        return decision;
      }
      return startRecording() ? decision : { ok: false, reason: 'No se pudo empezar a grabar. Revisa la cámara en la PC.' };
    };
  });
  useRemoteVideoState(
    buildRemoteVideoState({
      eventId,
      videosEnabled,
      eventName: activeEvent?.name ?? '',
      streamReady: cameraLive,
      recording,
      elapsedSec: elapsed,
      saving: saving || finishing,
      publishing: publishingId !== null,
      guest: remoteGuest
    }),
    videoPresent
  );

  // The preview AND the overlay preview use a box matching the recorded frame
  // (rotated aspect for 90/270) inside the 16:9 stage, so items land exactly
  // where they record and the preview shows exactly the recorded area.
  const frameBox = frameBoxStyle(isSwapped(videoRotation) ? 1 / videoAspect : videoAspect);

  // ---- Guards ----
  if (!activeEvent) {
    return (
      <Card>
        <EmptyState
          icon="events"
          title="Sin evento activo"
          description="Selecciona un evento para grabar videos."
          action={<Button icon="events" onClick={() => navigate('/eventos')}>Ir a Eventos</Button>}
        />
      </Card>
    );
  }
  if (!videosEnabled) {
    return (
      <Card>
        <EmptyState
          icon="video"
          title="Este evento no tiene videos activados"
          description="Edita el evento y activa la opción 'Videos (cámara 360)'."
          action={<Button icon="events" onClick={() => navigate('/eventos')}>Editar evento</Button>}
        />
      </Card>
    );
  }

  return (
    <div className={embedded ? 'pb-videos pb-videos--embedded' : 'pb-videos'}>
      <Card title="Grabar video" icon="video">
        <div className="pb-videos__cols">
          <div className="pb-videos__stagewrap">
            <div className="pb-videos__stage">
              <div ref={wrapRef} className="pb-videos__frame" style={frameBox}>
                <video
                  ref={setVideoEl}
                  autoPlay
                  muted
                  playsInline
                  style={rotStyle}
                  onLoadedMetadata={(e) =>
                    setVideoAspect(e.currentTarget.videoWidth / Math.max(1, e.currentTarget.videoHeight))
                  }
                />
              </div>
              {overlayItems.length > 0 && (
                <div className="pb-videos__ovprev" style={frameBox} aria-hidden>
                  {overlayItems.map((item) =>
                    item.kind === 'image' ? (
                      <img
                        key={item.id}
                        src={item.dataUrl}
                        alt=""
                        style={{
                          left: `${item.x * 100}%`,
                          top: `${item.y * 100}%`,
                          width: `${item.width * 100}%`,
                          opacity: item.opacity
                        }}
                      />
                    ) : (
                      <span
                        key={item.id}
                        style={{
                          left: `${item.x * 100}%`,
                          top: `${item.y * 100}%`,
                          fontSize: `${item.size * 100}cqh`,
                          fontFamily: OVERLAY_FONTS[item.font] ?? OVERLAY_FONTS.ui,
                          color: item.color,
                          opacity: item.opacity
                        }}
                      >
                        {item.text}
                      </span>
                    )
                  )}
                </div>
              )}
              <CameraSignalOverlay status={camera.status} />
              {recording && (
                <span className="pb-videos__rec">
                  <Icon name="record" size={14} /> REC {elapsed}s
                </span>
              )}
            </div>
          </div>
          <div className="pb-videos__side">
            {!embedded && (
              <Select
                label="Cámara (USB / Bluetooth / WiFi)"
                value={deviceId || camera.device?.deviceId || ''}
                onChange={(e) => setDeviceId(e.target.value)}
                options={
                  devices.length > 0
                    ? devices.map((d, i) => ({
                        value: d.deviceId,
                        label: d.label || `Cámara ${i + 1}`
                      }))
                    : [{ value: '', label: cameraLive ? 'Cámara predeterminada' : 'Buscando cámaras…' }]
                }
                hint="Las cámaras 360 conectadas por Bluetooth o WiFi aparecen aquí como cámaras del sistema."
              />
            )}
            <CameraDeviceInfo
              device={camera.device}
              preferredLabel={selectedLabel}
              isLive={cameraLive}
              onReconnect={recording ? null : () => restartCamera()}
            />
            {/* While recording, «Reconectar» reopens only the camera of this clip. */}
            <CameraProblem
              status={camera.status}
              error={camera.error}
              onReconnect={() => restartCamera({ sameCamera: recording })}
            />
            {activeEvent.videoTemplateId ? (
              <StatusBadge tone="success" icon="templates">
                Superposición activa
              </StatusBadge>
            ) : (
              <StatusBadge tone="neutral">Sin superposición</StatusBadge>
            )}
            <Button size="sm" variant="secondary" icon="retry" disabled={recording} onClick={rotateVideoCam}>
              Girar cámara ({videoRotation}°)
            </Button>
            <Button
              size="sm"
              variant={videoMirror ? 'primary' : 'secondary'}
              icon="video"
              disabled={recording}
              onClick={toggleVideoMirror}
            >
              Espejo: {videoMirror ? 'sí' : 'no'}
            </Button>
            <label className="pb-zoomctl">
              <Icon name="video" size={14} /> Zoom
              <input
                type="range"
                min={1}
                max={3}
                step={0.1}
                value={videoZoom}
                disabled={recording}
                onChange={(e) => applyVideoZoom(Number(e.target.value))}
              />
              <span>{videoZoom.toFixed(1)}×</span>
            </label>
            {!recording ? (
              <PrimaryButton
                size="lg"
                icon="record"
                disabled={!cameraLive || saving || finishing}
                onClick={startRecording}
              >
                {saving || finishing ? 'Guardando…' : 'Grabar'}
              </PrimaryButton>
            ) : (
              <DangerButton size="lg" icon="stop" onClick={stopRecording}>
                Detener ({elapsed}s)
              </DangerButton>
            )}
            <Button variant="secondary" icon="import" onClick={() => void handleImport()} disabled={recording}>
              Subir un video existente
            </Button>
            {uploadEnabled && (
              <p className="pb-videos__hint">
                <Icon name="qr" size={14} /> Al terminar se sube a la página y se genera folio + QR.
              </p>
            )}
          </div>
        </div>
      </Card>

      <Card title="Videos del evento" icon="history">
        {videos.length === 0 ? (
          <EmptyState compact icon="video" title="Aún no hay videos" />
        ) : (
          <ul className="pb-videos__list">
            {videos.map((v) => {
              const upload = uploadFor(v.id);
              return (
                <li key={v.id} className="pb-videos__item">
                  <Icon name="video" size={22} className="pb-videos__itemicon" />
                  <div className="pb-videos__meta">
                    <span className="pb-videos__name">
                      {v.source === 'recorded' ? 'Grabado en cabina' : 'Importado'} ·{' '}
                      {new Date(v.createdAt).toLocaleString('es-MX')}
                    </span>
                    <span className="pb-videos__sub">
                      {v.durationMs ? `${Math.round(v.durationMs / 1000)} s · ` : ''}
                      {formatSize(v.sizeBytes)}
                      {upload?.folio ? ` · Folio ${upload.folio}` : ''}
                    </span>
                  </div>
                  {upload ? (
                    <StatusBadge tone="success" icon="qr">
                      Publicado
                    </StatusBadge>
                  ) : (
                    <StatusBadge tone="neutral">Local</StatusBadge>
                  )}
                  <div className="pb-videos__actions">
                    <Button
                      size="sm"
                      variant="secondary"
                      icon="qr"
                      disabled={publishingId === v.id}
                      onClick={() => void publishVideo(v.id)}
                    >
                      {publishingId === v.id ? 'Subiendo…' : upload ? 'Ver QR' : 'Subir y QR'}
                    </Button>
                    <Button size="sm" variant="ghost" icon="delete" onClick={() => void handleDelete(v.id)}>
                      Borrar
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <Modal
        open={qrModal !== null}
        onClose={() => setQrModal(null)}
        title="Video publicado"
        size="sm"
        footer={
          <>
            <Button
              variant="secondary"
              icon="duplicate"
              onClick={() => {
                void navigator.clipboard.writeText(qrModal?.folio ?? '');
                notify({ tone: 'success', title: 'Folio copiado', message: qrModal?.folio ?? '' });
              }}
            >
              Copiar folio
            </Button>
            <PrimaryButton icon="check" onClick={() => setQrModal(null)}>
              Listo
            </PrimaryButton>
          </>
        }
      >
        {qrModal && (
          <div className="pb-videos__qrmodal">
            <img src={qrModal.qrDataUrl} alt="QR del video" />
            <p className="pb-videos__folio">{qrModal.folio}</p>
            <p className="pb-videos__sub">Escanea el QR o entra a la página con el folio para descargar.</p>
          </div>
        )}
      </Modal>
    </div>
  );
}
