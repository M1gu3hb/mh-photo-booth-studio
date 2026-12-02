import { normalizeRotation, normalizeZoom } from './rotation';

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
