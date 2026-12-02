import type { PrintJobRecord } from '@shared/types/entities';
import type { LivePrintStatus } from '@shared/types/live';

/** Last print of a session in this window (one session is on screen at a time). */
export interface SessionPrintMark {
  sessionId: string;
  status: LivePrintStatus;
}

/** Print status of `sessionId` ('idle' when it was never printed here). */
export function livePrintStatus(mark: SessionPrintMark | null, sessionId: string | null): LivePrintStatus {
  return mark !== null && sessionId !== null && mark.sessionId === sessionId ? mark.status : 'idle';
}

/**
 * A guest / button box / phone 'print' command prints a session AT MOST ONCE
 * (whatever the outcome): every extra tap would cost a 4×6 sheet and ink. The
 * operator's own Imprimir button and History → Reimprimir stay available for a
 * deliberate extra copy.
 */
export function canGuestPrint(mark: SessionPrintMark | null, sessionId: string | null): boolean {
  return sessionId !== null && livePrintStatus(mark, sessionId) === 'idle';
}

/** Finished job (or null = could not even create it) → status shown to the guest. */
export function printStatusFromJob(job: Pick<PrintJobRecord, 'status' | 'method'> | null): LivePrintStatus {
  if (!job || job.status === 'failed') return 'failed';
  return job.method === 'windows' ? 'sent' : 'saved';
}

/** Guest-facing text for the public view (null while not printed). */
export function publicPrintMessage(status: LivePrintStatus): string | null {
  switch (status) {
    case 'printing':
      return 'Imprimiendo tu foto…';
    case 'sent':
      return '¡Listo! Tu foto está saliendo de la impresora.';
    case 'saved':
      return 'Tu foto quedó guardada. Pide tu impresión al operador.';
    case 'failed':
      return 'No se pudo imprimir. Avisa al operador.';
    default:
      return null;
  }
}
