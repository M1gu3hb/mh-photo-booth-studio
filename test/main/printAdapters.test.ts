import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  PRINT_TIMEOUT_MS,
  pdfExportAdapter,
  windowsPrintAdapter,
  type AdapterContext
} from '../../src/main/services/print/adapters';
import type { StorageService } from '../../src/main/services/storage/StorageService';
import { MAX_PRINT_COPIES } from '../../src/shared/constants/print';

type PrintCallback = (success: boolean, failureReason: string) => void;
type PrintOptions = Record<string, unknown>;

interface FakeBehavior {
  printers: { name: string; status?: number }[];
  loadFileFails: boolean;
  onPrint: (options: PrintOptions, cb: PrintCallback) => void;
  pdfFails: boolean;
}

// Fake Electron BrowserWindow: records what the adapters do with it.
const fake = vi.hoisted(() => {
  const behavior: FakeBehavior = {
    printers: [],
    loadFileFails: false,
    onPrint: (_options, cb) => cb(true, ''),
    pdfFails: false
  };
  class FakeWindow {
    static instances: FakeWindow[] = [];
    readonly options: unknown;
    destroyed = false;
    loadedFile: string | null = null;
    loadedFileExisted = false;
    printCalls: PrintOptions[] = [];
    pdfCalls: PrintOptions[] = [];
    readonly webContents = {
      setWindowOpenHandler: (): void => undefined,
      getPrintersAsync: async () => behavior.printers,
      print: (options: PrintOptions, cb: PrintCallback): void => {
        this.printCalls.push(options);
        behavior.onPrint(options, cb);
      },
      printToPDF: async (options: PrintOptions): Promise<Buffer> => {
        this.pdfCalls.push(options);
        if (behavior.pdfFails) throw new Error("printToPDF failed for 'C:\\Users\\someone\\x.html'");
        return Buffer.from('%PDF-1.4 fake');
      }
    };
    constructor(options: unknown) {
      this.options = options;
      FakeWindow.instances.push(this);
    }
    async loadFile(file: string): Promise<void> {
      if (behavior.loadFileFails) {
        throw Object.assign(new Error("ERR_FILE_NOT_FOUND (-6) loading 'file:///C:/Users/someone/sheet.html'"), {
          code: 'ERR_FILE_NOT_FOUND'
        });
      }
      this.loadedFile = file;
      this.loadedFileExisted = existsSync(file);
    }
    isDestroyed(): boolean {
      return this.destroyed;
    }
    destroy(): void {
      this.destroyed = true;
    }
  }
  return { behavior, FakeWindow };
});

// vi.mock is hoisted above the imports, so adapters.ts gets the fake window.
vi.mock('electron', () => ({ BrowserWindow: fake.FakeWindow }));

const PRINTER = 'EPSON L8050 Series';
const ENV_KEYS = ['TEMP', 'TMP', 'TMPDIR'] as const;

describe('print adapters (hidden window + temp folder)', () => {
  let base: string;
  let tempRoot: string;
  let sheetPath: string;
  let savedEnv: Record<string, string | undefined>;
  let savedPlatform: PropertyDescriptor | undefined;
  const written: string[] = [];

  const storage = {
    safeWrite: async (rel: string) => {
      written.push(rel);
      return join(base, rel);
    }
  } as unknown as StorageService;

  function ctx(over: Partial<AdapterContext> = {}): AdapterContext {
    return {
      sheetAbsPath: sheetPath,
      jobId: 'job-1',
      printerName: PRINTER,
      copies: 1,
      orientation: 'portrait',
      widthPx: 1200,
      heightPx: 1800,
      paperSource: 'driver',
      storage,
      ...over
    };
  }

  function lastWindow(): InstanceType<typeof fake.FakeWindow> {
    const win = fake.FakeWindow.instances.at(-1);
    if (!win) throw new Error('no window was created');
    return win;
  }

  /** Every pbs-print-* folder is gone and every window destroyed. */
  function expectCleanedUp(): void {
    expect(readdirSync(tempRoot)).toEqual([]);
    for (const win of fake.FakeWindow.instances) expect(win.destroyed).toBe(true);
  }

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'pbs-adapter-test-'));
    tempRoot = join(base, 'tmp');
    mkdirSync(tempRoot);
    sheetPath = join(base, 'sheet-src.png');
    writeFileSync(sheetPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
    for (const k of ENV_KEYS) process.env[k] = tempRoot; // os.tmpdir() reads these on every call
    savedPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    fake.FakeWindow.instances.length = 0;
    written.length = 0;
    fake.behavior.printers = [{ name: PRINTER, status: 0 }];
    fake.behavior.loadFileFails = false;
    fake.behavior.pdfFails = false;
    fake.behavior.onPrint = (_options, cb) => cb(true, '');
  });

  afterEach(() => {
    vi.useRealTimers();
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    if (savedPlatform) Object.defineProperty(process, 'platform', savedPlatform);
    rmSync(base, { recursive: true, force: true });
  });

  describe('windowsPrintAdapter', () => {
    it('uses a hardened hidden window and loads a real file (never a data: URL)', async () => {
      await windowsPrintAdapter.send(ctx());
      const win = lastWindow();
      expect(win.options).toMatchObject({
        show: false,
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, javascript: false }
      });
      expect(win.loadedFile).toMatch(/sheet\.html$/);
      expect(win.loadedFileExisted).toBe(true);
      expectCleanedUp();
    });

    it("driver paper: silent, borderless, 100% scale, portrait and NO pageSize (Windows' 4×6 preference wins)", async () => {
      const res = await windowsPrintAdapter.send(ctx({ copies: 2 }));
      expect(res).toEqual({ outputPath: null, warning: null });
      const [options] = lastWindow().printCalls;
      expect(options).toMatchObject({
        silent: true,
        deviceName: PRINTER,
        copies: 2,
        margins: { marginType: 'none' },
        scaleFactor: 100,
        landscape: false
      });
      expect(options).not.toHaveProperty('pageSize');
      expectCleanedUp();
    });

    it('sheet paper: forces the 4×6 page in microns', async () => {
      await windowsPrintAdapter.send(ctx({ paperSource: 'sheet' }));
      expect(lastWindow().printCalls[0]?.pageSize).toEqual({ width: 101600, height: 152400 });
    });

    it('clamps copies before they reach the driver', async () => {
      await windowsPrintAdapter.send(ctx({ copies: 500 }));
      expect(lastWindow().printCalls[0]?.copies).toBe(MAX_PRINT_COPIES);
    });

    it('driver paper rejected as "Invalid printer settings": exactly one retry with the explicit size', async () => {
      fake.behavior.onPrint = (options, cb) =>
        options.pageSize ? cb(true, '') : cb(false, 'Invalid printer settings');
      await windowsPrintAdapter.send(ctx());
      const calls = lastWindow().printCalls;
      expect(calls).toHaveLength(2);
      expect(calls[0]).not.toHaveProperty('pageSize');
      expect(calls[1]?.pageSize).toEqual({ width: 101600, height: 152400 });
      expectCleanedUp();
    });

    it('no retry in "sheet" mode or for other failures', async () => {
      fake.behavior.onPrint = (_options, cb) => cb(false, 'Invalid printer settings');
      await expect(windowsPrintAdapter.send(ctx({ paperSource: 'sheet' }))).rejects.toMatchObject({
        code: 'PRINT_SEND_FAILED'
      });
      expect(lastWindow().printCalls).toHaveLength(1);

      fake.behavior.onPrint = (_options, cb) => cb(false, 'Print job canceled');
      await expect(windowsPrintAdapter.send(ctx())).rejects.toMatchObject({ code: 'PRINT_SEND_FAILED' });
      expect(lastWindow().printCalls).toHaveLength(1);
      expectCleanedUp();
    });

    it('a printer Windows does not list fails with PRINTER_NOT_FOUND before any print call', async () => {
      fake.behavior.printers = [{ name: 'POS-58' }, { name: 'OneNote (Desktop)' }];
      await expect(windowsPrintAdapter.send(ctx())).rejects.toMatchObject({ code: 'PRINTER_NOT_FOUND' });
      expect(lastWindow().printCalls).toHaveLength(0);
      expect(lastWindow().loadedFile).toBeNull();
      expectCleanedUp();
    });

    it('no printer configured: PRINTER_NOT_SELECTED without opening a window', async () => {
      await expect(windowsPrintAdapter.send(ctx({ printerName: null }))).rejects.toMatchObject({
        code: 'PRINTER_NOT_SELECTED'
      });
      expect(fake.FakeWindow.instances).toHaveLength(0);
      expectCleanedUp();
    });

    it('a loadFile failure is a render error with no absolute path, and still cleans up', async () => {
      fake.behavior.loadFileFails = true;
      const err = await windowsPrintAdapter.send(ctx()).catch((e: unknown) => e);
      expect(err).toMatchObject({ code: 'PRINT_RENDER_FAILED' });
      expect(String((err as Error).message)).not.toContain('someone');
      expect(lastWindow().printCalls).toHaveLength(0);
      expectCleanedUp();
    });

    it('a missing saved sheet is a render error (temp files) and cleans up', async () => {
      const err = await windowsPrintAdapter
        .send(ctx({ sheetAbsPath: join(base, 'missing.png') }))
        .catch((e: unknown) => e);
      expect(err).toMatchObject({ code: 'PRINT_RENDER_FAILED' });
      expect(String((err as Error).message)).not.toContain(dirname(base));
      expect(fake.FakeWindow.instances).toHaveLength(0);
      expectCleanedUp();
    });

    it('no answer from the driver → PRINT_TIMEOUT (state unknown, not a plain failure) and cleans up', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      let started!: () => void;
      const printStarted = new Promise<void>((resolve) => {
        started = resolve;
      });
      fake.behavior.onPrint = () => started(); // never calls back
      const pending = windowsPrintAdapter.send(ctx()).catch((e: unknown) => e);
      await printStarted;
      await vi.advanceTimersByTimeAsync(PRINT_TIMEOUT_MS);
      const err = await pending;
      expect(err).toMatchObject({ code: 'PRINT_TIMEOUT' });
      expect((err as { action: string }).action).toMatch(/cola de impresión de Windows/);
      expect(lastWindow().printCalls).toHaveLength(1); // no automatic retry
      expectCleanedUp();
    });

    it('prints but returns a warning when Windows reports the printer offline / sin papel', async () => {
      fake.behavior.printers = [{ name: PRINTER, status: 0x80 | 0x10 }];
      const res = await windowsPrintAdapter.send(ctx());
      expect(lastWindow().printCalls).toHaveLength(1);
      expect(res.warning).toMatch(/fuera de línea, sin papel/);
    });
  });

  describe('pdfExportAdapter', () => {
    it('renders a borderless 4×6 page and saves it in exports/', async () => {
      const res = await pdfExportAdapter.send(ctx({ printerName: null }));
      const [options] = lastWindow().pdfCalls;
      expect(options).toMatchObject({
        pageSize: { width: 4, height: 6 },
        margins: { top: 0, bottom: 0, left: 0, right: 0 },
        landscape: false
      });
      expect(written).toEqual(['exports/print_job-1.pdf']);
      expect(res.outputPath).toBe(join(base, 'exports/print_job-1.pdf'));
      expectCleanedUp();
    });

    it('a printToPDF failure is a render error without paths and cleans up', async () => {
      fake.behavior.pdfFails = true;
      const err = await pdfExportAdapter.send(ctx()).catch((e: unknown) => e);
      expect(err).toMatchObject({ code: 'PRINT_RENDER_FAILED' });
      expect(String((err as Error).message)).not.toContain('someone');
      expect(written).toEqual([]);
      expectCleanedUp();
    });
  });
});
