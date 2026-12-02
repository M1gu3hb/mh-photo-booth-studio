import type { SheetPageGeometry } from '@main/services/print/sheetHtml';
import { clampCopies } from '@shared/lib/printPlan';
import { renderError, sendFailed } from './printErrors';

/**
 * Browser twin of the desktop's hidden print window (adapters.ts + sheetHtml.ts):
 * a new hidden same-origin srcdoc iframe per job showing ONLY the saved sheet,
 * one 4×6 page per copy, printed with Chrome's own print (silent with
 * --kiosk-printing, otherwise Chrome's preview where the operator presses Enter).
 */
export interface PrintFrameJob {
  sheet: Blob;
  geometry: SheetPageGeometry;
  copies: number;
}

/** Chrome blocks inside print() until its dialog closes; this only guards a lost 'afterprint'. */
export const AFTERPRINT_TIMEOUT_MS = 60_000;
/** A same-origin srcdoc with one local blob: image loads in milliseconds. */
const LOAD_TIMEOUT_MS = 30_000;

/** Same rotation math as sheetHtml imageCss: a landscape sheet is turned 90° onto the portrait page. */
function imageCss(g: SheetPageGeometry): string {
  if (!g.rotate) {
    return '.page img { display: block; width: 100%; height: 100%; object-fit: contain; }';
  }
  const left = (g.pageWidthIn - g.pageHeightIn) / 2;
  const top = (g.pageHeightIn - g.pageWidthIn) / 2;
  return (
    '.page img { position: absolute; display: block; object-fit: contain; ' +
    `width: ${g.pageHeightIn}in; height: ${g.pageWidthIn}in; left: ${left}in; top: ${top}in; ` +
    'transform: rotate(90deg); transform-origin: center center; }'
  );
}

const escapeAttr = (value: string): string => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/**
 * The print document: `@page` at the sheet's portrait size with no margin (so
 * Chrome prints edge to edge with no header or footer), a white page, and one
 * `.page` per copy (1..MAX_PRINT_COPIES) breaking after each but the last.
 */
export function buildPrintDocument(imageUrl: string, g: SheetPageGeometry, copies: number): string {
  const img = `<div class="page"><img src="${escapeAttr(imageUrl)}" alt=""></div>`;
  return [
    '<!doctype html>',
    '<html><head><meta charset="utf-8">',
    '<style>',
    `@page { size: ${g.pageWidthIn}in ${g.pageHeightIn}in; margin: 0; }`,
    'html, body { margin: 0; padding: 0; background: white; }',
    `.page { position: relative; width: ${g.pageWidthIn}in; height: ${g.pageHeightIn}in; overflow: hidden; break-after: page; }`,
    '.page:last-child { break-after: auto; }',
    imageCss(g),
    '</style></head>',
    `<body>${Array.from({ length: clampCopies(copies) }, () => img).join('')}</body></html>`
  ].join('\n');
}

function loaded(frame: HTMLIFrameElement): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(renderError('frame load timeout')), LOAD_TIMEOUT_MS);
    frame.addEventListener(
      'load',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true }
    );
  });
}

async function decodeAll(doc: Document): Promise<void> {
  const images = Array.from(doc.images);
  if (images.length === 0) throw renderError('no sheet image');
  try {
    await Promise.all(images.map((image) => image.decode()));
  } catch (err) {
    throw renderError(err instanceof Error ? err.name : 'decode');
  }
}

/** window.print(), resolved on 'afterprint' (or after the guard timeout). */
function printAndWait(win: Window): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const finish = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, AFTERPRINT_TIMEOUT_MS);
    win.addEventListener('afterprint', finish, { once: true });
    try {
      win.print();
    } catch (err) {
      clearTimeout(timer);
      reject(sendFailed(err instanceof Error ? err.name : 'print'));
    }
  });
}

/** Prints the sheet; throws a Spanish AppError when it cannot. Always removes the frame and its URL. */
export async function printFrame(job: PrintFrameJob): Promise<void> {
  const url = URL.createObjectURL(job.sheet);
  const frame = document.createElement('iframe');
  try {
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.title = 'Hoja de impresión';
    frame.style.cssText = 'position: fixed; right: 0; bottom: 0; width: 0; height: 0; border: 0; visibility: hidden;';
    const ready = loaded(frame);
    frame.srcdoc = buildPrintDocument(url, job.geometry, job.copies);
    document.body.appendChild(frame);
    await ready;
    const win = frame.contentWindow;
    const doc = frame.contentDocument;
    if (!win || !doc) throw renderError('frame has no document');
    await decodeAll(doc);
    await printAndWait(win);
  } finally {
    frame.remove();
    URL.revokeObjectURL(url);
  }
}
