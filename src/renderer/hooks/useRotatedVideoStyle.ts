import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { normalizeRotation } from '@renderer/lib/camera/rotation';

/**
 * Returns a `wrapRef` (put on the preview container) and a `style` for the inner
 * <video> so the rotated video always fills the container exactly. For 90/270 it
 * measures the box and swaps the video's width/height, then rotates — no crop
 * artifacts, always upright. (Fase 21)
 */
export function useRotatedVideoStyle(
  rotation: number,
  mirror = false,
  zoom = 1,
  fit: 'cover' | 'contain' = 'cover'
): {
  wrapRef: RefObject<HTMLDivElement>;
  style: CSSProperties;
} {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const rot = normalizeRotation(rotation);
  const swap = rot === 90 || rot === 270;
  const z = Number.isFinite(zoom) ? Math.min(3, Math.max(1, zoom)) : 1;
  // scaleX carries both the mirrored selfie preview and the zoom factor.
  const sx = mirror ? -z : z;
  const scale = `scale(${sx}, ${z})`;

  const style: CSSProperties =
    swap && box.w > 0
      ? {
          position: 'absolute',
          top: '50%',
          left: '50%',
          width: `${box.h}px`,
          height: `${box.w}px`,
          maxWidth: 'none',
          // contain = keep the WHOLE rotated frame visible (no crop).
          objectFit: 'contain',
          transform: `translate(-50%, -50%) rotate(${rot}deg) ${scale}`
        }
      : {
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          // 'contain' (public view) always shows the whole frame; 'cover' (operator
          // preview) fills the box for rot 0 and falls back to contain when rotated.
          objectFit: fit === 'contain' ? 'contain' : rot === 0 ? 'cover' : 'contain',
          transform: `rotate(${rot}deg) ${scale}`
        };

  return { wrapRef, style };
}
