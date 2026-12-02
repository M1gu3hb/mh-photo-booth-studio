import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Card, Button, Select, EmptyState, StatusBadge, Icon } from '@renderer/components/ui';
import { useEvents } from '@renderer/state/EventsProvider';
import { SessionScreen } from '@renderer/screens/SessionScreen';
import { VideosScreen } from '@renderer/screens/VideosScreen';
import { healDualPick } from '@renderer/lib/camera/dualPick';
import { labelProbeConstraints } from '@renderer/lib/camera/WebcamAdapter';
import './dual.css';

const LS_PHOTO = 'pb.dual.photoCam';
const LS_VIDEO = 'pb.dual.videoCam';
// Labels survive a USB-port change while device ids do not (GAP3-03).
const LS_PHOTO_LABEL = 'pb.dual.photoCamLabel';
const LS_VIDEO_LABEL = 'pb.dual.videoCamLabel';

function readStored(key: string): string {
  try {
    return localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

function storePick(idKey: string, labelKey: string, id: string, label: string): void {
  try {
    localStorage.setItem(idKey, id);
    localStorage.setItem(labelKey, label);
  } catch {
    // Storage unavailable: the pick still applies for this run.
  }
}

interface MissingCams {
  photo: string | null;
  video: string | null;
}

/**
 * Dual mode (Fase 20): run the photo session (with public view) AND video
 * recording at the SAME time on one machine, each pinned to its own camera.
 * Both publish to the same event; folios are unique+deterministic so a photo
 * and a video finishing at the same instant never collide.
 */
export function DualModeScreen() {
  const navigate = useNavigate();
  const { activeEvent } = useEvents();

  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [photoDeviceId, setPhotoDeviceId] = useState<string>(() => readStored(LS_PHOTO));
  const [videoDeviceId, setVideoDeviceId] = useState<string>(() => readStored(LS_VIDEO));
  const [permissionError, setPermissionError] = useState(false);
  const [missing, setMissing] = useState<MissingCams>({ photo: null, video: null });

  // Unlock device labels (needs a one-time getUserMedia grant), then enumerate.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const probe = await navigator.mediaDevices.getUserMedia(labelProbeConstraints());
        probe.getTracks().forEach((t) => t.stop());
        const all = await navigator.mediaDevices.enumerateDevices();
        if (cancelled) return;
        const cams = all.filter((d) => d.kind === 'videoinput');
        setDevices(cams);
        // Saved cameras are found again by label after a USB-port change;
        // otherwise sensible defaults: photo = first camera, video = second (or first).
        // A default stands in for a missing saved camera WITHOUT replacing the
        // saved choice, and the operator is told.
        const lite = cams.map((d) => ({ deviceId: d.deviceId, label: d.label }));
        const labelOf = (id: string) => cams.find((d) => d.deviceId === id)?.label ?? '';
        const photo = healDualPick(lite, readStored(LS_PHOTO), readStored(LS_PHOTO_LABEL), cams[0]?.deviceId || '');
        const video = healDualPick(
          lite,
          readStored(LS_VIDEO),
          readStored(LS_VIDEO_LABEL),
          cams[1]?.deviceId || cams[0]?.deviceId || ''
        );
        if (photo.persist) storePick(LS_PHOTO, LS_PHOTO_LABEL, photo.id, labelOf(photo.id));
        if (video.persist) storePick(LS_VIDEO, LS_VIDEO_LABEL, video.id, labelOf(video.id));
        setPhotoDeviceId(photo.id);
        setVideoDeviceId(video.id);
        setMissing({ photo: photo.missing, video: video.missing });
      } catch {
        if (!cancelled) setPermissionError(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Keep the pickers' list current when a camera is plugged in or out (no
  // automatic switch: the operator picks it, never mid-session by itself).
  useEffect(() => {
    let on = true;
    const refresh = () => {
      void navigator.mediaDevices
        .enumerateDevices()
        .then((all) => {
          if (on) setDevices(all.filter((d) => d.kind === 'videoinput'));
        })
        .catch(() => undefined);
    };
    navigator.mediaDevices?.addEventListener?.('devicechange', refresh);
    return () => {
      on = false;
      navigator.mediaDevices?.removeEventListener?.('devicechange', refresh);
    };
  }, []);

  // Only an explicit pick is saved (with its label).
  const labelOf = useCallback((id: string) => devices.find((d) => d.deviceId === id)?.label ?? '', [devices]);
  const pickPhoto = useCallback(
    (id: string) => {
      setPhotoDeviceId(id);
      if (id) storePick(LS_PHOTO, LS_PHOTO_LABEL, id, labelOf(id));
      setMissing((m) => ({ ...m, photo: null }));
    },
    [labelOf]
  );
  const pickVideo = useCallback(
    (id: string) => {
      setVideoDeviceId(id);
      if (id) storePick(LS_VIDEO, LS_VIDEO_LABEL, id, labelOf(id));
      setMissing((m) => ({ ...m, video: null }));
    },
    [labelOf]
  );

  const deviceOptions = (fallbackLabel: string) =>
    devices.length > 0
      ? devices.map((d, i) => ({ value: d.deviceId, label: d.label || `Cámara ${i + 1}` }))
      : [{ value: '', label: fallbackLabel }];

  const photoLabel = devices.find((d) => d.deviceId === photoDeviceId)?.label || readStored(LS_PHOTO_LABEL) || null;
  const videoLabel = devices.find((d) => d.deviceId === videoDeviceId)?.label || readStored(LS_VIDEO_LABEL) || null;
  const sameCamera = Boolean(photoDeviceId) && photoDeviceId === videoDeviceId;
  const missingNotes = [
    missing.photo && `No se encontró la cámara de FOTOS «${missing.photo}»; se usa «${photoLabel ?? 'otra cámara'}».`,
    missing.video && `No se encontró la cámara de VIDEOS «${missing.video}»; se usa «${videoLabel ?? 'otra cámara'}».`
  ].filter((note): note is string => Boolean(note));

  // ---- Guards ----
  if (!activeEvent) {
    return (
      <Card>
        <EmptyState
          icon="events"
          title="Sin evento activo"
          description="Selecciona un evento para usar el modo doble."
          action={<Button icon="events" onClick={() => navigate('/eventos')}>Ir a Eventos</Button>}
        />
      </Card>
    );
  }
  if (!activeEvent.enablePhotos || !activeEvent.enableVideos) {
    return (
      <Card>
        <EmptyState
          icon="camera"
          title="El evento no tiene fotos y videos a la vez"
          description="El modo doble requiere un evento con sesión de fotos Y videos activados. Edita el evento para habilitar ambos."
          action={<Button icon="events" onClick={() => navigate('/eventos')}>Editar evento</Button>}
        />
      </Card>
    );
  }

  return (
    <div className="pb-dual">
      <Card title="Modo doble · fotos + videos a la vez" icon="camera">
        {permissionError ? (
          <StatusBadge tone="danger">No se pudo acceder a las cámaras. Revisa los permisos.</StatusBadge>
        ) : (
          <div className="pb-dual__cams">
            <Select
              label="Cámara de FOTOS"
              value={photoDeviceId}
              onChange={(e) => pickPhoto(e.target.value)}
              options={deviceOptions('Buscando cámaras…')}
            />
            <Select
              label="Cámara de VIDEOS"
              value={videoDeviceId}
              onChange={(e) => pickVideo(e.target.value)}
              options={deviceOptions('Buscando cámaras…')}
            />
            <div className="pb-dual__status">
              {sameCamera ? (
                <StatusBadge tone="warning">
                  <Icon name="warning" size={14} /> Misma cámara en ambos — usa dos distintas para grabar y fotografiar a la vez.
                </StatusBadge>
              ) : (
                <StatusBadge tone="success">
                  <Icon name="check" size={14} /> {devices.length} cámara(s) · una para fotos, otra para videos.
                </StatusBadge>
              )}
              {missingNotes.map((note) => (
                <StatusBadge key={note} tone="warning">
                  <Icon name="warning" size={14} /> {note} Conéctala y elígela de nuevo arriba.
                </StatusBadge>
              ))}
            </div>
          </div>
        )}
      </Card>

      <div className="pb-dual__grid">
        <section className="pb-dual__panel" aria-label="Sesión de fotos">
          <SessionScreen embedded cameraOverride={{ deviceId: photoDeviceId || null, label: photoLabel }} />
        </section>
        <section className="pb-dual__panel" aria-label="Grabación de video">
          <VideosScreen embedded deviceId={videoDeviceId} deviceLabel={videoLabel} />
        </section>
      </div>
    </div>
  );
}
