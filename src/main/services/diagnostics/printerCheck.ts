import { printerWarning } from '@shared/lib/printerKind';
import type { CheckStatus } from '@shared/types/diagnostics';
import type { PrintSettings } from '@shared/types/print';

export interface PrinterCheck {
  status: CheckStatus;
  detail: string;
}

/**
 * Diagnostics verdict for the CONFIGURED printer (not "any printer exists"):
 * missing / virtual / thermal → error; nothing configured → warn; Windows
 * reports it offline / sin papel / en pausa (`statusWarning`) → warn; an
 * installed photo printer → ok. "ok" only means Windows lists it: a switched-off
 * USB printer can still be listed as ready. Pure, unit tested.
 */
export function evaluatePrinterCheck(
  settings: PrintSettings,
  installed: string[],
  statusWarning: string | null = null
): PrinterCheck {
  const name = settings.printerName?.trim() || null;
  if (settings.method !== 'windows' || !name) {
    return {
      status: 'warn',
      detail: name
        ? `Solo se guarda la hoja como imagen (no se imprime). Activa "Imprimir directo" en Configuración → Impresora.`
        : 'Sin impresora configurada: las fotos solo se guardan como imagen en exports. Elígela en Configuración → Impresora.'
    };
  }
  if (!installed.includes(name)) {
    return {
      status: 'error',
      detail: `No se encuentra "${name}". Revisa que esté encendida, conectada y con su driver instalado.`
    };
  }
  const warning = printerWarning(name);
  if (warning) return { status: 'error', detail: warning };
  if (statusWarning) return { status: 'warn', detail: statusWarning };
  const paper =
    settings.paperSource === 'sheet' ? 'papel 4×6 forzado desde la app' : 'papel según Preferencias de Windows';
  return { status: 'ok', detail: `${name} · ${paper}` };
}
