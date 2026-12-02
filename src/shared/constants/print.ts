import type { PrintSettings } from '@shared/types/print';

/** Print constants. Pixel sizes are at 300 DPI, portrait orientation. */
export const PRINT_DPI = 300;

export interface PaperSize {
  key: string;
  label: string;
  widthPx: number;
  heightPx: number;
}

export const PAPER_SIZES: PaperSize[] = [
  { key: '4x6', label: '4×6" (postal)', widthPx: 1200, heightPx: 1800 },
  { key: '2x6', label: 'Tira 2×6"', widthPx: 600, heightPx: 1800 },
  { key: 'letter', label: 'Carta', widthPx: 2550, heightPx: 3300 },
  { key: 'a4', label: 'A4', widthPx: 2480, heightPx: 3508 }
];

export function paperByKey(key: string): PaperSize {
  return PAPER_SIZES.find((p) => p.key === key) ?? PAPER_SIZES[0]!;
}

export const PRINT_METHODS = [
  { key: 'image', label: 'Exportar imagen (PNG)' },
  { key: 'pdf', label: 'Exportar PDF' },
  { key: 'windows', label: 'Imprimir (Windows)' }
] as const;

/** Strips per sheet. The builder packs them in the tightest rows×cols grid that
 * fills the paper (e.g. 8 → 4 cols × 2 rows), so more strips = less wasted paper. */
export const SHEET_LAYOUTS = [1, 2, 3, 4, 6, 8, 10, 12] as const;

export const MAX_PRINT_COPIES = 20;

/** print_jobs.error_code of a FAILED job whose driver never answered (it may still print). */
export const PRINT_TIMEOUT_CODE = 'PRINT_TIMEOUT';

/** print_jobs.error_code of a COMPLETED job: spooled, but Windows reported a printer problem. */
export const PRINTER_STATUS_WARNING_CODE = 'PRINTER_STATUS_WARNING';

/** Paper used by quick print / live 'print' / History reprint (photo inkjet 4×6). */
export const QUICK_PRINT_PAPER_KEY = '4x6';

/** 1 inch = 25 400 µm (Electron's webContents.print pageSize is in microns). */
export const MICRONS_PER_INCH = 25400;

/** Longest printer name accepted from the UI (Windows names are far shorter). */
export const MAX_PRINTER_NAME_LENGTH = 256;

/**
 * Safe defaults before the operator configures a printer: keep exporting the
 * sheet as a PNG in exports/ (nothing is sent to a random default printer).
 */
export const DEFAULT_PRINT_SETTINGS: PrintSettings = {
  printerName: null,
  method: 'image',
  layoutMode: 'auto',
  paperSource: 'driver'
};

export const DIRECT_PRINT_METHOD_OPTIONS = [
  { key: 'windows', label: 'Imprimir directo' },
  { key: 'image', label: 'Solo guardar imagen (no imprime)' }
] as const;

export const PRINT_LAYOUT_OPTIONS = [
  { key: 'auto', label: 'Automático (tira → 2, postal → 1)' },
  { key: '1-up', label: '1 por hoja' },
  { key: '2-up', label: '2 por hoja' }
] as const;

export const PAPER_SOURCE_OPTIONS = [
  { key: 'driver', label: 'El de Windows (recomendado)' },
  { key: 'sheet', label: 'Forzar 4×6 desde la app' }
] as const;
