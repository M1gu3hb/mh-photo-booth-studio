/**
 * Camera rotation (Fase 21). Virtual cameras like iVCam always output landscape,
 * so when the phone is held vertical the scene comes in sideways. Rotating fixes
 * both the live preview AND the saved photo/recorded video.
 */
export type Rotation = 0 | 90 | 180 | 270;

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
 * Draws a video frame into a NEW canvas rotated by `rotation`. For 90/270 the
 * canvas swaps to portrait so the WHOLE frame is kept (no crop). `zoom` (≥1)
 * scales the content in, cropping toward the center. `mirror` flips the frame
 * horizontally (some sources — front/virtual cameras — deliver a mirrored feed).
 * The transform order matches the live preview (see useRotatedVideoStyle) so the
 * saved frame is identical to what the operator sees. Used for photo capture.
 */
export function rotatedFrameCanvas(
  source: HTMLVideoElement,
  rotation: number,
  zoom = 1,
  mirror = false
): HTMLCanvasElement {
  const rot = normalizeRotation(rotation);
  const z = normalizeZoom(zoom);
  const vw = source.videoWidth;
  const vh = source.videoHeight;
  const swap = rot === 90 || rot === 270;
  const canvas = document.createElement('canvas');
  canvas.width = swap ? vh : vw;
  canvas.height = swap ? vw : vh;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No se pudo crear el lienzo de captura.');
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((rot * Math.PI) / 180);
  // scaleX carries both the horizontal mirror and the zoom factor (scaleY = zoom).
  if (mirror || z !== 1) ctx.scale(mirror ? -z : z, z);
  ctx.drawImage(source, -vw / 2, -vh / 2, vw, vh);
  return canvas;
}
