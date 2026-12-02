export type PrintMethod = 'image' | 'pdf' | 'windows';
export type Orientation = 'portrait' | 'landscape';

export interface PrinterInfo {
  name: string;
  displayName: string;
  isDefault: boolean;
  /**
   * Windows PRINTER_INFO_2.Status bits (0 = ready), best effort; undefined off
   * Windows. See printerStatus.ts — never proof that the printer is on.
   */
  status?: number;
}

/** Sent from the renderer (which builds the sheet PNG) to the print service. */
export interface PrintRequest {
  eventId: string;
  /** Primary session (single-session sheet/reprint), or null for multi-session. */
  sessionId: string | null;
  /** All session ids included on the sheet (recorded on the job). */
  sheetSessions: string[];
  printerName: string | null;
  method: PrintMethod;
  paperSize: string;
  orientation: Orientation;
  /** e.g. "1-up".."4-up". */
  layout: string;
  copies: number;
  sheetBytes: ArrayBuffer;
  sheetWidth: number;
  sheetHeight: number;
}

/**
 * Methods the operator can pick as the persistent default (quick print, live
 * 'print' command, History reprint). 'pdf' stays a manual /impresion option.
 */
export type DirectPrintMethod = 'windows' | 'image';

/** Sheet arrangement for quick print: 'auto' = strip → 2 per 4×6, postcard → 1. */
export type PrintLayoutSetting = 'auto' | '1-up' | '2-up';

/**
 * Where the paper size comes from when printing through Windows:
 *  - 'driver': the printer's default paper (set in Windows "Preferencias de
 *    impresión" to 4×6 / 10×15 cm sin bordes). No pageSize is sent.
 *  - 'sheet':  the app forces the sheet size (pageSize in microns).
 */
export type PaperSource = 'driver' | 'sheet';

/** Persistent printer configuration (settings table, key/value). */
export interface PrintSettings {
  printerName: string | null;
  method: DirectPrintMethod;
  layoutMode: PrintLayoutSetting;
  paperSource: PaperSource;
}

/** Test sheet built by the renderer (Configuración → Impresora). */
export interface PrintTestRequest {
  sheetBytes: ArrayBuffer;
  sheetWidth: number;
  sheetHeight: number;
}

export interface PrintTestResult {
  method: DirectPrintMethod;
  printerName: string | null;
  /** Data-root-relative path of the exported PNG (image method), else null. */
  savedPath: string | null;
  /** Sent, but Windows reports a printer problem (offline, sin papel…), else null. */
  warning: string | null;
}

/** Coarse printer classification used for warnings (name heuristics). */
export type PrinterKind = 'photo' | 'virtual' | 'thermal';
