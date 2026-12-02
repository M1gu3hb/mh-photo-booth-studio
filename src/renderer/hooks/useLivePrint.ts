import { useCallback, useRef, useState } from 'react';
import { useToast } from '@renderer/components/ui';
import type { SessionPrintInput, SessionPrintOutcome } from '@renderer/lib/print/sessionPrint';
import {
  canGuestPrint,
  livePrintStatus,
  printStatusFromJob,
  type SessionPrintMark
} from '@shared/lib/livePrint';
import type { LivePrintStatus } from '@shared/types/live';
import { useSessionPrint } from './useSessionPrint';

/** Who asked: the operator's button, or a guest/button box/phone live command. */
export type PrintSource = 'operator' | 'guest';

const INFO_TOAST_MS = 6000;

interface UseLivePrint {
  /** Print state of the session on screen (broadcast to the public view / phone). */
  status: LivePrintStatus;
  isPrinting: boolean;
  directPrinter: string | null;
  /**
   * Resolves with the outcome (its toast was already shown), or null when the
   * request was dropped (guest repeat, or another print still in flight).
   */
  print: (input: SessionPrintInput, source: PrintSource) => Promise<SessionPrintOutcome | null>;
  /** Synchronous reads for remote commands decided before React re-renders. */
  isPrintingNow: () => boolean;
  statusNow: (sessionId: string | null) => LivePrintStatus;
}

/**
 * SessionScreen print wrapper. A live 'print' command (public view tap, button
 * box, phone) prints each session at most once; the operator's Imprimir button
 * can still make a deliberate extra copy. The mark lives in a ref too, so two
 * commands that arrive before React re-renders cannot both pass the check.
 */
export function useLivePrint(sessionId: string | null): UseLivePrint {
  const { notify } = useToast();
  const sessionPrint = useSessionPrint();
  const [mark, setMark] = useState<SessionPrintMark | null>(null);
  const markRef = useRef<SessionPrintMark | null>(null);
  const { print: printSession, isPrintingNow } = sessionPrint;

  const print = useCallback(
    async (input: SessionPrintInput, source: PrintSource): Promise<SessionPrintOutcome | null> => {
      const id = input.sessionId;
      if (source === 'guest' && !canGuestPrint(markRef.current, id)) {
        const printing = livePrintStatus(markRef.current, id) === 'printing';
        notify({
          tone: 'info',
          title: printing ? 'Ya se está imprimiendo esta sesión' : 'Esta sesión ya se imprimió',
          message: 'Se ignoró el Imprimir del invitado. Para otra copia usa Imprimir aquí o Reimprimir en Historial.',
          durationMs: INFO_TOAST_MS
        });
        return null;
      }
      const update = (next: SessionPrintMark) => {
        markRef.current = next;
        setMark(next);
      };
      const outcome = await printSession(input, () => update({ sessionId: id, status: 'printing' }));
      if (outcome) update({ sessionId: id, status: printStatusFromJob(outcome.job) });
      return outcome;
    },
    [notify, printSession]
  );

  const statusNow = useCallback((id: string | null) => livePrintStatus(markRef.current, id), []);

  return {
    status: livePrintStatus(mark, sessionId),
    isPrinting: sessionPrint.isPrinting,
    directPrinter: sessionPrint.directPrinter,
    print,
    isPrintingNow,
    statusNow
  };
}
