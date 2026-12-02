import { mkdtempSync, rmSync, existsSync, readdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { openNodeSqlite } from '../helpers/nodeSqlite';
import { runMigrations } from '../../src/main/services/database/migrate';
import { createRepositories, type Repositories } from '../../src/main/services/database/repositories';
import { StorageService } from '../../src/main/services/storage/StorageService';
import { PrintService } from '../../src/main/services/print/PrintService';
import { AppError } from '../../src/shared/errors/appError';
import { DEFAULT_PRINT_SETTINGS, PRINTER_STATUS_WARNING_CODE } from '../../src/shared/constants/print';
import type { Db } from '../../src/main/services/database/types';
import type { PrintRequest, PrintSettings } from '../../src/shared/types/print';
import type { AdapterContext, PrintAdapter } from '../../src/main/services/print/adapters';

const SHEET = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]).buffer;

function request(eventId: string, over: Partial<PrintRequest> = {}): PrintRequest {
  return {
    eventId,
    sessionId: 'sess-1',
    sheetSessions: ['sess-1'],
    printerName: 'HP-Deskjet',
    method: 'image',
    paperSize: '4x6',
    orientation: 'portrait',
    layout: '2-up',
    copies: 3,
    sheetBytes: SHEET,
    sheetWidth: 1200,
    sheetHeight: 1800,
    ...over
  };
}

const okAdapter: PrintAdapter = { method: 'image', async send() { return { outputPath: null }; } };
const failAdapter: PrintAdapter = {
  method: 'windows',
  async send() {
    throw new AppError({
      code: 'PRINT_SEND_FAILED',
      message: 'fail',
      userMessage: 'No se pudo imprimir.',
      action: 'Reintenta.',
      module: 'print'
    });
  }
};

describe('PrintService', () => {
  let dir: string;
  let db: Db;
  let repos: Repositories;
  let storage: StorageService;
  let eventId: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pbs-print-'));
    db = openNodeSqlite();
    runMigrations(db);
    repos = createRepositories(db);
    storage = new StorageService(dir);
    storage.ensureStructure();
    const event = repos.events.create({
      name: 'Print Evt',
      eventType: 'xv',
      eventDate: null,
      clientReference: null,
      templateId: null,
      defaultPhotoCount: 2,
      defaultCopies: 1,
      qrEnabled: 0,
      qrLink: null,
      status: 'active',
    enablePhotos: 1,
    enableVideos: 0,
    webUploadEnabled: 0,
    webEventFolio: null,
    videoTemplateId: null
    });
    eventId = event.id;
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function service(adapter: PrintAdapter): PrintService {
    return new PrintService(repos, storage, {
      resolveAdapter: () => adapter,
      listSystemPrinters: async () => [{ name: 'HP-Deskjet', displayName: 'HP Deskjet', isDefault: true }]
    });
  }

  it('records every chosen option on the job and saves the sheet (success)', async () => {
    const job = await service(okAdapter).print(request(eventId));
    expect(job.status).toBe('completed');
    expect(job.printerName).toBe('HP-Deskjet');
    expect(job.method).toBe('image');
    expect(job.copies).toBe(3);
    expect(job.paperSize).toBe('4x6');
    expect(job.layout).toBe('2-up');
    expect(job.orientation).toBe('portrait');
    expect(JSON.parse(job.sheetSessions as string)).toEqual(['sess-1']);
    expect(existsSync(storage.toAbsolute(job.printSheetPath))).toBe(true);
  });

  it('a failed print keeps the saved sheet and records the error', async () => {
    const job = await service(failAdapter).print(request(eventId, { method: 'windows' }));
    expect(job.status).toBe('failed');
    expect(job.errorCode).toBe('PRINT_SEND_FAILED');
    expect(job.errorMessage).toBeTruthy();
    expect(existsSync(storage.toAbsolute(job.printSheetPath))).toBe(true); // NOT deleted
  });

  it('reprint creates a NEW job linked to the same session', async () => {
    const svc = service(okAdapter);
    const a = await svc.print(request(eventId));
    const b = await svc.print(request(eventId));
    expect(a.id).not.toBe(b.id);
    expect(a.sessionId).toBe('sess-1');
    expect(b.sessionId).toBe('sess-1');
    expect(svc.listJobs(eventId)).toHaveLength(2);
  });

  it('retry re-attempts a failed job to success', async () => {
    // First fail, then build a service that succeeds and retry the same job.
    const failed = await service(failAdapter).print(request(eventId, { method: 'windows' }));
    expect(failed.status).toBe('failed');
    const retried = await service(okAdapter).retry(failed.id);
    expect(retried.id).toBe(failed.id);
    expect(retried.status).toBe('completed');
    expect(retried.errorCode).toBeNull();
  });

  it('a spooled job with a printer status warning is completed but keeps the warning', async () => {
    const warned: PrintAdapter = {
      method: 'windows',
      async send() {
        return { outputPath: null, warning: 'Windows reporta "HP-Deskjet" fuera de línea.' };
      }
    };
    const job = await service(warned).print(request(eventId, { method: 'windows' }));
    expect(job.status).toBe('completed');
    expect(job.errorCode).toBe(PRINTER_STATUS_WARNING_CODE);
    expect(job.errorMessage).toMatch(/fuera de línea/);
  });

  it('never stores absolute paths from an unexpected error on the job', async () => {
    const crashing: PrintAdapter = {
      method: 'windows',
      async send() {
        throw new Error("EPERM: operation not permitted, open 'C:\\Users\\someone\\AppData\\Local\\Temp\\x.png'");
      }
    };
    const job = await service(crashing).print(request(eventId, { method: 'windows' }));
    expect(job.errorMessage).toContain('EPERM');
    expect(job.errorMessage).not.toContain('someone');
  });

  it('retry redirects a failed job to the configured printer when its old queue vanished', async () => {
    const failed = await service(failAdapter).print(
      request(eventId, { method: 'windows', printerName: 'EPSON L8050 Series' })
    );
    const seen: AdapterContext[] = [];
    const spy: PrintAdapter = {
      method: 'windows',
      async send(ctx) {
        seen.push(ctx);
        return { outputPath: null };
      }
    };
    const svc = new PrintService(repos, storage, {
      resolveAdapter: () => spy,
      listSystemPrinters: async () => [
        { name: 'EPSON L8050 Series (Copia 1)', displayName: 'EPSON L8050 Series (Copia 1)', isDefault: false }
      ],
      getPrintSettings: () => ({
        ...DEFAULT_PRINT_SETTINGS,
        method: 'windows',
        printerName: 'EPSON L8050 Series (Copia 1)'
      })
    });
    const retried = await svc.retry(failed.id);
    expect(seen[0]?.printerName).toBe('EPSON L8050 Series (Copia 1)');
    expect(retried.printerName).toBe('EPSON L8050 Series (Copia 1)');
    expect(retried.status).toBe('completed');
  });

  it('retry moves a failed job to the "(Copia 1)" queue even while Windows still lists the old one', async () => {
    const failed = await service(failAdapter).print(
      request(eventId, { method: 'windows', printerName: 'EPSON L8050 Series' })
    );
    const seen: AdapterContext[] = [];
    const spy: PrintAdapter = {
      method: 'windows',
      async send(ctx) {
        seen.push(ctx);
        return { outputPath: null };
      }
    };
    const svc = new PrintService(repos, storage, {
      resolveAdapter: () => spy,
      listSystemPrinters: async () => [
        { name: 'EPSON L8050 Series', displayName: 'EPSON L8050 Series', isDefault: false },
        { name: 'EPSON L8050 Series (Copia 1)', displayName: 'EPSON L8050 Series (Copia 1)', isDefault: false }
      ],
      getPrintSettings: () => ({
        ...DEFAULT_PRINT_SETTINGS,
        method: 'windows',
        printerName: 'EPSON L8050 Series (Copia 1)'
      })
    });
    const retried = await svc.retry(failed.id);
    expect(seen[0]?.printerName).toBe('EPSON L8050 Series (Copia 1)');
    expect(retried.printerName).toBe('EPSON L8050 Series (Copia 1)');
    expect(retried.status).toBe('completed');
  });

  it('two concurrent retries of one failed job print it once', async () => {
    const failed = await service(failAdapter).print(request(eventId, { method: 'windows' }));
    let sends = 0;
    const slow: PrintAdapter = {
      method: 'windows',
      async send() {
        sends += 1;
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
        return { outputPath: null };
      }
    };
    const svc = service(slow);
    const [a, b] = await Promise.all([svc.retry(failed.id), svc.retry(failed.id)]);
    expect(sends).toBe(1);
    expect(a.status).toBe('completed');
    expect(b.status).toBe('completed');
  });

  it('a retry after the previous one settled runs again', async () => {
    let shouldFail = true;
    let sends = 0;
    const flaky: PrintAdapter = {
      method: 'windows',
      async send() {
        sends += 1;
        if (shouldFail) throw new Error('spooler down');
        return { outputPath: null };
      }
    };
    const svc = service(flaky);
    const failed = await svc.print(request(eventId, { method: 'windows' }));
    const first = await svc.retry(failed.id);
    expect(first.status).toBe('failed');
    shouldFail = false;
    const second = await svc.retry(failed.id);
    expect(sends).toBe(3);
    expect(second.status).toBe('completed');
  });

  it('a retry that throws does not block the next retry of that job', async () => {
    let shouldFail = true;
    let sends = 0;
    const flaky: PrintAdapter = {
      method: 'windows',
      async send() {
        sends += 1;
        if (shouldFail) throw new Error('spooler down');
        return { outputPath: null };
      }
    };
    const svc = service(flaky);
    const failed = await svc.print(request(eventId, { method: 'windows' }));
    const sheetAbs = storage.toAbsolute(failed.printSheetPath);
    const hidden = `${sheetAbs}.hidden`;
    renameSync(sheetAbs, hidden);
    await expect(svc.retry(failed.id)).rejects.toMatchObject({ code: 'PRINT_SHEET_FAILED' });
    renameSync(hidden, sheetAbs);
    shouldFail = false;
    const retried = await svc.retry(failed.id);
    expect(retried.status).toBe('completed');
    expect(sends).toBe(2); // the first print + this retry; the thrown retry never reached the adapter
  });

  it('retry keeps the original printer while Windows still lists it', async () => {
    const failed = await service(failAdapter).print(request(eventId, { method: 'windows' }));
    const seen: AdapterContext[] = [];
    const spy: PrintAdapter = {
      method: 'windows',
      async send(ctx) {
        seen.push(ctx);
        return { outputPath: null };
      }
    };
    const svc = new PrintService(repos, storage, {
      resolveAdapter: () => spy,
      listSystemPrinters: async () => [
        { name: 'HP-Deskjet', displayName: 'HP Deskjet', isDefault: true },
        { name: 'EPSON L8050 Series', displayName: 'EPSON', isDefault: false }
      ],
      getPrintSettings: () => ({ ...DEFAULT_PRINT_SETTINGS, method: 'windows', printerName: 'EPSON L8050 Series' })
    });
    await svc.retry(failed.id);
    expect(seen[0]?.printerName).toBe('HP-Deskjet');
  });

  it('lists printers and validates a printer name', async () => {
    const svc = service(okAdapter);
    expect((await svc.listPrinters()).length).toBe(1);
    expect(await svc.testPrinter('HP-Deskjet')).toBe(true);
    expect(await svc.testPrinter('Nope')).toBe(false);
  });

  it('stores the real failure reason + action on the job', async () => {
    const job = await service(failAdapter).print(request(eventId, { method: 'windows' }));
    expect(job.errorMessage).toBe('No se pudo imprimir. Reintenta.');
  });

  it('stores the message of an unexpected (non-AppError) failure', async () => {
    const crashing: PrintAdapter = {
      method: 'windows',
      async send() {
        throw new Error('ERR_INVALID_URL');
      }
    };
    const job = await service(crashing).print(request(eventId, { method: 'windows' }));
    expect(job.status).toBe('failed');
    expect(job.errorCode).toBe('PRINT_FAILED');
    expect(job.errorMessage).toContain('ERR_INVALID_URL');
  });

  it('passes the configured paper source and job options to the adapter', async () => {
    const seen: AdapterContext[] = [];
    const spy: PrintAdapter = {
      method: 'windows',
      async send(ctx) {
        seen.push(ctx);
        return { outputPath: null };
      }
    };
    const svc = new PrintService(repos, storage, {
      resolveAdapter: () => spy,
      listSystemPrinters: async () => [],
      getPrintSettings: () => ({ ...DEFAULT_PRINT_SETTINGS, paperSource: 'sheet' })
    });
    await svc.print(request(eventId, { method: 'windows', copies: 2 }));
    expect(seen[0]?.paperSource).toBe('sheet');
    expect(seen[0]?.copies).toBe(2);
    expect(seen[0]?.printerName).toBe('HP-Deskjet');
    expect(seen[0]?.widthPx).toBe(1200);
  });

  it('defaults to the driver paper when no settings provider is wired', async () => {
    const seen: AdapterContext[] = [];
    const spy: PrintAdapter = {
      method: 'image',
      async send(ctx) {
        seen.push(ctx);
        return { outputPath: null };
      }
    };
    await service(spy).print(request(eventId));
    expect(seen[0]?.paperSource).toBe('driver');
  });

  describe('printTest', () => {
    function testService(adapters: Partial<Record<string, PrintAdapter>>, settings: PrintSettings) {
      const calls: string[] = [];
      const svc = new PrintService(repos, storage, {
        resolveAdapter: (method) => {
          calls.push(method);
          return adapters[method] ?? okAdapter;
        },
        listSystemPrinters: async () => [],
        getPrintSettings: () => settings
      });
      return { svc, calls };
    }

    const testSheet = { sheetBytes: SHEET, sheetWidth: 1200, sheetHeight: 1800 };

    it('saves the test sheet first and exports an image when no printer is configured', async () => {
      const { svc, calls } = testService({ image: imageAdapter(storage) }, DEFAULT_PRINT_SETTINGS);
      const res = await svc.printTest(testSheet);
      expect(calls).toEqual(['image']);
      expect(res.method).toBe('image');
      expect(res.printerName).toBeNull();
      expect(res.savedPath).toMatch(/^exports\/print_test_/);
      expect(readdirSync(storage.toAbsolute('exports/print_tests')).length).toBe(1);
    });

    it('sends to the configured printer with the windows adapter', async () => {
      const { svc, calls } = testService(
        {},
        { ...DEFAULT_PRINT_SETTINGS, method: 'windows', printerName: 'EPSON L8050' }
      );
      const res = await svc.printTest(testSheet);
      expect(calls).toEqual(['windows']);
      expect(res).toEqual({ method: 'windows', printerName: 'EPSON L8050', savedPath: null, warning: null });
    });

    it('refuses a thermal/virtual printer before touching any adapter (same rule as guest photos)', async () => {
      const { svc, calls } = testService({}, { ...DEFAULT_PRINT_SETTINGS, method: 'windows', printerName: 'POS-58' });
      await expect(svc.printTest(testSheet)).rejects.toMatchObject({ code: 'PRINTER_NOT_SUITABLE' });
      expect(calls).toEqual([]);
    });

    it('returns the printer status warning reported by the adapter', async () => {
      const warned: PrintAdapter = {
        method: 'windows',
        async send() {
          return { outputPath: null, warning: 'Windows reporta "EPSON L8050" sin papel.' };
        }
      };
      const { svc } = testService(
        { windows: warned },
        { ...DEFAULT_PRINT_SETTINGS, method: 'windows', printerName: 'EPSON L8050' }
      );
      expect((await svc.printTest(testSheet)).warning).toMatch(/sin papel/);
    });

    it('surfaces the adapter error (AppError) to the caller', async () => {
      const { svc } = testService(
        { windows: failAdapter },
        { ...DEFAULT_PRINT_SETTINGS, method: 'windows', printerName: 'EPSON L8050' }
      );
      await expect(svc.printTest(testSheet)).rejects.toMatchObject({ code: 'PRINT_SEND_FAILED' });
    });
  });
});

/** Minimal image adapter writing to exports/ like the real one (no Electron). */
function imageAdapter(storage: StorageService): PrintAdapter {
  return {
    method: 'image',
    async send(ctx) {
      const out = await storage.safeWrite(`exports/print_${ctx.jobId}.png`, Buffer.from(SHEET));
      return { outputPath: out };
    }
  };
}
