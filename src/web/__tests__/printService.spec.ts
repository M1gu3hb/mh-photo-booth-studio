import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { PhotoBoothApi } from '@shared/types/api';
import type { PrintRequest } from '@shared/types/print';
import { createWebApi } from '../api/createWebApi';
import type { WebContext } from '../context';
import { getBlob, putFile } from '../files/fileStore';
import { clearRingLog, readRingLog } from '../logging/ringLog';
import { buildPrintDocument, type PrintFrameJob } from '../print/printFrame';
import { CHROME_PRINTER, WebPrintService } from '../print/printService';
import { fakePng, pathsUnder, unwrap, webHarness } from './sessionHelpers';

const errorOf = (result: { ok: boolean; error?: { code: string; userMessage: string } }) =>
  result.ok ? null : { code: result.error?.code, userMessage: result.error?.userMessage };

const bytesOf = async (blob: Blob | null) => new Uint8Array(await (blob as Blob).arrayBuffer());
const pageCount = (html: string) => html.split('class="page"').length - 1;

describe('web print service', () => {
  let ctx: WebContext;
  let api: PhotoBoothApi;
  let eventId: string;
  let frame: Mock<(job: PrintFrameJob) => Promise<void>>;

  beforeEach(async () => {
    ({ ctx, eventId } = await webHarness());
    frame = vi.fn(async () => undefined);
    ctx = { ...ctx, print: new WebPrintService(ctx.db, ctx.settings, frame) };
    api = createWebApi(() => Promise.resolve(ctx));
    clearRingLog();
  });

  afterEach(() => {
    vi.useRealTimers();
    ctx.db.close();
  });

  const request = (over: Partial<PrintRequest> = {}): PrintRequest => ({
    eventId,
    sessionId: 'session-1',
    sheetSessions: ['session-1'],
    printerName: CHROME_PRINTER.name,
    method: 'windows',
    paperSize: '4x6',
    orientation: 'portrait',
    layout: '1-up',
    copies: 1,
    sheetBytes: fakePng(1200, 1800),
    sheetWidth: 1200,
    sheetHeight: 1800,
    ...over
  });

  it('the sheet blob and the job row exist before printFrame is called', async () => {
    const sheetBytes = fakePng(1200, 1800);
    let seen: { status?: string; sheet?: Uint8Array; frameSheet?: Uint8Array } = {};
    frame.mockImplementation(async (job) => {
      const [row] = await ctx.db.getAllFromIndex('printJobs', 'eventId', eventId);
      seen = {
        status: row?.status,
        sheet: await bytesOf(await getBlob(ctx.db, row?.printSheetPath ?? '')),
        frameSheet: await bytesOf(job.sheet)
      };
    });

    const job = unwrap(await api.print.print(request({ sheetBytes })));
    expect(frame).toHaveBeenCalledTimes(1);
    expect(seen).toEqual({ status: 'sent', sheet: new Uint8Array(sheetBytes), frameSheet: new Uint8Array(sheetBytes) });
    expect(job).toMatchObject({
      status: 'completed',
      method: 'windows',
      printerName: CHROME_PRINTER.name,
      printSheetPath: `events/event_${eventId}/print_sheets/print_sheet_${job.id}.png`,
      sheetSessions: JSON.stringify(['session-1']),
      errorCode: null,
      errorMessage: null
    });
  });

  it("a failure marks the job 'failed' with a Spanish message, and retry works", async () => {
    frame.mockRejectedValueOnce(new Error('print() threw'));
    const failed = unwrap(await api.print.print(request()));
    expect(failed.status).toBe('failed');
    expect(failed.errorCode).toBe('PRINT_FAILED');
    expect(failed.errorMessage).toMatch(/^No se pudo imprimir\./);
    expect(readRingLog().at(-1)).toMatchObject({ code: 'PRINT_FAILED', module: 'print' });

    const retried = unwrap(await api.print.retry(failed.id));
    expect(retried).toMatchObject({ id: failed.id, status: 'completed', errorCode: null, errorMessage: null });
    expect(frame).toHaveBeenCalledTimes(2);
    expect(await bytesOf(frame.mock.calls[1]?.[0].sheet ?? null)).toEqual(new Uint8Array(fakePng(1200, 1800)));
    expect(unwrap(await api.print.listJobs(eventId))).toHaveLength(1);
  });

  it('a full browser store fails the job (and the test sheet) with STORAGE_FULL, not "No se pudo imprimir"', async () => {
    const quota = () => new DOMException('quota', 'QuotaExceededError');
    frame.mockRejectedValueOnce(quota());
    const failed = unwrap(await api.print.print(request()));
    expect(failed).toMatchObject({ status: 'failed', errorCode: 'STORAGE_FULL' });
    expect(failed.errorMessage).toMatch(/^El almacenamiento del navegador está lleno\./);
    expect(readRingLog().at(-1)).toMatchObject({ code: 'STORAGE_FULL', module: 'storage' });

    unwrap(await api.print.setSettings({ method: 'windows', printerName: CHROME_PRINTER.name }));
    frame.mockRejectedValueOnce(quota());
    const test = await api.print.printTest({ sheetBytes: fakePng(1200, 1800), sheetWidth: 1200, sheetHeight: 1800 });
    expect(errorOf(test)).toEqual({ code: 'STORAGE_FULL', userMessage: 'El almacenamiento del navegador está lleno.' });
  });

  it('copies=25 renders 20 pages', async () => {
    let html = '';
    frame.mockImplementation(async (job) => {
      html = buildPrintDocument('blob:fake', job.geometry, job.copies);
    });
    const job = unwrap(await api.print.print(request({ copies: 25 })));
    expect(job.copies).toBe(20);
    expect(pageCount(html)).toBe(20);
    expect(html).toContain('@page { size: 4in 6in; margin: 0; }');
  });

  it("'pdf' returns the friendly error and saves nothing", async () => {
    expect(errorOf(await api.print.print(request({ method: 'pdf' })))).toEqual({
      code: 'PRINT_METHOD_UNSUPPORTED',
      userMessage: 'En la versión web usa Imprimir y elige "Guardar como PDF".'
    });
    expect(await ctx.db.count('printJobs')).toBe(0);
    expect(await pathsUnder(ctx, `events/event_${eventId}/print_sheets`)).toEqual([]);
    expect(frame).not.toHaveBeenCalled();
  });

  it("'image' copies the sheet to exports/print_<job>.png without printing", async () => {
    const sheetBytes = fakePng(1200, 1800);
    const job = unwrap(await api.print.print(request({ method: 'image', printerName: null, sheetBytes })));
    expect(job).toMatchObject({ status: 'completed', method: 'image' });
    expect(await bytesOf(await getBlob(ctx.db, `exports/print_${job.id}.png`))).toEqual(new Uint8Array(sheetBytes));
    expect(frame).not.toHaveBeenCalled();
  });

  it('a landscape sheet is rotated onto the portrait 4x6 page', async () => {
    unwrap(await api.print.print(request({ sheetBytes: fakePng(1800, 1200), sheetWidth: 1800, sheetHeight: 1200 })));
    const job = frame.mock.calls[0]?.[0] as PrintFrameJob;
    expect(job.geometry).toMatchObject({ pageWidthIn: 4, pageHeightIn: 6, rotate: true });
    const html = buildPrintDocument('blob:x', job.geometry, 2);
    expect(pageCount(html)).toBe(2);
    expect(html).toContain('transform: rotate(90deg)');
    expect(html).toContain('width: 6in; height: 4in; left: -1in; top: 1in;');
  });

  it('two concurrent retries of one failed job print it once and resolve to the same record', async () => {
    frame.mockRejectedValueOnce(new Error('print() threw'));
    const failed = unwrap(await api.print.print(request()));
    let release: () => void = () => undefined;
    frame.mockImplementationOnce(() => new Promise<void>((resolve) => (release = resolve)));
    const pending = Promise.all([api.print.retry(failed.id), api.print.retry(failed.id)]);
    await vi.waitFor(() => expect(frame.mock.calls.length).toBeGreaterThanOrEqual(2));
    release();
    const [a, b] = (await pending).map(unwrap);
    expect(frame).toHaveBeenCalledTimes(2); // the first print + ONE retry
    expect(a).toEqual(b);
    expect(a).toMatchObject({ id: failed.id, status: 'completed' });
  });

  it('a retry after the previous one settled (failed or thrown) runs again', async () => {
    frame.mockRejectedValueOnce(new Error('spooler down'));
    const failed = unwrap(await api.print.print(request()));
    frame.mockRejectedValueOnce(new Error('spooler down'));
    expect(unwrap(await api.print.retry(failed.id)).status).toBe('failed');

    const sheet = await getBlob(ctx.db, failed.printSheetPath);
    await ctx.db.delete('files', failed.printSheetPath);
    expect(errorOf(await api.print.retry(failed.id))?.code).toBe('PRINT_SHEET_FAILED');
    await putFile(ctx.db, failed.printSheetPath, sheet as Blob);

    expect(unwrap(await api.print.retry(failed.id)).status).toBe('completed');
    expect(frame).toHaveBeenCalledTimes(3); // print + failed retry + this retry; the thrown one never printed
  });

  it('direct print without a printer fails like the desktop (PRINTER_NOT_SELECTED) and can be retried', async () => {
    const job = unwrap(await api.print.print(request({ printerName: null })));
    expect(job).toMatchObject({ status: 'failed', errorCode: 'PRINTER_NOT_SELECTED' });
    expect(job.errorMessage).toBe('No hay impresora configurada. Elige la impresora en Configuración → Impresora.');
    expect(frame).not.toHaveBeenCalled();
  });

  it('retry reads the stored sheet size, moves to the configured printer and reports missing jobs', async () => {
    unwrap(await api.print.setSettings({ method: 'windows', printerName: CHROME_PRINTER.name }));
    frame.mockRejectedValueOnce(new Error('x'));
    const failed = unwrap(
      await api.print.print(
        request({ printerName: 'EPSON L8050', sheetBytes: fakePng(1800, 1200), sheetWidth: 0, sheetHeight: 0 })
      )
    );
    const retried = unwrap(await api.print.retry(failed.id));
    expect(retried.printerName).toBe(CHROME_PRINTER.name);
    expect(frame.mock.calls[1]?.[0].geometry.rotate).toBe(true);

    expect(errorOf(await api.print.retry('no-such-job'))).toEqual({
      code: 'PRINT_JOB_NOT_FOUND',
      userMessage: 'No se encontró el trabajo de impresión.'
    });
    await ctx.db.delete('files', failed.printSheetPath);
    expect(errorOf(await api.print.retry(failed.id))?.code).toBe('PRINT_SHEET_FAILED');
  });

  it('listJobs is newest first; listPrinters is the Chrome default; test is true', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-05T20:00:00.000Z'));
    const a = unwrap(await api.print.print(request()));
    vi.setSystemTime(new Date('2026-12-05T20:01:00.000Z'));
    const b = unwrap(await api.print.print(request({ method: 'image' })));
    expect(unwrap(await api.print.listJobs(eventId)).map((j) => j.id)).toEqual([b.id, a.id]);
    expect(unwrap(await api.print.listPrinters())).toEqual([
      { name: 'chrome-default', displayName: 'Impresora predeterminada de Windows (Chrome)', isDefault: true }
    ]);
    expect(unwrap(await api.print.test('chrome-default'))).toBe(true);
    expect(errorOf(await api.print.test(''))?.code).toBe('INVALID_ARGUMENT');
  });

  it('print settings round-trip and an invalid patch gives the desktop INVALID_SETTINGS message', async () => {
    expect(unwrap(await api.print.getSettings())).toEqual({
      printerName: null,
      method: 'image',
      layoutMode: 'auto',
      paperSource: 'driver'
    });
    expect(unwrap(await api.print.setSettings({ method: 'windows', printerName: ' chrome-default ' }))).toMatchObject({
      method: 'windows',
      printerName: 'chrome-default'
    });
    expect(errorOf(await api.print.setSettings({ method: 'pdf' as never }))).toEqual({
      code: 'INVALID_SETTINGS',
      userMessage: 'No se pudo guardar la configuración de la impresora.'
    });
  });

  it('printTest saves the sheet first, prints one copy through the frame, refuses virtual printers', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-05T20:00:00.000Z'));
    const test = { sheetBytes: fakePng(1200, 1800), sheetWidth: 1200, sheetHeight: 1800 };
    expect(unwrap(await api.print.printTest(test))).toEqual({
      method: 'image',
      printerName: null,
      savedPath: 'exports/print_test_2026-12-05T20-00-00-000Z.png',
      warning: null
    });
    expect(await getBlob(ctx.db, 'exports/print_tests/sheet_2026-12-05T20-00-00-000Z.png')).not.toBeNull();

    unwrap(await api.print.setSettings({ method: 'windows', printerName: 'chrome-default' }));
    expect(unwrap(await api.print.printTest(test))).toEqual({
      method: 'windows',
      printerName: 'chrome-default',
      savedPath: null,
      warning: null
    });
    expect(frame.mock.calls[0]?.[0].copies).toBe(1);

    unwrap(await api.print.setSettings({ printerName: 'Microsoft Print to PDF' }));
    expect(errorOf(await api.print.printTest(test))?.code).toBe('PRINTER_NOT_SUITABLE');
    expect(errorOf(await api.print.printTest({ ...test, sheetWidth: 0 }))?.code).toBe('PRINT_RENDER_FAILED');
  });

  it('rejects malformed requests like asPrintRequest', async () => {
    expect(errorOf(await api.print.print({ ...request(), sheetBytes: 'x' as never }))).toEqual({
      code: 'PRINT_RENDER_FAILED',
      userMessage: 'No se pudo preparar la hoja de impresión.'
    });
    expect(errorOf(await api.print.print({ ...request(), eventId: '' }))?.code).toBe('INVALID_ARGUMENT');
    expect(await ctx.db.count('printJobs')).toBe(0);
  });
});
