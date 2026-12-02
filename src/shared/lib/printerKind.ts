import type { PrinterKind } from '@shared/types/print';

/** Software "printers" that never put ink on paper (PDF/XPS/OneNote/Fax). */
const VIRTUAL_PATTERNS: readonly RegExp[] = [
  /onenote/i,
  /pdf/i,
  /\bxps\b/i,
  /\bfax\b/i,
  /document writer/i
];

/** Receipt / label printers (thermal paper, 58/80 mm rolls) — wrong for photos. */
const THERMAL_PATTERNS: readonly RegExp[] = [
  /\bpos\b/i,
  /\bpos-?\d/i,
  /thermal/i,
  /t[ée]rmica/i,
  /receipt/i,
  /recibo/i,
  /\b(58|80)\s?mm\b/i,
  /\btm-[tmuhlp]\d/i, // Epson TM-T20 / TM-m30 receipt series
  /\bxp-(58|80)/i, // Xprinter receipt models (not Epson XP-8700 photo)
  /zdesigner/i,
  /\blabel\b/i,
  /etiqueta/i
];

/**
 * Coarse, name-based classification so the UI and Diagnostics can warn before
 * a photo is sent to OneNote or a 58 mm receipt printer. Pure, unit tested.
 */
export function classifyPrinter(name: string): PrinterKind {
  if (VIRTUAL_PATTERNS.some((re) => re.test(name))) return 'virtual';
  if (THERMAL_PATTERNS.some((re) => re.test(name))) return 'thermal';
  return 'photo';
}

/** Spanish warning for a non-photo printer, or null when it looks fine. */
export function printerWarning(name: string): string | null {
  const kind = classifyPrinter(name);
  if (kind === 'virtual') return `"${name}" es una impresora virtual: no imprime en papel.`;
  if (kind === 'thermal') return `"${name}" parece una impresora térmica de recibos: no sirve para fotos.`;
  return null;
}
