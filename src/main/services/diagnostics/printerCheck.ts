import { printerWarning } from '@shared/lib/printerKind';
import type { CheckStatus } from '@shared/types/diagnostics';
import type { PrintSettings } from '@shared/types/print';

export interface PrinterCheck {
  status: CheckStatus;
  detail: string;
}

/**
 * Diagnostics verdict for the CONFIGURED printer (not "any printer exists"):
 * virtual / thermal (in any mode) or missing → error; nothing configured or
 * "Solo guardar imagen" with a photo printer → warn; Windows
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
  // A virtual/thermal printer is wrong in ANY mode: point to the photo printer,
  // never to "Imprimir directo" (that would send guests to POS-58/OneNote).
  const unsuitable = name ? printerWarning(name) : null;
  if (unsuitable) {
    return { status: 'error', detail: `${unsuitable} Elige la impresora fotográfica en Configuración → Impresora.` };
  }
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
  if (statusWarning) return { status: 'warn', detail: statusWarning };
  const paper =
    settings.paperSource === 'sheet' ? 'papel 4×6 forzado desde la app' : 'papel según Preferencias de Windows';
  return { status: 'ok', detail: `${name} · ${paper}` };
}
