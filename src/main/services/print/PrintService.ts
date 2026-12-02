import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import imageSize from 'image-size';
import { AppError, toAppError } from '@shared/errors/appError';
import { DEFAULT_PRINT_SETTINGS, PRINTER_STATUS_WARNING_CODE } from '@shared/constants/print';
import { chooseRetryPrinter } from '@shared/lib/printPlan';
import { printerWarning } from '@shared/lib/printerKind';
import type {
  PrintRequest,
  PrinterInfo,
  PrintMethod,
  Orientation,
  PrintSettings,
  PrintTestRequest,
  PrintTestResult
} from '@shared/types/print';
import type { PrintJobRecord } from '@shared/types/entities';
import type { Repositories } from '../database/repositories';
import type { StorageService } from '../storage/StorageService';
import { logError, logInfo } from '../logging/logger';
import type { AdapterContext, PrintAdapter } from './adapters';
import { errorReason, redactPaths } from './errorReason';

export interface PrintDeps {
  resolveAdapter: (method: PrintMethod) => PrintAdapter;
  listSystemPrinters: () => Promise<PrinterInfo[]>;
  /** Persistent printer settings (paper source, test-sheet target). Defaults when absent. */
  getPrintSettings?: () => PrintSettings;
}

type RunContext = Omit<AdapterContext, 'jobId' | 'storage' | 'paperSource'>;

function asOrientation(value: string | null): Orientation {
  return value === 'landscape' ? 'landscape' : 'portrait';
}

/** Friendly, specific text stored on the job and shown in the UI toast/queue. */
function failureText(err: unknown): { code: string; text: string } {
  if (err instanceof AppError) {
    return { code: err.code, text: `${err.userMessage} ${err.action}`.trim() };
  }
  return { code: 'PRINT_FAILED', text: `No se pudo imprimir: ${errorReason(err)}` };
}

/**
 * Records and runs print jobs. The sheet is ALWAYS saved before sending to any
 * adapter (save-before-print). Every chosen option is recorded on the job
 * (printer, method, copies, paper, layout, orientation, sessions). A failed
 * print never deletes files; the job is marked failed with the real reason,
 * the error is logged (logs/print.log + errors.log) and it can be retried.
 */
export class PrintService {
  private readonly repos: Repositories;
  private readonly storage: StorageService;
  private readonly deps: PrintDeps;
  /** In-flight retries by job id (see retry). */
  private readonly retrying = new Map<string, Promise<PrintJobRecord>>();

  constructor(repos: Repositories, storage: StorageService, deps: PrintDeps) {
    this.repos = repos;
    this.storage = storage;
    this.deps = deps;
  }

  private settings(): PrintSettings {
    try {
      return this.deps.getPrintSettings?.() ?? DEFAULT_PRINT_SETTINGS;
    } catch {
      return DEFAULT_PRINT_SETTINGS;
    }
  }

  async listPrinters(): Promise<PrinterInfo[]> {
    try {
      return await this.deps.listSystemPrinters();
    } catch {
      return [];
    }
  }

  async testPrinter(name: string): Promise<boolean> {
    const list = await this.listPrinters();
    return list.some((p) => p.name === name);
  }

  listJobs(eventId: string): PrintJobRecord[] {
    return this.repos.printJobs.list({
      where: 'event_id = ?',
      params: [eventId],
      orderBy: 'created_at DESC'
    });
  }

  private sheetRel(eventId: string, jobId: string): string {
    return `events/event_${eventId}/print_sheets/print_sheet_${jobId}.png`;
  }

  async print(request: PrintRequest): Promise<PrintJobRecord> {
    const jobId = randomUUID();
    const sheetRel = this.sheetRel(request.eventId, jobId);

    // Save the sheet BEFORE attempting to print.
    await this.storage.safeWrite(sheetRel, Buffer.from(request.sheetBytes));

    this.repos.printJobs.create({
      id: jobId,
      eventId: request.eventId,
      sessionId: request.sessionId,
      printSheetPath: sheetRel,
      printerName: request.printerName,
      paperSize: request.paperSize,
      copies: request.copies,
      status: 'sent',
      errorCode: null,
      errorMessage: null,
      method: request.method,
      layout: request.layout,
      orientation: request.orientation,
      sheetSessions: JSON.stringify(request.sheetSessions)
    });

    return this.runAdapter(jobId, request.method, {
      printerName: request.printerName,
      copies: request.copies,
      orientation: request.orientation,
      widthPx: request.sheetWidth,
      heightPx: request.sheetHeight,
      sheetAbsPath: this.storage.toAbsolute(sheetRel)
    });
  }

  /**
   * "Reintentar" of a failed job. A retry already running for the same job is
   * reused (double-click / impatient second click) so the sheet is never sent
   * twice; once it settles, the next retry runs again.
   */
  retry(jobId: string): Promise<PrintJobRecord> {
    const running = this.retrying.get(jobId);
    if (running) return running;
    const run = this.retryOnce(jobId).finally(() => this.retrying.delete(jobId));
    this.retrying.set(jobId, run);
    return run;
  }

  private async retryOnce(jobId: string): Promise<PrintJobRecord> {
    const job = this.repos.printJobs.getById(jobId);
    if (!job) {
      throw new AppError({
        code: 'PRINT_JOB_NOT_FOUND',
        message: 'job missing',
        userMessage: 'No se encontró el trabajo de impresión.',
        action: 'Genera la impresión de nuevo.',
        severity: 'medium',
        module: 'print'
      });
    }
    const sheetAbs = this.storage.toAbsolute(job.printSheetPath);
    if (!existsSync(sheetAbs)) {
      throw new AppError({
        code: 'PRINT_SHEET_FAILED',
        message: 'sheet file missing',
        userMessage: 'No se encontró la hoja de impresión guardada.',
        action: 'Vuelve a generar la impresión desde la sesión.',
        severity: 'high',
        module: 'print'
      });
    }
    let width = 0;
    let height = 0;
    try {
      const dims = imageSize(readFileSync(sheetAbs));
      width = dims.width ?? 0;
      height = dims.height ?? 0;
    } catch {
      // dims only needed by pdf/windows adapters; they fall back to 4×6 in the
      // job's stored orientation.
    }
    const method = (job.method as PrintMethod) ?? 'image';
    const printerName = method === 'windows' ? await this.retryPrinter(job.printerName) : job.printerName;
    if (printerName !== job.printerName) {
      logInfo('print', `job ${jobId}: retry redirected to the configured printer "${printerName}"`);
    }
    this.repos.printJobs.update(jobId, { status: 'sent', errorCode: null, errorMessage: null, printerName });
    return this.runAdapter(jobId, method, {
      printerName,
      copies: job.copies,
      orientation: asOrientation(job.orientation),
      widthPx: width,
      heightPx: height,
      sheetAbsPath: sheetAbs
    });
  }

  /**
   * Prints a test sheet with the SAVED settings through the same adapters
   * (Configuración → Impresora). No print_jobs row (no event needed); the sheet
   * is still saved first under exports/print_tests/. Throws AppError on failure.
   */
  async printTest(request: PrintTestRequest): Promise<PrintTestResult> {
    const settings = this.settings();
    const direct = settings.method === 'windows' && Boolean(settings.printerName);
    const method: PrintTestResult['method'] = direct ? 'windows' : 'image';
    const printerName = direct ? settings.printerName : null;
    const unsuitable = printerName ? printerWarning(printerName) : null;
    if (unsuitable) {
      // Same rule as guest photos (resolvePrintPlan): never a virtual/thermal printer.
      throw new AppError({
        code: 'PRINTER_NOT_SUITABLE',
        message: `test sheet refused for non-photo printer "${printerName}"`,
        userMessage: unsuitable,
        action: 'Elige la impresora fotográfica en Configuración → Impresora.',
        severity: 'medium',
        module: 'print'
      });
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const jobId = `test_${stamp}`;
    const sheetRel = `exports/print_tests/sheet_${stamp}.png`;
    await this.storage.safeWrite(sheetRel, Buffer.from(request.sheetBytes));
    try {
      const out = await this.deps.resolveAdapter(method).send({
        jobId,
        printerName,
        copies: 1,
        orientation: request.sheetWidth > request.sheetHeight ? 'landscape' : 'portrait',
        widthPx: request.sheetWidth,
        heightPx: request.sheetHeight,
        sheetAbsPath: this.storage.toAbsolute(sheetRel),
        paperSource: settings.paperSource,
        storage: this.storage
      });
      logInfo('print', `test sheet ${jobId}: ${method}${printerName ? ` → "${printerName}"` : ''}`);
      return {
        method,
        printerName,
        savedPath: out.outputPath ? this.storage.toRelative(out.outputPath) : null,
        warning: out.warning ?? null
      };
    } catch (err) {
      // Re-thrown: the IPC wrapper logs it and returns a Result error.
      if (err instanceof AppError) throw err;
      throw new AppError({
        code: 'PRINT_FAILED',
        message: `test sheet failed: ${errorReason(err)}`,
        userMessage: 'No se pudo imprimir la hoja de prueba.',
        action: 'Revisa la impresora y vuelve a intentar.',
        severity: 'high',
        module: 'print'
      });
    }
  }

  /**
   * See chooseRetryPrinter: move to the configured "(Copia N)" queue of the same
   * printer; otherwise keep the job's printer unless Windows no longer lists it.
   */
  private async retryPrinter(jobPrinter: string | null): Promise<string | null> {
    const settings = this.settings();
    const configured = settings.method === 'windows' ? settings.printerName : null;
    if (!configured || configured === jobPrinter) return jobPrinter;
    const installed = (await this.listPrinters()).map((p) => p.name);
    return chooseRetryPrinter(jobPrinter, configured, installed);
  }

  private async runAdapter(jobId: string, method: PrintMethod, ctx: RunContext): Promise<PrintJobRecord> {
    try {
      const adapter = this.deps.resolveAdapter(method);
      const out = await adapter.send({ ...ctx, jobId, storage: this.storage, paperSource: this.settings().paperSource });
      if (out.warning) {
        logInfo('print', `job ${jobId}: spooled with printer warning: ${out.warning}`);
        return this.repos.printJobs.update(jobId, {
          status: 'completed',
          errorCode: PRINTER_STATUS_WARNING_CODE,
          errorMessage: out.warning
        });
      }
      return this.repos.printJobs.update(jobId, { status: 'completed' });
    } catch (err) {
      const payload = toAppError(err, 'print');
      logError({ ...payload, message: redactPaths(`job ${jobId} (${method}): ${payload.message}`) });
      const failure = failureText(err);
      return this.repos.printJobs.update(jobId, {
        status: 'failed',
        errorCode: failure.code,
        errorMessage: failure.text
      });
    }
  }
}
