import {
  DEFAULT_PRINT_SETTINGS,
  MAX_PRINT_COPIES,
  MAX_PRINTER_NAME_LENGTH,
  QUICK_PRINT_PAPER_KEY,
  paperByKey
} from '@shared/constants/print';
import { classifyPrinter } from '@shared/lib/printerKind';
import { computeStripGrid, sheetSpacing } from '@shared/lib/sheet';
import type {
  DirectPrintMethod,
  Orientation,
  PaperSource,
  PrintLayoutSetting,
  PrintSettings
} from '@shared/types/print';

/**
 * Why a quick print only saved the sheet as an image (drives the toast text):
 *  - 'no-printer': nothing configured (or "Imprimir directo" without a printer);
 *  - 'chosen':     a printer is saved but the method is "Solo guardar imagen";
 *  - 'blocked':    the saved printer is virtual/thermal (OneNote, POS-58…).
 */
export type ImageReason = 'no-printer' | 'chosen' | 'blocked';

/** Template/final-image shape the resolver needs (dims of the composed final). */
export interface PrintFormatInfo {
  formatLabel?: string | null;
  widthPx: number;
  heightPx: number;
}

/** Everything quick print / live 'print' / History reprint need to print the same way. */
export interface PrintPlan {
  method: DirectPrintMethod;
  printerName: string | null;
  paperKey: typeof QUICK_PRINT_PAPER_KEY;
  orientation: Orientation;
  layout: '1-up' | '2-up';
  copies: number;
  cellCount: 1 | 2;
  /** The operator chose direct printing but it could not be used → image. */
  fellBackToImage: boolean;
  /** Saved printer refused because it cannot print photos (virtual/thermal), else null. */
  blockedPrinter: string | null;
  /** Why the sheet is only saved as an image (null when it goes to the printer). */
  imageReason: ImageReason | null;
}

/** width/height at or below this (or its inverse at or above) counts as a strip (2×6 = 0.33). */
export const STRIP_MAX_ASPECT = 0.5;

const STRIP_LABELS = new Set(['vertical_strip', 'strip']);
const METHODS: readonly DirectPrintMethod[] = ['windows', 'image'];
const LAYOUTS: readonly PrintLayoutSetting[] = ['auto', '1-up', '2-up'];
const PAPER_SOURCES: readonly PaperSource[] = ['driver', 'sheet'];

/**
 * True for 2×6-style strips (vertical or horizontal). The real aspect ratio wins
 * over the label because the editor defaults new templates to 'vertical_strip'
 * even when they are 2:3 postcards. The label is only a fallback without dims.
 */
export function isStripFormat(format: PrintFormatInfo): boolean {
  const { widthPx, heightPx } = format;
  if (widthPx > 0 && heightPx > 0) {
    const ratio = widthPx / heightPx;
    return ratio <= STRIP_MAX_ASPECT || ratio >= 1 / STRIP_MAX_ASPECT;
  }
  return STRIP_LABELS.has((format.formatLabel ?? '').toLowerCase());
}

/** Event copies → integer in 1..MAX_PRINT_COPIES (garbage → 1). */
export function clampCopies(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 1;
  return Math.min(MAX_PRINT_COPIES, Math.max(1, Math.floor(value)));
}

/** Largest cell (px²) the sheet builder would give `count` images of `aspect`. */
function cellArea(sheetW: number, sheetH: number, count: number, aspect: number): number {
  const { margin, gap } = sheetSpacing(sheetW, sheetH);
  const grid = computeStripGrid(sheetW, sheetH, count, aspect, margin, gap);
  return grid.cellWidth * grid.cellHeight;
}

/** Picks the 4×6 orientation that makes each image biggest (ties → portrait). */
function bestOrientation(format: PrintFormatInfo | null, cellCount: number): Orientation {
  if (!format || format.widthPx <= 0 || format.heightPx <= 0) return 'portrait';
  const paper = paperByKey(QUICK_PRINT_PAPER_KEY);
  const aspect = format.widthPx / format.heightPx;
  const portrait = cellArea(paper.widthPx, paper.heightPx, cellCount, aspect);
  const landscape = cellArea(paper.heightPx, paper.widthPx, cellCount, aspect);
  return landscape > portrait ? 'landscape' : 'portrait';
}

/**
 * Resolves how a single session final is printed from the persistent printer
 * settings + the final's format + the event's default copies. Pure, unit tested.
 * Orientation only describes the sheet image; the adapter always feeds a
 * portrait 4×6 page (landscape sheets are rotated onto it).
 *
 * Guest photos NEVER go to a virtual (OneNote/PDF) or thermal receipt printer
 * (POS-58): the plan falls back to the image export and names the printer, the
 * same rule the 4×6 test sheet applies.
 */
export function resolvePrintPlan(
  settings: PrintSettings,
  format: PrintFormatInfo | null,
  defaultCopies: number
): PrintPlan {
  const printerName = settings.printerName?.trim() || null;
  const wantsDirect = settings.method === 'windows';
  const blocked = wantsDirect && printerName !== null && classifyPrinter(printerName) !== 'photo';
  const direct = wantsDirect && printerName !== null && !blocked;
  const imageReason: ImageReason | null = direct
    ? null
    : blocked
      ? 'blocked'
      : !wantsDirect && printerName !== null
        ? 'chosen'
        : 'no-printer';

  const strip = format ? isStripFormat(format) : false;
  const cellCount: 1 | 2 =
    settings.layoutMode === '2-up' ? 2 : settings.layoutMode === '1-up' ? 1 : strip ? 2 : 1;

  return {
    method: direct ? 'windows' : 'image',
    printerName: direct ? printerName : null,
    paperKey: QUICK_PRINT_PAPER_KEY,
    orientation: bestOrientation(format, cellCount),
    layout: cellCount === 2 ? '2-up' : '1-up',
    copies: clampCopies(defaultCopies),
    cellCount,
    fellBackToImage: wantsDirect && !direct,
    blockedPrinter: blocked ? printerName : null,
    imageReason
  };
}

/** Windows queue name without the "(Copia N)" / "(Copy N)" suffix it adds per extra USB port. */
function queueBase(name: string): string {
  return name.replace(/\s*\((?:Copia|Copy)\s*\d+\)\s*$/i, '').trim();
}

/**
 * Printer for "Reintentar" of a failed direct-print job:
 *  - the configured printer is the SAME printer under another queue ("… (Copia 1)"
 *    after a USB port change, or back to the original) → use the configured
 *    queue, even while Windows still lists the old one (it always does: that is
 *    why Windows named the new queue "(Copia 1)");
 *  - otherwise keep the job's printer while Windows still lists it;
 *  - if it vanished, use the configured printer when it is installed and
 *    photo-capable. Otherwise keep the old name (the retry then fails clearly).
 */
export function chooseRetryPrinter(
  jobPrinter: string | null,
  configured: string | null,
  installed: readonly string[]
): string | null {
  if (
    jobPrinter &&
    configured &&
    configured !== jobPrinter &&
    queueBase(configured) === queueBase(jobPrinter) &&
    installed.includes(configured) &&
    classifyPrinter(configured) === 'photo'
  ) {
    return configured;
  }
  if (jobPrinter && installed.includes(jobPrinter)) return jobPrinter;
  if (configured && installed.includes(configured) && classifyPrinter(configured) === 'photo') return configured;
  return jobPrinter;
}

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

/** Stored (string) values → valid settings; anything corrupt becomes the safe default. */
export function normalizePrintSettings(raw: {
  printerName?: unknown;
  method?: unknown;
  layoutMode?: unknown;
  paperSource?: unknown;
}): PrintSettings {
  const name = typeof raw.printerName === 'string' ? raw.printerName.trim() : '';
  return {
    printerName: name.length > 0 ? name.slice(0, MAX_PRINTER_NAME_LENGTH) : null,
    method: pick(raw.method, METHODS, DEFAULT_PRINT_SETTINGS.method),
    layoutMode: pick(raw.layoutMode, LAYOUTS, DEFAULT_PRINT_SETTINGS.layoutMode),
    paperSource: pick(raw.paperSource, PAPER_SOURCES, DEFAULT_PRINT_SETTINGS.paperSource)
  };
}

export type PrintSettingsPatchResult =
  | { ok: true; patch: Partial<PrintSettings> }
  | { ok: false; reason: string };

/** Validates a settings patch coming over IPC (fail fast, no silent coercion). */
export function parsePrintSettingsPatch(input: unknown): PrintSettingsPatchResult {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { ok: false, reason: 'payload must be an object' };
  }
  const raw = input as Record<string, unknown>;
  const patch: Partial<PrintSettings> = {};

  if ('printerName' in raw) {
    const value = raw.printerName;
    if (value === null || value === '') {
      patch.printerName = null;
    } else if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed.length > MAX_PRINTER_NAME_LENGTH) return { ok: false, reason: 'printerName too long' };
      patch.printerName = trimmed.length > 0 ? trimmed : null;
    } else {
      return { ok: false, reason: 'printerName must be a string or null' };
    }
  }
  if ('method' in raw) {
    if (!METHODS.includes(raw.method as DirectPrintMethod)) return { ok: false, reason: 'invalid method' };
    patch.method = raw.method as DirectPrintMethod;
  }
  if ('layoutMode' in raw) {
    if (!LAYOUTS.includes(raw.layoutMode as PrintLayoutSetting)) return { ok: false, reason: 'invalid layoutMode' };
    patch.layoutMode = raw.layoutMode as PrintLayoutSetting;
  }
  if ('paperSource' in raw) {
    if (!PAPER_SOURCES.includes(raw.paperSource as PaperSource)) return { ok: false, reason: 'invalid paperSource' };
    patch.paperSource = raw.paperSource as PaperSource;
  }
  return { ok: true, patch };
}
