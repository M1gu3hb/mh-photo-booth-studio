import { AppError } from '@shared/errors/appError';

/**
 * Spanish print errors. Texts shared with the desktop are copied from
 * src/main/services/print/{PrintService,adapters}.ts; the rest are browser-only
 * (Chrome prints through its own dialog, there is no Windows printer list).
 */

function printError(code: string, message: string, userMessage: string, action: string): AppError {
  return new AppError({ code, message, userMessage, action, severity: 'high', module: 'print' });
}

/** The browser cannot render a PDF silently: Chrome's dialog has "Guardar como PDF". */
export const pdfUnsupported = (): AppError =>
  printError(
    'PRINT_METHOD_UNSUPPORTED',
    'pdf method is not available in the browser build',
    'En la versión web usa Imprimir y elige "Guardar como PDF".',
    'Cambia el método a Imprimir.'
  );

export const jobNotFound = (): AppError =>
  new AppError({
    code: 'PRINT_JOB_NOT_FOUND',
    message: 'job missing',
    userMessage: 'No se encontró el trabajo de impresión.',
    action: 'Genera la impresión de nuevo.',
    severity: 'medium',
    module: 'print'
  });

export const sheetMissing = (): AppError =>
  printError(
    'PRINT_SHEET_FAILED',
    'sheet file missing',
    'No se encontró la hoja de impresión guardada.',
    'Vuelve a generar la impresión desde la sesión.'
  );

export const printerNotSelected = (): AppError =>
  printError(
    'PRINTER_NOT_SELECTED',
    'No printer selected',
    'No hay impresora configurada.',
    'Elige la impresora en Configuración → Impresora.'
  );

/** The sheet image could not be loaded or decoded in the print frame. */
export const renderError = (reason: string): AppError =>
  printError(
    'PRINT_RENDER_FAILED',
    `Sheet render failed: ${reason}`,
    'No se pudo preparar la hoja de impresión.',
    'La foto ya quedó guardada. Reintenta; si sigue, elige "Solo guardar imagen (no imprime)" en Configuración → Impresora.'
  );

/** window.print() itself failed. */
export const sendFailed = (reason: string): AppError =>
  printError(
    'PRINT_SEND_FAILED',
    `print() failed: ${reason}`,
    'Chrome no pudo abrir la impresión.',
    'Revisa la impresora y vuelve a intentar. La foto ya quedó guardada: reimprímela desde Historial.'
  );

/** Anything else that stops a job (never shown raw). */
export const printFailed = (): AppError =>
  printError(
    'PRINT_FAILED',
    'print job failed',
    'No se pudo imprimir.',
    'La foto ya quedó guardada: reimprímela desde Historial.'
  );

export const printerNotSuitable = (printerName: string, warning: string): AppError =>
  new AppError({
    code: 'PRINTER_NOT_SUITABLE',
    message: `test sheet refused for non-photo printer "${printerName}"`,
    userMessage: warning,
    action: 'Elige la impresora fotográfica en Configuración → Impresora.',
    severity: 'medium',
    module: 'print'
  });

export const testFailed = (): AppError =>
  printError(
    'PRINT_FAILED',
    'test sheet failed',
    'No se pudo imprimir la hoja de prueba.',
    'Revisa la impresora y vuelve a intentar.'
  );

/** A job failure as an AppError (unknown errors become PRINT_FAILED). */
export const asPrintFailure = (err: unknown): AppError => (err instanceof AppError ? err : printFailed());

/** Text stored on a failed job, as PrintService.failureText builds it. */
export function failureText(err: unknown): { code: string; text: string } {
  const failure = asPrintFailure(err);
  return { code: failure.code, text: `${failure.userMessage} ${failure.action}`.trim() };
}
