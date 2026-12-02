import { useCallback, useState } from 'react';
import { nextRotation, normalizeRotation, normalizeZoom } from '@renderer/lib/camera/rotation';

const KEYS = { rotation: 'pb.rot.photo', zoom: 'pb.zoom.photo', mirror: 'pb.mirror.photo' } as const;

export interface PhotoCameraFraming {
  rotation: number;
  zoom: number;
  mirror: boolean;
  rotate: () => void;
  applyZoom: (value: number) => void;
  toggleMirror: () => void;
}

/**
 * Photo camera rotation (Fase 21, landscape-only virtual cams like iVCam), zoom
 * and horizontal flip (Fase A), remembered on this PC. Preview, public view and
 * saved photo all follow them ("what you see is what you get"); the mirror is
 * OFF by default (feed shown as-is). Extracted from SessionScreen unchanged.
 */
export function usePhotoCameraFraming(): PhotoCameraFraming {
  const [rotation, setRotation] = useState<number>(() =>
    normalizeRotation(Number(localStorage.getItem(KEYS.rotation)) || 0)
  );
  const [zoom, setZoom] = useState<number>(() => normalizeZoom(Number(localStorage.getItem(KEYS.zoom)) || 1));
  const [mirror, setMirror] = useState<boolean>(() => localStorage.getItem(KEYS.mirror) === '1');

  const rotate = useCallback(() => {
    setRotation((r) => {
      const next = nextRotation(r);
      localStorage.setItem(KEYS.rotation, String(next));
      return next;
    });
  }, []);
  const applyZoom = useCallback((value: number) => {
    const z = normalizeZoom(value);
    setZoom(z);
    localStorage.setItem(KEYS.zoom, String(z));
  }, []);
  const toggleMirror = useCallback(() => {
    setMirror((m) => {
      const next = !m;
      localStorage.setItem(KEYS.mirror, next ? '1' : '0');
      return next;
    });
  }, []);

  return { rotation, zoom, mirror, rotate, applyZoom, toggleMirror };
}
