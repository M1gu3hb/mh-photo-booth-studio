import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrintTemplateRecord } from '@shared/types/entities';
import type { PrintTemplateWithSlots } from '@shared/types/printTemplates';
import type { Result } from '@shared/types/result';
import { openNodeSqlite } from '../../../test/helpers/nodeSqlite';
import { setContext, type AppContext } from '../../main/context';
import { registerPrintTemplateHandlers } from '../../main/ipc/printTemplates.handlers';
import { runMigrations } from '../../main/services/database/migrate';
import { createRepositories } from '../../main/services/database/repositories';
import type { Db } from '../../main/services/database/types';
import { EventService } from '../../main/services/events/EventService';
import { PrintTemplateService } from '../../main/services/printTemplates/PrintTemplateService';
import { StorageService } from '../../main/services/storage/StorageService';
import { printTemplatesApi } from '../api/printTemplates';
import { createWebContext, type WebContext } from '../context';
import { openWebDb } from '../db/schema';

/**
 * Parity of printTemplates.* (final spec §5): the web port must answer exactly like
 * src/main/ipc/printTemplates.handlers.ts + PrintTemplateService for the same raw
 * payloads — coercion, Spanish errors, list order and slot order.
 */

type Handler = (event: unknown, ...args: unknown[]) => Promise<Result<unknown>>;

const { handlers } = vi.hoisted(() => ({ handlers: new Map<string, Handler>() }));
vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, fn: Handler) => handlers.set(channel, fn) }
}));

const EVENT = {
  name: 'Boda',
  eventType: 'boda',
  eventDate: '2026-12-05',
  clientReference: null,
  templateId: null,
  defaultPhotoCount: 3,
  defaultCopies: 1,
  qrEnabled: false,
  qrLink: null,
  enablePhotos: true,
  enableVideos: false,
  webUploadEnabled: false,
  videoTemplateId: null
};

/** Raw create inputs, odd ones included (the handler coerces them). */
const CREATE_INPUTS: Array<[string, unknown]> = [
  ['grid 4x6', { name: '  Tira doble  ', photoTemplateId: 'tpl-1', paperKey: '4x6', orientation: 'landscape', mode: 'grid', cellCount: 2 }],
  ['empty object', {}],
  ['null input', null],
  ['blank name, bogus mode', { name: '   ', mode: 'mosaic', cellCount: -4, orientation: 'sideways' }],
  ['long name, fractional cells', { name: 'x'.repeat(200), mode: 'custom', cellCount: 3.9, paperKey: '' }],
  ['text cells', { name: 'Hoja', mode: 'full', cellCount: '6', photoTemplateId: 7 }]
];

const SLOTS = [
  { x: 0.1, y: 0.1, width: 0.4, height: 0.3, rotation: 0, zIndex: 2 },
  { x: '0.5', y: null, width: 0.4, height: 0.3, rotation: 'x', zIndex: 0 },
  { x: 0.2, y: 0.6, width: 0.3, height: 0.3, rotation: 90, zIndex: 2 },
  { x: 0.7, y: 0.6, width: 0.2, height: 0.2 }
];

const view = (result: Result<unknown>) =>
  result.ok
    ? { ok: true }
    : { ok: false, code: result.error.code, userMessage: result.error.userMessage, action: result.error.action };

/** A record without ids, the event id or timestamps (they differ between the two stores). */
function fields(record: PrintTemplateRecord) {
  const { id: _id, eventId: _event, createdAt: _c, updatedAt: _u, ...rest } = record;
  return rest;
}

function shape(data: PrintTemplateWithSlots) {
  return {
    template: fields(data.template),
    slots: data.slots.map(({ id: _id, printTemplateId: _pt, ...slot }) => slot)
  };
}

describe('parity: printTemplates (desktop handlers + PrintTemplateService vs web)', () => {
  let dir: string;
  let sqlite: Db;
  let web: WebContext;
  let api: ReturnType<typeof printTemplatesApi>;
  let desktopEvent: string;
  let webEvent: string;
  const desktop = (channel: string, ...args: unknown[]) => (handlers.get(channel) as Handler)({}, ...args);

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'pbs-parity-pt-'));
    sqlite = openNodeSqlite();
    runMigrations(sqlite);
    const repos = createRepositories(sqlite);
    const storage = new StorageService(dir);
    storage.ensureStructure();
    const events = new EventService(repos, storage);
    desktopEvent = (await events.create(EVENT)).id;
    setContext({ db: sqlite, repos, storage, events, printTemplates: new PrintTemplateService(repos, sqlite) } as unknown as AppContext);
    if (handlers.size === 0) registerPrintTemplateHandlers();
    web = await createWebContext(await openWebDb(`parity-pt-${randomUUID()}`));
    webEvent = (await web.events.create(EVENT)).id;
    api = printTemplatesApi(() => Promise.resolve(web));
  });

  afterEach(() => {
    web.db.close();
    sqlite.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it.each(CREATE_INPUTS)('create coerces %s exactly like the desktop', async (_label, input) => {
    const d = (await desktop('printTemplates:create', desktopEvent, input)) as Result<PrintTemplateRecord>;
    const w = await api.create(webEvent, input as never);
    expect(view(w)).toEqual(view(d));
    if (d.ok && w.ok) {
      expect(fields(w.data)).toEqual(fields(d.data));
      expect(w.data.eventId).toBe(webEvent);
    }
  });

  it.each([
    ['list', ['']],
    ['list', [42]],
    ['get', ['']],
    ['get', ['no-such-template']],
    ['create', ['', { name: 'x' }]],
    ['create', [undefined, { name: 'x' }]],
    ['save', [null, { name: 'x' }]],
    ['save', ['no-such-template', { name: 'x' }]],
    ['delete', ['']]
  ])('%s(%j) gives the same Result', async (method, args) => {
    const expected = view(await desktop(`printTemplates:${method}`, ...args));
    const call = api[method as keyof typeof api] as (...a: unknown[]) => Promise<Result<unknown>>;
    expect(view(await call(...args))).toEqual(expected);
  });

  it('save replaces the slots, coerces them and returns them ordered by zIndex (ties keep their order)', async () => {
    const d = (await desktop('printTemplates:create', desktopEvent, { name: 'Libre', mode: 'custom' })) as Result<PrintTemplateRecord>;
    const w = await api.create(webEvent, { name: 'Libre', mode: 'custom' } as never);
    if (!d.ok || !w.ok) throw new Error('create failed');
    const payload = { name: ' Libre 2 ', mode: 'custom', cellCount: 4, paperKey: '5x7', orientation: 'portrait', slots: SLOTS };
    const ds = (await desktop('printTemplates:save', d.data.id, payload)) as Result<PrintTemplateWithSlots>;
    const ws = await api.save(w.data.id, payload as never);
    if (!ds.ok || !ws.ok) throw new Error('save failed');
    expect(shape(ws.data)).toEqual(shape(ds.data));
    expect(ws.data.slots.every((slot) => slot.printTemplateId === w.data.id)).toBe(true);

    // A second save replaces every slot (no leftovers).
    const again = { ...payload, slots: [SLOTS[0]] };
    const d2 = (await desktop('printTemplates:save', d.data.id, again)) as Result<PrintTemplateWithSlots>;
    const w2 = await api.save(w.data.id, again as never);
    if (!d2.ok || !w2.ok) throw new Error('second save failed');
    expect(shape(w2.data)).toEqual(shape(d2.data));
    expect(await web.db.count('printTemplateSlots')).toBe(1);
  });

  it('lists the event templates most recently updated first, and delete removes the template and its slots', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const ids: string[] = [];
      for (const [i, name] of ['A', 'B', 'C'].entries()) {
        vi.setSystemTime(new Date(Date.UTC(2026, 11, 5, 18, i)));
        await desktop('printTemplates:create', desktopEvent, { name });
        const created = await api.create(webEvent, { name } as never);
        if (created.ok) ids.push(created.data.id);
      }
      vi.setSystemTime(new Date(Date.UTC(2026, 11, 5, 19)));
      const dList = (await desktop('printTemplates:list', desktopEvent)) as Result<PrintTemplateRecord[]>;
      await api.save(ids[0], { name: 'A', slots: [SLOTS[0]] } as never);
      const firstDesktop = dList.ok ? dList.data.find((t) => t.name === 'A') : undefined;
      if (firstDesktop) await desktop('printTemplates:save', firstDesktop.id, { name: 'A', slots: [SLOTS[0]] });

      const d = (await desktop('printTemplates:list', desktopEvent)) as Result<PrintTemplateRecord[]>;
      const w = await api.list(webEvent);
      if (!d.ok || !w.ok) throw new Error('list failed');
      expect(w.data.map((t) => t.name)).toEqual(d.data.map((t) => t.name));
      expect(w.data.map((t) => t.name)).toEqual(['A', 'C', 'B']);

      expect(view(await api.delete(ids[0]))).toEqual({ ok: true });
      expect(view(await api.delete(ids[0]))).toEqual({ ok: true });
      expect(await web.db.count('printTemplateSlots')).toBe(0);
      const after = await api.list(webEvent);
      expect(after.ok && after.data.map((t) => t.name)).toEqual(['C', 'B']);
      const other = await api.list('another-event');
      expect(other.ok && other.data).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});
