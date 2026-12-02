/**
 * Camera rotation (Fase 21). Virtual cameras like iVCam always output landscape,
 * so when the phone is held vertical the scene comes in sideways. Rotating fixes
 * both the live preview AND the saved photo/recorded video.
 */
export type Rotation = 0 | 90 | 180 | 270;

/** 'cover' fills the box (operator preview, rot 0); 'contain' always shows the whole frame. */
export type PreviewFit = 'cover' | 'contain';

/** Inline style of a preview <video> (DOM-free so it is unit-tested; a React CSSProperties subset). */
export interface PreviewVideoStyle {
  position: 'absolute';
  top?: string;
  left?: string;
  inset?: number;
  width: string;
  height: string;
  maxWidth?: string;
  objectFit: PreviewFit;
  transform: string;
}

export function normalizeRotation(value: number): Rotation {
  const r = ((Math.round(value / 90) * 90) % 360 + 360) % 360;
  return (r === 90 || r === 180 || r === 270 ? r : 0) as Rotation;
}

export function nextRotation(value: number): Rotation {
  return normalizeRotation(value + 90);
}

export function isSwapped(rotation: number): boolean {
  const r = normalizeRotation(rotation);
  return r === 90 || r === 270;
}

/** True if the rotation turns a landscape source into portrait output. */
export function rotationLabel(rotation: number): string {
  const r = normalizeRotation(rotation);
  return r === 0 ? '0°' : `${r}°`;
}

/** Clamp a zoom factor to a sane range (1 = whole frame, no crop). */
export function normalizeZoom(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(3, Math.max(1, Math.round(value * 100) / 100));
}

/**
 * Inline style for a preview <video> inside a measured box. For 90/270 the
 * video is sized to the SWAPPED box (h × w) and rotated, so the whole rotated
 * frame fills the box with no crop; until the box is measured (w = 0) it falls
 * back to an inset/contain rotation. Same transform order as rotatedFrameCanvas.
 */
export function rotatedVideoStyle(
  rotation: number,
  mirror: boolean,
  zoom: number,
  fit: PreviewFit,
  box: { w: number; h: number }
): PreviewVideoStyle {
  const rot = normalizeRotation(rotation);
  const swap = rot === 90 || rot === 270;
  const z = Number.isFinite(zoom) ? Math.min(3, Math.max(1, zoom)) : 1;
  // scaleX carries both the mirrored selfie preview and the zoom factor.
  const scale = `scale(${mirror ? -z : z}, ${z})`;
  if (swap && box.w > 0) {
    return {
      position: 'absolute',
      top: '50%',
      left: '50%',
      width: `${box.h}px`,
      height: `${box.w}px`,
      maxWidth: 'none',
      // contain = keep the WHOLE rotated frame visible (no crop).
      objectFit: 'contain',
      transform: `translate(-50%, -50%) rotate(${rot}deg) ${scale}`
    };
  }
  return {
    position: 'absolute',
    inset: 0,
    width: '100%',
    height: '100%',
    // 'contain' always shows the whole frame; 'cover' (operator preview) fills the
    // box for rot 0 and falls back to contain when rotated.
    objectFit: fit === 'contain' ? 'contain' : rot === 0 ? 'cover' : 'contain',
    transform: `rotate(${rot}deg) ${scale}`
  };
}
