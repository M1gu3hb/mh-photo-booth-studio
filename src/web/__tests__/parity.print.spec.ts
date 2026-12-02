import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrintJobRecord } from '@shared/types/entities';
import type { PrintRequest, PrintTestRequest, PrintTestResult } from '@shared/types/print';
import type { Result } from '@shared/types/result';
import { openNodeSqlite } from '../../../test/helpers/nodeSqlite';
import { setContext, type AppContext } from '../../main/context';
import { registerPrintHandlers } from '../../main/ipc/print.handlers';
import { runMigrations } from '../../main/services/database/migrate';
import { createRepositories } from '../../main/services/database/repositories';
import type { Db } from '../../main/services/database/types';
import { SettingsService } from '../../main/services/settings/SettingsService';
import { printApi } from '../api/print';
import { createWebContext, type WebContext } from '../context';
import { openWebDb } from '../db/schema';
import { WebPrintService } from '../print/printService';
import { fakePng } from './sessionHelpers';

/**
 * Parity of the print argument checks (src/web/print/printRequest.ts is a copy of
 * the ones in src/main/ipc/print.handlers.ts): the same raw payloads must give the
 * same Spanish errors, and the services must receive the same coerced requests.
 * The print services themselves are stubbed on both sides.
 */

type Handler = (event: unknown, ...args: unknown[]) => Promise<Result<unknown>>;

const { handlers } = vi.hoisted(() => ({ handlers: new Map<string, Handler>() }));
vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, fn: Handler) => handlers.set(channel, fn) }
}));

const view = (result: Result<unknown>) =>
  result.ok
    ? { ok: true }
    : { ok: false, code: result.error.code, userMessage: result.error.userMessage, action: result.error.action };

const SHEET = fakePng(1200, 1800);

const VALID_PRINT = {
  eventId: 'event-1',
  sessionId: 'session-1',
  sheetSessions: ['session-1'],
  printerName: 'chrome-default',
  method: 'windows',
  paperSize: '4x6',
  orientation: 'portrait',
  layout: '1-up',
  copies: 2,
  sheetBytes: SHEET,
  sheetWidth: 1200,
  sheetHeight: 1800
};

/** Raw print:print payloads, odd and invalid ones included. */
const PRINT_PAYLOADS: Array<[string, unknown]> = [
  ['valid', VALID_PRINT],
  [
    'odd fields coerced',
    {
      ...VALID_PRINT,
      method: 'weird',
      orientation: 'sideways',
      sessionId: '',
      sheetSessions: 'session-1',
      printerName: '',
      paperSize: 7,
      layout: null,
      sheetWidth: '1200',
      sheetHeight: undefined
    }
  ],
  ['pdf method', { ...VALID_PRINT, method: 'pdf', orientation: 'landscape' }],
  ['25 copies', { ...VALID_PRINT, copies: 25 }],
  ['0 copies', { ...VALID_PRINT, copies: 0 }],
  ['negative copies', { ...VALID_PRINT, copies: -3 }],
  ['fractional copies', { ...VALID_PRINT, copies: 2.7 }],
  ['text copies', { ...VALID_PRINT, copies: '5' }],
  ['NaN copies', { ...VALID_PRINT, copies: Number.NaN }],
  ['sheetBytes missing', { ...VALID_PRINT, sheetBytes: undefined }],
  ['sheetBytes as a view', { ...VALID_PRINT, sheetBytes: new Uint8Array(SHEET) }],
  ['blank eventId', { ...VALID_PRINT, eventId: '' }],
  ['numeric eventId', { ...VALID_PRINT, eventId: 5 }],
  ['null payload', null],
  ['string payload', 'imprimir']
];

const VALID_TEST = { sheetBytes: SHEET, sheetWidth: 1200, sheetHeight: 1800 };

const TEST_PAYLOADS: Array<[string, unknown]> = [
  ['valid', VALID_TEST],
  ['zero width', { ...VALID_TEST, sheetWidth: 0 }],
  ['negative height', { ...VALID_TEST, sheetHeight: -1 }],
  ['text width', { ...VALID_TEST, sheetWidth: '1200' }],
  ['empty buffer', { ...VALID_TEST, sheetBytes: new ArrayBuffer(0) }],
  ['sheetBytes missing', { sheetWidth: 1200, sheetHeight: 1800 }],
  ['null payload', null]
];

const SETTINGS_PATCHES: Array<[string, unknown]> = [
  ['pdf method', { method: 'pdf' }],
  ['array', []],
  ['number', 42],
  ['null', null],
  ['string', 'windows'],
  ['numeric printer', { printerName: 5 }],
  ['long printer name', { printerName: 'x'.repeat(500) }],
  ['bogus layout', { layoutMode: 'bogus' }],
  ['bogus paper source', { paperSource: 'tray-9' }],
  ['valid direct print', { method: 'windows', printerName: '  chrome-default  ' }],
  ['valid layout and source', { layoutMode: 'auto', paperSource: 'driver' }],
  ['clear printer', { printerName: '' }],
  ['empty patch', {}]
];

const ID_ARGS: unknown[] = ['', 42, null, undefined];

describe('parity: print argument checks (desktop print.handlers vs web)', () => {
  let sqlite: Db;
  let web: WebContext;
  let api: ReturnType<typeof printApi>;
  const seen = { desktop: [] as unknown[], web: [] as unknown[] };
  const desktop = (channel: string, ...args: unknown[]) => (handlers.get(channel) as Handler)({}, ...args);
  const job = { id: 'job-1', status: 'completed' } as PrintJobRecord;
  const testResult: PrintTestResult = { method: 'image', printerName: null, savedPath: 'x.png', warning: null };

  beforeEach(async () => {
    seen.desktop = [];
    seen.web = [];
    sqlite = openNodeSqlite();
    runMigrations(sqlite);
    const repos = createRepositories(sqlite);
    const desktopPrint = {
      print: async (request: PrintRequest) => (seen.desktop.push(request), job),
      printTest: async (request: PrintTestRequest) => (seen.desktop.push(request), testResult),
      retry: async (id: string) => (seen.desktop.push(id), job),
      listJobs: (id: string) => (seen.desktop.push(id), []),
      testPrinter: async (name: string) => (seen.desktop.push(name), true),
      listPrinters: async () => []
    };
    setContext({ db: sqlite, repos, settings: new SettingsService(repos.settings), print: desktopPrint } as unknown as AppContext);
    if (handlers.size === 0) registerPrintHandlers();

    web = await createWebContext(await openWebDb(`parity-print-${randomUUID()}`));
    const webPrint = new WebPrintService(web.db, web.settings, async () => undefined);
    vi.spyOn(webPrint, 'print').mockImplementation(async (request) => (seen.web.push(request), job));
    vi.spyOn(webPrint, 'printTest').mockImplementation(async (request) => (seen.web.push(request), testResult));
    vi.spyOn(webPrint, 'retry').mockImplementation(async (id) => (seen.web.push(id), job));
    vi.spyOn(webPrint, 'listJobs').mockImplementation(async (id) => (seen.web.push(id), []));
    web = { ...web, print: webPrint };
    api = printApi(() => Promise.resolve(web));
  });

  afterEach(() => {
    web.db.close();
    sqlite.close();
    vi.restoreAllMocks();
  });

  it.each(PRINT_PAYLOADS)('print: %s gives the same Result and the same coerced request', async (_label, payload) => {
    expect(view(await api.print(payload as never))).toEqual(view(await desktop('print:print', payload)));
    expect(seen.web).toEqual(seen.desktop);
  });

  it.each(TEST_PAYLOADS)('printTest: %s gives the same Result and the same coerced request', async (_label, payload) => {
    expect(view(await api.printTest(payload as never))).toEqual(view(await desktop('print:printTest', payload)));
    expect(seen.web).toEqual(seen.desktop);
  });

  it('setSettings: every patch gives the same Result and the same saved settings, in sequence', async () => {
    expect(await api.getSettings()).toEqual(await desktop('print:getSettings'));
    for (const [label, patch] of SETTINGS_PATCHES) {
      const expected = await desktop('print:setSettings', patch);
      const actual = await api.setSettings(patch as never);
      expect(view(actual), label).toEqual(view(expected));
      if (expected.ok) expect(actual, label).toEqual(expected);
      expect(await api.getSettings(), label).toEqual(await desktop('print:getSettings'));
    }
  });

  it('retry, listJobs and test reject the same ids and pass valid ones through', async () => {
    const channels = [
      ['retry', 'print:retry'],
      ['listJobs', 'print:listJobs'],
      ['test', 'print:test']
    ] as const;
    for (const [method, channel] of channels) {
      for (const arg of ID_ARGS) {
        expect(view(await api[method](arg as string)), `${method}(${String(arg)})`).toEqual(
          view(await desktop(channel, arg))
        );
      }
      expect(view(await api[method]('id-1'))).toEqual(view(await desktop(channel, 'id-1')));
    }
    // test() has no browser service behind it; retry and listJobs reach it with the same id.
    expect(seen.web).toEqual(['id-1', 'id-1']);
    expect(seen.desktop).toEqual(['id-1', 'id-1', 'id-1']);
  });
});
