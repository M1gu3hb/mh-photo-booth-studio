import { sheetPageGeometry } from '@main/services/print/sheetHtml';
import type { SettingsService } from '@main/services/settings/SettingsService';
import { DEFAULT_PRINT_SETTINGS } from '@shared/constants/print';
import { AppError } from '@shared/errors/appError';
import { chooseRetryPrinter, clampCopies } from '@shared/lib/printPlan';
import { printerWarning } from '@shared/lib/printerKind';
import type { PrintJobRecord } from '@shared/types/entities';
import type {
  Orientation,
  PrinterInfo,
  PrintRequest,
  PrintSettings,
  PrintTestRequest,
  PrintTestResult
} from '@shared/types/print';
import { byField, Repo } from '../db/repo';
import type { WebDb } from '../db/schema';
import { getBlob, putFile, putInTx, queued, storageError, writeTx } from '../files/fileStore';
import { readImageSize } from '../files/imageSize';
import { logError } from '../logging/ringLog';
import {
  asPrintFailure,
  failureText,
  jobNotFound,
  pdfUnsupported,
  printerNotSelected,
  printerNotSuitable,
  sheetMissing,
  testFailed
} from './printErrors';
import { printFrame, type PrintFrameJob } from './printFrame';

/** The only printer a browser can address: Chrome's own dialog / default printer. */
export const CHROME_PRINTER: PrinterInfo = {
  name: 'chrome-default',
  displayName: 'Impresora predeterminada de Windows (Chrome)',
  isDefault: true
};

export type PrintFrameFn = (job: PrintFrameJob) => Promise<void>;

const asOrientation = (value: string | null): Orientation => (value === 'landscape' ? 'landscape' : 'portrait');

/** A print_jobs row in the desktop column order, created 'sent' like PrintService.print. */
function newJob(id: string, request: PrintRequest, printSheetPath: string): PrintJobRecord {
  const now = new Date().toISOString();
  return {
    id,
    eventId: request.eventId,
    sessionId: request.sessionId,
    printSheetPath,
    printerName: request.printerName,
    paperSize: request.paperSize,
    copies: request.copies,
    status: 'sent',
    errorCode: null,
    errorMessage: null,
    createdAt: now,
    updatedAt: now,
    method: request.method,
    layout: request.layout,
    orientation: request.orientation,
    sheetSessions: JSON.stringify(request.sheetSessions)
  };
}

/**
 * Port of PrintService. The sheet Blob and its print_jobs row are written in ONE
 * strict transaction BEFORE anything is sent (save-before-print). 'windows' goes
 * through the print frame, 'image' copies the sheet to exports/. A failed job keeps
 * every file, stores a Spanish reason and can be retried. Statuses match the
 * desktop: 'sent' while dispatching, then 'completed' or 'failed'.
 */
export class WebPrintService {
  private readonly db: WebDb;
  private readonly settings: SettingsService;
  private readonly frame: PrintFrameFn;
  /** In-flight retries by job id (see retry). */
  private readonly retrying = new Map<string, Promise<PrintJobRecord>>();
  readonly jobs: Repo<'printJobs'>;

  constructor(db: WebDb, settings: SettingsService, frame: PrintFrameFn = printFrame) {
    this.db = db;
    this.settings = settings;
    this.frame = frame;
    this.jobs = new Repo(db, 'printJobs', {
      module: 'print',
      notFoundMessage: 'No se encontró el trabajo de impresión.'
    });
  }

  private printSettings(): PrintSettings {
    try {
      return this.settings.getPrintSettings();
    } catch {
      return DEFAULT_PRINT_SETTINGS;
    }
  }

  listPrinters(): PrinterInfo[] {
    return [{ ...CHROME_PRINTER }];
  }

  async listJobs(eventId: string): Promise<PrintJobRecord[]> {
    return this.jobs.listByIndex('eventId', eventId, byField('createdAt', 'desc'));
  }

  async print(request: PrintRequest): Promise<PrintJobRecord> {
    if (request.method === 'pdf') throw pdfUnsupported();
    const jobId = crypto.randomUUID();
    const sheet = new Blob([request.sheetBytes], { type: 'image/png' });
    const job = newJob(jobId, request, `events/event_${request.eventId}/print_sheets/print_sheet_${jobId}.png`);
    const tx = writeTx(this.db, ['files', 'printJobs']);
    putInTx(tx, job.printSheetPath, sheet);
    queued(tx.objectStore('printJobs').put(job));
    await tx.done;
    return this.dispatch(job, sheet, request.sheetWidth, request.sheetHeight);
  }

  /**
   * "Reintentar" of a failed job, like the desktop PrintService.retry: a retry
   * already running for the same job is reused (double-click / a second caller),
   * so the sheet is never sent to the print frame twice; once it settles
   * (completed, failed or thrown) the next retry runs again.
   */
  retry(jobId: string): Promise<PrintJobRecord> {
    const running = this.retrying.get(jobId);
    if (running) return running;
    const run = this.retryOnce(jobId).finally(() => this.retrying.delete(jobId));
    this.retrying.set(jobId, run);
    return run;
  }

  /** Re-reads the stored sheet (and its size) and sends the same job again. */
  private async retryOnce(jobId: string): Promise<PrintJobRecord> {
    const job = await this.jobs.get(jobId);
    if (!job) throw jobNotFound();
    const sheet = await getBlob(this.db, job.printSheetPath);
    if (!sheet) throw sheetMissing();
    const method = job.method ?? 'image';
    if (method === 'pdf') throw pdfUnsupported();
    const size = await readImageSize(sheet);
    const printerName = method === 'windows' ? this.retryPrinter(job.printerName) : job.printerName;
    const reset = await this.jobs.update(jobId, { status: 'sent', errorCode: null, errorMessage: null, printerName });
    return this.dispatch(reset, sheet, size?.width ?? 0, size?.height ?? 0);
  }

  /** chooseRetryPrinter against the browser's single printer. */
  private retryPrinter(jobPrinter: string | null): string | null {
    const settings = this.printSettings();
    const configured = settings.method === 'windows' ? settings.printerName : null;
    if (!configured || configured === jobPrinter) return jobPrinter;
    return chooseRetryPrinter(jobPrinter, configured, [CHROME_PRINTER.name]);
  }

  private async dispatch(job: PrintJobRecord, sheet: Blob, widthPx: number, heightPx: number): Promise<PrintJobRecord> {
    try {
      if (job.method === 'windows') {
        if (!job.printerName) throw printerNotSelected();
        const geometry = sheetPageGeometry(widthPx, heightPx, asOrientation(job.orientation));
        await this.frame({ sheet, geometry, copies: clampCopies(job.copies) });
      } else {
        await putFile(this.db, `exports/print_${job.id}.png`, sheet);
      }
      return await this.jobs.update(job.id, { status: 'completed' });
    } catch (err) {
      // A full store (the exports/ copy of an 'image' job) must read STORAGE_FULL: retrying cannot help there.
      const cause = storageError(err) ?? err;
      logError(asPrintFailure(cause).toPayload());
      const failure = failureText(cause);
      return this.jobs.update(job.id, { status: 'failed', errorCode: failure.code, errorMessage: failure.text });
    }
  }

  /**
   * Test sheet with the SAVED settings (Configuración → Impresora): no job row,
   * the sheet is still saved first under exports/print_tests/.
   */
  async printTest(request: PrintTestRequest): Promise<PrintTestResult> {
    const settings = this.printSettings();
    const direct = settings.method === 'windows' && Boolean(settings.printerName);
    const method: PrintTestResult['method'] = direct ? 'windows' : 'image';
    const printerName = direct ? settings.printerName : null;
    const unsuitable = printerName ? printerWarning(printerName) : null;
    if (printerName && unsuitable) throw printerNotSuitable(printerName, unsuitable);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const sheet = new Blob([request.sheetBytes], { type: 'image/png' });
    await putFile(this.db, `exports/print_tests/sheet_${stamp}.png`, sheet);
    try {
      if (method === 'windows') {
        const { sheetWidth: w, sheetHeight: h } = request;
        await this.frame({ sheet, geometry: sheetPageGeometry(w, h, w > h ? 'landscape' : 'portrait'), copies: 1 });
        return { method, printerName, savedPath: null, warning: null };
      }
      const savedPath = `exports/print_test_${stamp}.png`;
      await putFile(this.db, savedPath, sheet);
      return { method, printerName, savedPath, warning: null };
    } catch (err) {
      throw err instanceof AppError ? err : (storageError(err) ?? testFailed());
    }
  }
}
