import { MICRONS_PER_INCH, PRINT_DPI, paperByKey, QUICK_PRINT_PAPER_KEY } from '@shared/constants/print';
import type { Orientation } from '@shared/types/print';

/**
 * Pure page geometry + HTML for the hidden print window (no Electron imports so
 * it is unit-testable). The physical paper is always fed PORTRAIT (4×6 photo
 * paper in the inkjet tray); a landscape sheet is rotated 90° onto it, so the
 * Windows print call never needs `landscape: true`.
 */
export interface SheetPageGeometry {
  /** Portrait page size in inches (short edge = width). */
  pageWidthIn: number;
  pageHeightIn: number;
  /** The sheet image is landscape → rotate it 90° to fill the portrait page. */
  rotate: boolean;
  /** Same page in microns, for webContents.print({ pageSize }). */
  pageSizeMicrons: { width: number; height: number };
}

const SAFE_FILE_NAME = /^[A-Za-z0-9._-]+$/;

function roundInches(px: number): number {
  return Math.round((px / PRINT_DPI) * 10000) / 10000;
}

/**
 * Page geometry for a sheet of `widthPx`×`heightPx` (300 DPI). When the size is
 * unknown (retry could not read the saved PNG) it falls back to 4×6 in the
 * job's stored `orientation`, so a landscape sheet is still rotated to fill
 * the page instead of printing letterboxed.
 */
export function sheetPageGeometry(
  widthPx: number,
  heightPx: number,
  orientation: Orientation = 'portrait'
): SheetPageGeometry {
  const fallback = paperByKey(QUICK_PRINT_PAPER_KEY);
  const known = widthPx > 0 && heightPx > 0;
  const landscapeFallback = !known && orientation === 'landscape';
  const w = known ? widthPx : landscapeFallback ? fallback.heightPx : fallback.widthPx;
  const h = known ? heightPx : landscapeFallback ? fallback.widthPx : fallback.heightPx;
  const shortPx = Math.min(w, h);
  const longPx = Math.max(w, h);
  return {
    pageWidthIn: roundInches(shortPx),
    pageHeightIn: roundInches(longPx),
    rotate: w > h,
    pageSizeMicrons: {
      width: Math.round((shortPx / PRINT_DPI) * MICRONS_PER_INCH),
      height: Math.round((longPx / PRINT_DPI) * MICRONS_PER_INCH)
    }
  };
}

function imageCss(g: SheetPageGeometry): string {
  if (!g.rotate) {
    return 'img { display: block; width: 100%; height: 100%; object-fit: contain; }';
  }
  // Landscape image (long × short) centered on the portrait page, then rotated.
  const left = (g.pageWidthIn - g.pageHeightIn) / 2;
  const top = (g.pageHeightIn - g.pageWidthIn) / 2;
  return (
    'img { position: absolute; display: block; object-fit: contain; ' +
    `width: ${g.pageHeightIn}in; height: ${g.pageWidthIn}in; left: ${left}in; top: ${top}in; ` +
    'transform: rotate(90deg); transform-origin: center center; }'
  );
}

/**
 * Static page that shows ONLY the sheet PNG stored next to it (loaded with
 * loadFile — never as a multi-MB data: URL, which Chromium rejects above
 * 2 MiB). No scripts; the CSP forbids everything except that local image.
 */
export function buildSheetHtml(imageFileName: string, g: SheetPageGeometry): string {
  if (!SAFE_FILE_NAME.test(imageFileName) || imageFileName.includes('..')) {
    throw new Error(`Unsafe sheet file name: ${imageFileName}`);
  }
  return [
    '<!doctype html>',
    '<html><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src file:; style-src 'unsafe-inline'">`,
    '<style>',
    `@page { size: ${g.pageWidthIn}in ${g.pageHeightIn}in; margin: 0; }`,
    `html, body { margin: 0; padding: 0; width: ${g.pageWidthIn}in; height: ${g.pageHeightIn}in; overflow: hidden; background: white; }`,
    'body { position: relative; }',
    imageCss(g),
    '</style></head>',
    `<body><img src="${imageFileName}" alt=""></body></html>`
  ].join('\n');
}
