import { DEFAULT_PRINT_SETTINGS } from '@shared/constants/print';
import { resolvePrintPlan, type PrintFormatInfo } from '@shared/lib/printPlan';
import type { EventRecord, PrintJobRecord } from '@shared/types/entities';
import { buildSheet } from '@renderer/lib/composition/buildSheet';
import { loadImage } from '@renderer/lib/composition/loadImage';
import {
  describePrintError,
  describePrintJob,
  imageNoteForPlan,
  type PrintKind,
  type PrintToast
} from './printOutcome';

export interface SessionPrintInput {
  event: Pick<EventRecord, 'id' | 'defaultCopies'>;
  sessionId: string;
  kind: PrintKind;
}

export interface SessionPrintOutcome {
  toast: PrintToast;
  job: PrintJobRecord | null;
}

const SHEET_ERROR = {
  userMessage: 'No se pudo preparar la hoja de impresión.',
  action: 'La foto ya quedó guardada. Reintenta desde Historial.'
};

/** Real size of the composed final (equals its template), so 'auto' layout is exact. */
async function measureFinal(url: string): Promise<PrintFormatInfo | null> {
  try {
    const img = await loadImage(url);
    return { widthPx: img.naturalWidth, heightPx: img.naturalHeight };
  } catch {
    return null;
  }
}

/**
 * THE single print path for one session final: SessionScreen "Imprimir", the
 * live 'print' command (auto mode / public view / phone) and History
 * "Reimprimir". Reads the saved printer settings fresh every time, resolves the
 * plan (printer, method, 4×6 layout, copies), builds the sheet, records + sends
 * the job, and returns an honest toast. Never throws.
 */
export async function printSessionSheet(input: SessionPrintInput): Promise<SessionPrintOutcome> {
  const { event, sessionId, kind } = input;
  const [finalRes, settingsRes] = await Promise.all([
    window.photoBooth.sessions.getFinal(sessionId),
    window.photoBooth.print.getSettings()
  ]);
  if (!finalRes.ok) return { toast: describePrintError(finalRes.error, kind), job: null };

  // Unreadable settings → safe default (image export), never a random printer.
  const settings = settingsRes.ok ? settingsRes.data : DEFAULT_PRINT_SETTINGS;
  const plan = resolvePrintPlan(settings, await measureFinal(finalRes.data), event.defaultCopies);

  let sheet: Awaited<ReturnType<typeof buildSheet>>;
  try {
    sheet = await buildSheet({
      finalUrls: Array.from({ length: plan.cellCount }, () => finalRes.data),
      paperKey: plan.paperKey,
      orientation: plan.orientation,
      cellCount: plan.cellCount
    });
  } catch {
    return { toast: describePrintError(SHEET_ERROR, kind), job: null };
  }

  const res = await window.photoBooth.print.print({
    eventId: event.id,
    sessionId,
    sheetSessions: [sessionId],
    printerName: plan.printerName,
    method: plan.method,
    paperSize: plan.paperKey,
    orientation: plan.orientation,
    layout: plan.layout,
    copies: plan.copies,
    sheetBytes: sheet.png,
    sheetWidth: sheet.width,
    sheetHeight: sheet.height
  });
  if (!res.ok) return { toast: describePrintError(res.error, kind), job: null };
  return { toast: describePrintJob(res.data, kind, imageNoteForPlan(plan)), job: res.data };
}
