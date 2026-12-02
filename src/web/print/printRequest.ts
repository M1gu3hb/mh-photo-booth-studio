import { AppError } from '@shared/errors/appError';
import { clampCopies, parsePrintSettingsPatch } from '@shared/lib/printPlan';
import type { Orientation, PrintMethod, PrintRequest, PrintSettings, PrintTestRequest } from '@shared/types/print';

/**
 * Ports of the argument checks in src/main/ipc/print.handlers.ts (requireId,
 * asPrintRequest, asSettingsPatch, asTestRequest), with identical Spanish messages.
 */

export function requirePrintArg(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new AppError({
      code: 'INVALID_ARGUMENT',
      message: `${field} required`,
      userMessage: 'Falta un dato requerido.',
      action: 'Reintenta.',
      severity: 'medium',
      module: 'print'
    });
  }
  return value;
}

export function asPrintRequest(raw: unknown): PrintRequest {
  const r = (raw ?? {}) as Record<string, unknown>;
  const method: PrintMethod = r.method === 'pdf' ? 'pdf' : r.method === 'windows' ? 'windows' : 'image';
  const orientation: Orientation = r.orientation === 'landscape' ? 'landscape' : 'portrait';
  if (!(r.sheetBytes instanceof ArrayBuffer)) {
    throw new AppError({
      code: 'PRINT_RENDER_FAILED',
      message: 'sheetBytes missing',
      userMessage: 'No se pudo preparar la hoja de impresión.',
      action: 'Reintenta la impresión.',
      severity: 'high',
      module: 'print'
    });
  }
  return {
    eventId: requirePrintArg(r.eventId, 'eventId'),
    sessionId: typeof r.sessionId === 'string' && r.sessionId ? r.sessionId : null,
    sheetSessions: Array.isArray(r.sheetSessions) ? (r.sheetSessions as string[]) : [],
    printerName: typeof r.printerName === 'string' && r.printerName ? r.printerName : null,
    method,
    paperSize: typeof r.paperSize === 'string' ? r.paperSize : '4x6',
    orientation,
    layout: typeof r.layout === 'string' ? r.layout : '1-up',
    // 1..MAX_PRINT_COPIES: a typo in a copies field must never reach a real printer.
    copies: clampCopies(r.copies),
    sheetBytes: r.sheetBytes,
    sheetWidth: typeof r.sheetWidth === 'number' ? r.sheetWidth : 0,
    sheetHeight: typeof r.sheetHeight === 'number' ? r.sheetHeight : 0
  };
}

export function asSettingsPatch(raw: unknown): Partial<PrintSettings> {
  const parsed = parsePrintSettingsPatch(raw);
  if (!parsed.ok) {
    throw new AppError({
      code: 'INVALID_SETTINGS',
      message: `print settings: ${parsed.reason}`,
      userMessage: 'No se pudo guardar la configuración de la impresora.',
      action: 'Revisa los valores e intenta de nuevo.',
      severity: 'medium',
      module: 'print'
    });
  }
  return parsed.patch;
}

export function asTestRequest(raw: unknown): PrintTestRequest {
  const r = (raw ?? {}) as Record<string, unknown>;
  const width = typeof r.sheetWidth === 'number' && r.sheetWidth > 0 ? r.sheetWidth : 0;
  const height = typeof r.sheetHeight === 'number' && r.sheetHeight > 0 ? r.sheetHeight : 0;
  if (!(r.sheetBytes instanceof ArrayBuffer) || r.sheetBytes.byteLength === 0 || !width || !height) {
    throw new AppError({
      code: 'PRINT_RENDER_FAILED',
      message: 'test sheet payload invalid',
      userMessage: 'No se pudo preparar la hoja de prueba.',
      action: 'Vuelve a intentarlo.',
      severity: 'medium',
      module: 'print'
    });
  }
  return { sheetBytes: r.sheetBytes, sheetWidth: width, sheetHeight: height };
}
