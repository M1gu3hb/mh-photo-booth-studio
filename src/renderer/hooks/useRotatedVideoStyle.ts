import { useEffect, useState, type CSSProperties } from 'react';
import { rotatedVideoStyle, type PreviewFit } from '@renderer/lib/camera/rotation';

/**
 * Returns a `wrapRef` (put on the preview container) and a `style` for the inner
 * <video> so the rotated video always fills the container exactly. For 90/270 it
 * measures the box and swaps the video's width/height, then rotates — no crop
 * artifacts, always upright. (Fase 21)
 *
 * `wrapRef` is a CALLBACK ref (REN-05): the container often mounts after the
 * first render (camera status, early-return guards), so the ResizeObserver is
 * (re)attached every time the element mounts or changes.
 */
export function useRotatedVideoStyle(
  rotation: number,
  mirror = false,
  zoom = 1,
  fit: PreviewFit = 'cover'
): {
  wrapRef: (el: HTMLDivElement | null) => void;
  style: CSSProperties;
} {
  const [wrapEl, setWrapEl] = useState<HTMLDivElement | null>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });

  useEffect(() => {
    if (!wrapEl) return;
    const measure = () =>
      setBox((prev) =>
        prev.w === wrapEl.clientWidth && prev.h === wrapEl.clientHeight
          ? prev
          : { w: wrapEl.clientWidth, h: wrapEl.clientHeight }
      );
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(wrapEl);
    return () => ro.disconnect();
  }, [wrapEl]);

  return { wrapRef: setWrapEl, style: rotatedVideoStyle(rotation, mirror, zoom, fit, box) };
}
