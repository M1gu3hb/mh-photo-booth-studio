import { PRINT_TIMEOUT_CODE, PRINTER_STATUS_WARNING_CODE } from '@shared/constants/print';
import type { PrintPlan } from '@shared/lib/printPlan';
import type { PrintJobRecord } from '@shared/types/entities';
import type { PrintTestResult } from '@shared/types/print';

/** Toast payload (matches useToast().notify input). Pure module, unit tested. */
export interface PrintToast {
  tone: 'success' | 'warning' | 'danger' | 'info';
  title: string;
  message: string;
  durationMs: number;
}

export type PrintKind = 'print' | 'reprint';

/** Why an image-method job only saved a PNG (so the toast does not guess). */
export type ImageNote =
  | { reason: 'no-printer' }
  | { reason: 'chosen' }
  | { reason: 'blocked'; printer: string }
  | { reason: 'export' };

/** Long enough to read; warnings/errors stay longer than successes. */
const SUCCESS_MS = 5000;
const WARNING_MS = 9000;
const DANGER_MS = 10000;

const SETTINGS_HINT = 'Para imprimir directo, elige la impresora en Configuración → Impresora.';
const QUEUE_HINT = 'Si no sale, revisa que esté encendida y la cola de impresión de Windows.';

/** What the operator checks on the printed 4×6 test sheet (borderless-aware). */
export const TEST_SHEET_CHECK =
  'No debe quedar borde blanco. Es normal que se recorten 1–3 mm del borde (impresión sin bordes); ' +
  'las marcas de esquina deben verse completas.';

const NO_PRINTER: ImageNote = { reason: 'no-printer' };

export function copiesLabel(n: number): string {
  return n === 1 ? '1 copia' : `${n} copias`;
}

/** Quick-print plan → why the sheet was only saved as an image. */
export function imageNoteForPlan(plan: Pick<PrintPlan, 'imageReason' | 'blockedPrinter'>): ImageNote {
  if (plan.imageReason === 'blocked' && plan.blockedPrinter) return { reason: 'blocked', printer: plan.blockedPrinter };
  if (plan.imageReason === 'chosen') return { reason: 'chosen' };
  return NO_PRINTER;
}

type JobSummary = Pick<
  PrintJobRecord,
  'status' | 'method' | 'printerName' | 'copies' | 'layout' | 'errorCode' | 'errorMessage'
>;

function imageToast(image: ImageNote): PrintToast {
  switch (image.reason) {
    case 'blocked':
      return {
        tone: 'danger',
        title: `No se imprimió: "${image.printer}" no sirve para fotos`,
        message:
          'La hoja quedó guardada como imagen en exports. Elige la impresora fotográfica en Configuración → Impresora.',
        durationMs: DANGER_MS
      };
    case 'chosen':
      return {
        tone: 'warning',
        title: 'Hoja guardada como imagen en exports (no se imprimió)',
        message:
          'El método es "Solo guardar imagen (no imprime)". Para imprimir directo, cámbialo en Configuración → Impresora.',
        durationMs: WARNING_MS
      };
    case 'export':
      return {
        tone: 'info',
        title: 'Imagen PNG guardada en exports',
        message: 'No se imprimió: el método elegido es Exportar imagen (PNG).',
        durationMs: WARNING_MS
      };
    default:
      return {
        tone: 'warning',
        title: 'Hoja guardada como imagen en exports (no hay impresora configurada)',
        message: `No se imprimió nada. ${SETTINGS_HINT}`,
        durationMs: WARNING_MS
      };
  }
}

/**
 * Honest outcome text for a print job: never "lista/enviada" when only a PNG
 * was saved; a driver timeout is "sin confirmar" (it may still come out), not
 * a plain failure; "Enviado" means it reached the Windows queue.
 */
export function describePrintJob(job: JobSummary, kind: PrintKind, image: ImageNote = NO_PRINTER): PrintToast {
  if (job.status === 'failed') {
    if (job.errorCode === PRINT_TIMEOUT_CODE) {
      return {
        tone: 'warning',
        title: kind === 'reprint' ? 'Reimpresión sin confirmar' : 'Impresión sin confirmar',
        message: job.errorMessage ?? 'Revisa la cola de impresión de Windows antes de reimprimir.',
        durationMs: DANGER_MS
      };
    }
    return {
      tone: 'danger',
      title: kind === 'reprint' ? 'La reimpresión falló' : 'La impresión falló',
      message: job.errorMessage ?? 'No se pudo imprimir.',
      durationMs: DANGER_MS
    };
  }
  if (job.method === 'windows') {
    const lead = kind === 'reprint' ? 'Reimpresión enviada a' : 'Enviado a';
    const title = `${lead} ${job.printerName ?? 'la impresora'} · ${copiesLabel(job.copies)}`;
    if (job.errorCode === PRINTER_STATUS_WARNING_CODE && job.errorMessage) {
      return { tone: 'warning', title, message: job.errorMessage, durationMs: WARNING_MS };
    }
    return {
      tone: 'success',
      title,
      message:
        job.layout === '2-up' ? `Sale una hoja 4×6 con 2 por hoja: córtala a la mitad. ${QUEUE_HINT}` : QUEUE_HINT,
      durationMs: SUCCESS_MS
    };
  }
  if (job.method === 'pdf') {
    return {
      tone: 'success',
      title: 'PDF guardado en exports',
      message: 'No se imprimió: ábrelo e imprímelo desde el visor de PDF.',
      durationMs: WARNING_MS
    };
  }
  return imageToast(image);
}

/** Failure before/while creating the job (IPC error, missing final, sheet build). */
export function describePrintError(error: { userMessage: string; action: string }, kind: PrintKind): PrintToast {
  return {
    tone: 'danger',
    title: kind === 'reprint' ? 'No se pudo reimprimir' : 'No se pudo imprimir',
    message: `${error.userMessage} ${error.action}`.trim(),
    durationMs: DANGER_MS
  };
}

export function describeTestResult(result: PrintTestResult): PrintToast {
  if (result.method === 'windows') {
    return {
      tone: result.warning ? 'warning' : 'success',
      title: `Hoja de prueba enviada a ${result.printerName ?? 'la impresora'}`,
      message: result.warning ? `${result.warning} ${TEST_SHEET_CHECK}` : TEST_SHEET_CHECK,
      durationMs: WARNING_MS
    };
  }
  return {
    tone: 'warning',
    title: 'Hoja de prueba guardada como imagen (no hay impresora configurada)',
    message: `${result.savedPath ? `Archivo: ${result.savedPath}. ` : ''}${SETTINGS_HINT}`,
    durationMs: WARNING_MS
  };
}

/** Spanish queue label (Impresión → Cola) — never the raw 'completed' of a PNG export. */
export function printJobStatusLabel(job: Pick<PrintJobRecord, 'status' | 'method' | 'errorCode'>): string {
  switch (job.status) {
    case 'completed':
      if (job.method === 'windows') {
        return job.errorCode === PRINTER_STATUS_WARNING_CODE ? 'Enviada (revisar impresora)' : 'Enviada';
      }
      return job.method === 'pdf' ? 'PDF guardado' : 'Imagen guardada';
    case 'failed':
      return job.errorCode === PRINT_TIMEOUT_CODE ? 'Sin confirmar' : 'Falló';
    case 'sent':
      return 'Enviando…';
    case 'pending':
      return 'Pendiente';
    case 'rendering':
      return 'Preparando';
    case 'ready':
      return 'Lista';
    case 'canceled':
      return 'Cancelada';
    default:
      return job.status;
  }
}
