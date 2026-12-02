import { readFileSync } from 'node:fs';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrowserWindow, type WebContentsPrintOptions, type WebPreferences } from 'electron';
import { PRINT_TIMEOUT_CODE } from '@shared/constants/print';
import { AppError } from '@shared/errors/appError';
import { clampCopies } from '@shared/lib/printPlan';
import { printerStatusWarning } from '@shared/lib/printerStatus';
import type { PaperSource, PrintMethod } from '@shared/types/print';
import type { StorageService } from '../storage/StorageService';
import { logInfo } from '../logging/logger';
import { errorReason } from './errorReason';
import { buildSheetHtml, sheetPageGeometry, type SheetPageGeometry } from './sheetHtml';

export interface AdapterContext {
  sheetAbsPath: string;
  jobId: string;
  printerName: string | null;
  copies: number;
  orientation: 'portrait' | 'landscape';
  widthPx: number;
  heightPx: number;
  /** 'driver' = printer's default paper (no pageSize); 'sheet' = force the sheet size. */
  paperSource: PaperSource;
  storage: StorageService;
}

export interface AdapterResult {
  outputPath: string | null;
  /** Spooled, but Windows reports a printer problem (best effort), else null. */
  warning?: string | null;
}

export interface PrintAdapter {
  readonly method: PrintMethod;
  send(ctx: AdapterContext): Promise<AdapterResult>;
}

const SHEET_FILE = 'sheet.png';
const PAGE_FILE = 'sheet.html';
/**
 * A silent print normally spools in seconds; past this the driver is stuck.
 * Kept generous on purpose: the window is destroyed after the timeout, and
 * destroying it mid-spool could drop a slow but valid job.
 */
export const PRINT_TIMEOUT_MS = 120_000;

/**
 * Same hardened flags as every app window (contextIsolation, sandbox, no Node),
 * plus no JavaScript and no preload: the page is a static image, it needs no API.
 */
const PRINT_WINDOW_PREFERENCES: WebPreferences = {
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  webSecurity: true,
  javascript: false,
  spellcheck: false
};

/** `reason` must already be log-safe (see errorReason: no absolute paths). */
function renderError(reason: string): AppError {
  return new AppError({
    code: 'PRINT_RENDER_FAILED',
    message: `Sheet render failed: ${reason}`,
    userMessage: 'No se pudo preparar la hoja de impresión.',
    action:
      'La foto ya quedó guardada. Reintenta; si sigue, elige "Solo guardar imagen (no imprime)" en Configuración → Impresora.',
    severity: 'high',
    module: 'print'
  });
}

/**
 * Copies the saved sheet into a per-job temp folder next to a static HTML page,
 * loads it in a hidden, sandboxed window with loadFile (no data: URL), runs
 * `fn`, and ALWAYS destroys the window and deletes the folder afterwards.
 */
async function withSheetWindow<T>(
  ctx: AdapterContext,
  beforeLoad: ((win: BrowserWindow) => Promise<void>) | null,
  fn: (win: BrowserWindow, geometry: SheetPageGeometry) => Promise<T>
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'pbs-print-'));
  let win: BrowserWindow | null = null;
  try {
    const geometry = sheetPageGeometry(ctx.widthPx, ctx.heightPx, ctx.orientation);
    try {
      await copyFile(ctx.sheetAbsPath, join(dir, SHEET_FILE));
      await writeFile(join(dir, PAGE_FILE), buildSheetHtml(SHEET_FILE, geometry), 'utf-8');
    } catch (err) {
      throw renderError(`temp files: ${errorReason(err)}`);
    }
    win = new BrowserWindow({ show: false, webPreferences: PRINT_WINDOW_PREFERENCES });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    if (beforeLoad) await beforeLoad(win);
    try {
      await win.loadFile(join(dir, PAGE_FILE));
    } catch (err) {
      throw renderError(`loadFile: ${errorReason(err)}`);
    }
    return await fn(win, geometry);
  } finally {
    if (win && !win.isDestroyed()) win.destroy();
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Reliable, offline: writes the sheet PNG to exports/ for external printing. */
export const imageExportAdapter: PrintAdapter = {
  method: 'image',
  async send(ctx) {
    const buffer = readFileSync(ctx.sheetAbsPath);
    const out = await ctx.storage.safeWrite(`exports/print_${ctx.jobId}.png`, buffer);
    return { outputPath: out };
  }
};

/** Renders the sheet to a borderless PDF page in exports/ (no printer needed). */
export const pdfExportAdapter: PrintAdapter = {
  method: 'pdf',
  async send(ctx) {
    return withSheetWindow(ctx, null, async (win, geometry) => {
      let pdf: Buffer;
      try {
        // Electron 33 printToPDF: pageSize + margins are in INCHES.
        pdf = await win.webContents.printToPDF({
          printBackground: true,
          preferCSSPageSize: true,
          landscape: false,
          pageSize: { width: geometry.pageWidthIn, height: geometry.pageHeightIn },
          margins: { top: 0, bottom: 0, left: 0, right: 0 }
        });
      } catch (err) {
        throw renderError(`printToPDF: ${errorReason(err)}`);
      }
      const out = await ctx.storage.safeWrite(`exports/print_${ctx.jobId}.pdf`, pdf);
      return { outputPath: out };
    });
  }
};

function printerNotSelected(): AppError {
  return new AppError({
    code: 'PRINTER_NOT_SELECTED',
    message: 'No printer selected',
    userMessage: 'No hay impresora configurada.',
    action: 'Elige la impresora en Configuración → Impresora.',
    severity: 'high',
    module: 'print'
  });
}

/**
 * The printer must be installed (listed by Windows). Returns a warning when
 * Windows reports it offline / sin papel / en pausa — best effort only: an
 * unplugged USB printer is often still listed as ready and the job just waits
 * in the Windows queue.
 */
async function checkPrinter(win: BrowserWindow, printerName: string): Promise<string | null> {
  const printers = await win.webContents.getPrintersAsync().catch(() => []);
  const found = printers.find((p) => p.name === printerName);
  if (!found) {
    throw new AppError({
      code: 'PRINTER_NOT_FOUND',
      message: `Printer not installed/available: ${printerName}`,
      userMessage: `No se encuentra la impresora "${printerName}" en Windows.`,
      action:
        'Revisa que esté instalada y conectada, o elige otra en Configuración → Impresora. La foto ya quedó guardada.',
      severity: 'high',
      module: 'print'
    });
  }
  return process.platform === 'win32' ? printerStatusWarning(printerName, found.status) : null;
}

function sendFailed(printerName: string, reason: string): AppError {
  return new AppError({
    code: 'PRINT_SEND_FAILED',
    message: `webContents.print failed on "${printerName}": ${reason}`,
    userMessage: `La impresora "${printerName}" rechazó el trabajo (${reason || 'sin detalle'}).`,
    action: 'Revisa papel, tinta y que esté encendida. La foto ya quedó guardada: reimprímela desde Historial.',
    severity: 'high',
    module: 'print'
  });
}

/**
 * The driver never answered. The job may still be in the Windows queue and come
 * out later, so this is NOT a plain failure: retrying blindly would print twice.
 */
function printTimeout(printerName: string): AppError {
  return new AppError({
    code: PRINT_TIMEOUT_CODE,
    message: `webContents.print on "${printerName}" gave no answer in ${PRINT_TIMEOUT_MS / 1000}s`,
    userMessage: `No se confirmó la impresión en "${printerName}" (no respondió a tiempo).`,
    action:
      'Puede que sí salga: revisa la impresora y la cola de impresión de Windows ANTES de reimprimir, para no imprimir doble.',
    severity: 'high',
    module: 'print'
  });
}

/** webContents.print wrapped in a promise using its (success, failureReason) callback. */
function silentPrint(win: BrowserWindow, options: WebContentsPrintOptions): Promise<void> {
  const printerName = options.deviceName ?? '';
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(printTimeout(printerName)), PRINT_TIMEOUT_MS);
    try {
      win.webContents.print(options, (success, failureReason) => {
        clearTimeout(timer);
        if (success) resolve();
        else reject(sendFailed(printerName, failureReason));
      });
    } catch (err) {
      clearTimeout(timer);
      reject(sendFailed(printerName, errorReason(err)));
    }
  });
}

function isInvalidSettings(err: unknown): boolean {
  return err instanceof AppError && err.code === 'PRINT_SEND_FAILED' && /invalid printer settings/i.test(err.message);
}

/** Sends to a Windows printer via the OS. Requires a configured, installed printer. */
export const windowsPrintAdapter: PrintAdapter = {
  method: 'windows',
  async send(ctx) {
    const printerName = ctx.printerName;
    if (!printerName) throw printerNotSelected();
    let warning: string | null = null;
    return withSheetWindow(
      ctx,
      async (win) => {
        warning = await checkPrinter(win, printerName);
      },
      async (win, geometry) => {
        const base: WebContentsPrintOptions = {
          silent: true,
          deviceName: printerName,
          copies: clampCopies(ctx.copies),
          printBackground: true,
          margins: { marginType: 'none' },
          landscape: false,
          scaleFactor: 100
        };
        const forced = { ...base, pageSize: geometry.pageSizeMicrons };
        try {
          await silentPrint(win, ctx.paperSource === 'sheet' ? forced : base);
        } catch (err) {
          // Some Chromium builds reject a silent job without an explicit media
          // size ("Invalid printer settings"). That fails before spooling, so one
          // retry with the sheet size cannot double-print.
          if (ctx.paperSource !== 'driver' || !isInvalidSettings(err)) throw err;
          logInfo('print', `job ${ctx.jobId}: driver paper rejected, retrying with explicit sheet size`);
          await silentPrint(win, forced);
        }
        logInfo(
          'print',
          `job ${ctx.jobId}: sent to "${printerName}" copies=${base.copies} paper=${ctx.paperSource} ` +
            `page=${geometry.pageWidthIn}x${geometry.pageHeightIn}in rotate=${geometry.rotate}` +
            (warning ? ` status-warning="${warning}"` : '')
        );
        return { outputPath: null, warning };
      }
    );
  }
};

export function adapterForMethod(method: PrintMethod): PrintAdapter {
  if (method === 'pdf') return pdfExportAdapter;
  if (method === 'windows') return windowsPrintAdapter;
  return imageExportAdapter;
}
