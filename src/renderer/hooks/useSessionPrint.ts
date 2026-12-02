import { useCallback, useEffect, useRef, useState } from 'react';
import { useToast } from '@renderer/components/ui';
import { classifyPrinter } from '@shared/lib/printerKind';
import type { PrintSettings } from '@shared/types/print';
import { printSessionSheet, type SessionPrintInput, type SessionPrintOutcome } from '@renderer/lib/print/sessionPrint';
import { describePrintError } from '@renderer/lib/print/printOutcome';

const BUSY_TOAST_MS = 4000;

export interface UseSessionPrint {
  /**
   * Prints one session final the shared way and shows the outcome toast.
   * `onStart` runs synchronously once the print is accepted. Resolves null ONLY
   * when the request was dropped because another print is still in flight.
   */
  print: (input: SessionPrintInput, onStart?: () => void) => Promise<SessionPrintOutcome | null>;
  /** Session currently printing (null when idle). */
  busyId: string | null;
  isPrinting: boolean;
  /** Synchronous twin of `isPrinting` (true from the moment a print is accepted). */
  isPrintingNow: () => boolean;
  /** Configured direct printer, or null when prints are only saved as images. */
  directPrinter: string | null;
}

/**
 * Shared print state for SessionScreen (button + live 'print' command) and
 * HistoryScreen (Reimprimir). A ref guard drops a second press/command that
 * arrives before React re-renders, so one tap never prints twice; the drop is
 * announced with an info toast instead of being silent.
 */
export function useSessionPrint(): UseSessionPrint {
  const { notify } = useToast();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [settings, setSettings] = useState<PrintSettings | null>(null);
  const inFlightRef = useRef(false);

  useEffect(() => {
    let active = true;
    void window.photoBooth.print.getSettings().then((r) => {
      if (active && r.ok) setSettings(r.data);
    });
    return () => {
      active = false;
    };
  }, []);

  const print = useCallback(
    async (input: SessionPrintInput, onStart?: () => void): Promise<SessionPrintOutcome | null> => {
      if (inFlightRef.current) {
        notify({
          tone: 'info',
          title: 'Ya se está imprimiendo',
          message: 'Espera a que termine la impresión en curso.',
          durationMs: BUSY_TOAST_MS
        });
        return null;
      }
      inFlightRef.current = true;
      setBusyId(input.sessionId);
      onStart?.();
      try {
        const outcome = await printSessionSheet(input);
        notify(outcome.toast);
        return outcome;
      } catch {
        const toast = describePrintError(
          { userMessage: 'No se pudo imprimir.', action: 'La foto ya quedó guardada. Reintenta desde Historial.' },
          input.kind
        );
        notify(toast);
        return { toast, job: null };
      } finally {
        inFlightRef.current = false;
        setBusyId(null);
      }
    },
    [notify]
  );

  const isPrintingNow = useCallback(() => inFlightRef.current, []);

  // Same rule as resolvePrintPlan: a virtual/thermal printer never counts as direct.
  const saved = settings?.method === 'windows' ? settings.printerName : null;
  const directPrinter = saved && classifyPrinter(saved) === 'photo' ? saved : null;
  return { print, busyId, isPrinting: busyId !== null, isPrintingNow, directPrinter };
}
