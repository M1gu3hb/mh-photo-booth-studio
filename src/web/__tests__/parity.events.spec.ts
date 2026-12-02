import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EventRecord } from '@shared/types/entities';
import type { Result } from '@shared/types/result';
import { openNodeSqlite } from '../../../test/helpers/nodeSqlite';
import { setContext, type AppContext } from '../../main/context';
import { registerEventHandlers } from '../../main/ipc/events.handlers';
import { runMigrations } from '../../main/services/database/migrate';
import { createRepositories } from '../../main/services/database/repositories';
import type { Db } from '../../main/services/database/types';
import { EventService } from '../../main/services/events/EventService';
import { StorageService } from '../../main/services/storage/StorageService';
import { eventsApi } from '../api/events';
import { createWebContext, type WebContext } from '../context';
import { openWebDb } from '../db/schema';
import { getBlob } from '../files/fileStore';

type Handler = (event: unknown, ...args: unknown[]) => Promise<Result<unknown>>;

const { handlers } = vi.hoisted(() => ({ handlers: new Map<string, Handler>() }));
vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, fn: Handler) => handlers.set(channel, fn) }
}));

const VALID = {
  name: 'XV Ana',
  eventType: 'xv',
  eventDate: '2026-12-05',
  clientReference: '  Ref 1  ',
  templateId: null,
  defaultPhotoCount: 3,
  defaultCopies: 2,
  qrEnabled: true,
  qrLink: ' https://example.com/galeria ',
  enablePhotos: true,
  enableVideos: false,
  webUploadEnabled: true,
  videoTemplateId: null
};

/** Raw IPC payloads, as a buggy or old renderer could send them (all rejected). */
const INVALID_PAYLOADS: Array<[string, unknown]> = [
  ['null payload', null],
  ['string payload', 'evento'],
  ['empty object', {}],
  ['blank name', { ...VALID, name: '   ' }],
  ['unknown type', { ...VALID, eventType: 'cumple' }],
  ['missing type', { ...VALID, eventType: undefined }],
  ['5 photos', { ...VALID, defaultPhotoCount: 5 }],
  ['0 copies', { ...VALID, defaultCopies: 0 }],
  ['21 copies', { ...VALID, defaultCopies: 21 }],
  ['fractional copies', { ...VALID, defaultCopies: 1.5 }],
  ['no capture mode', { ...VALID, enablePhotos: false, enableVideos: false }],
  ['QR without link', { ...VALID, qrLink: null }],
  ['QR with blank link', { ...VALID, qrLink: '   ' }],
  ['QR with ftp link', { ...VALID, qrLink: 'ftp://example.com' }],
  ['QR with text link', { ...VALID, qrLink: 'mi galería' }]
];

const view = (result: Result<unknown>) =>
  result.ok
    ? { ok: true }
    : { ok: false, code: result.error.code, userMessage: result.error.userMessage, action: result.error.action };

describe('parity: events (desktop events.handlers + EventService vs web)', () => {
  let dir: string;
  let sqlite: Db;
  let desktopEvents: EventService;
  let web: WebContext;
  let api: ReturnType<typeof eventsApi>;
  const desktop = (channel: string, ...args: unknown[]) => (handlers.get(channel) as Handler)({}, ...args);

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-05T18:00:00.000Z'));
    dir = mkdtempSync(join(tmpdir(), 'pbs-parity-events-'));
    sqlite = openNodeSqlite();
    runMigrations(sqlite);
    const repos = createRepositories(sqlite);
    const storage = new StorageService(dir);
    storage.ensureStructure();
    desktopEvents = new EventService(repos, storage);
    setContext({ db: sqlite, repos, storage, events: desktopEvents } as unknown as AppContext);
    if (handlers.size === 0) registerEventHandlers();
    web = await createWebContext(await openWebDb(`parity-events-${randomUUID()}`));
    api = eventsApi(() => Promise.resolve(web));
  });

  afterEach(() => {
    web.db.close();
    sqlite.close();
    rmSync(dir, { recursive: true, force: true });
    vi.useRealTimers();
  });

  it.each(INVALID_PAYLOADS)('create rejects %s with the same message', async (_label, payload) => {
    const expected = view(await desktop('events:create', payload));
    expect(expected.ok).toBe(false);
    expect(view(await api.create(payload as never))).toEqual(expected);
  });

  it('coerces odd field types exactly like asEventInput (text photo count falls back to 3)', async () => {
    const payload = { ...VALID, defaultPhotoCount: '5', qrEnabled: 'yes', enablePhotos: 0 };
    const d = (await desktop('events:create', payload)) as { ok: true; data: EventRecord };
    const w = await api.create(payload as never);
    if (!w.ok) throw new Error(w.error.userMessage);
    expect(w.data).toMatchObject({ defaultPhotoCount: 3, qrEnabled: 0, qrLink: null, enablePhotos: 1 });
    const { id: _d, ...desktopFields } = d.data;
    const { id: _w, ...webFields } = w.data;
    expect(webFields).toEqual(desktopFields);
  });

  it.each(INVALID_PAYLOADS)('update rejects %s with the same message', async (_label, payload) => {
    const desktopId = ((await desktop('events:create', VALID)) as { data: EventRecord }).data.id;
    const webCreated = await api.create(VALID);
    if (!webCreated.ok) throw new Error('web create failed');
    const expected = view(await desktop('events:update', desktopId, payload));
    expect(view(await api.update(webCreated.data.id, payload as never))).toEqual(expected);
  });

  it.each([
    ['events:update', ['', VALID]],
    ['events:update', [42, VALID]],
    ['events:update', ['no-such-event', VALID]],
    ['events:archive', ['   ']],
    ['events:setActive', [undefined]],
    ['events:setActive', ['no-such-event']],
    ['events:markReady', [null]],
    ['events:isReady', ['']]
  ] as Array<[string, unknown[]]>)('%s(%j) fails the same way', async (channel, args) => {
    const method = channel.split(':')[1] as keyof typeof api;
    const expected = view(await desktop(channel, ...args));
    expect(expected.ok).toBe(false);
    const call = api[method] as (...a: unknown[]) => Promise<Result<unknown>>;
    expect(view(await call(...args))).toEqual(expected);
  });

  it('creates the same record, event.json and active event', async () => {
    const d = (await desktop('events:create', VALID)) as { ok: true; data: EventRecord };
    const w = await api.create(VALID);
    if (!w.ok) throw new Error(w.error.userMessage);
    const strip = ({ id: _id, ...rest }: EventRecord) => rest;
    expect(strip(w.data)).toEqual(strip(d.data));
    expect(Object.keys(w.data)).toEqual(Object.keys(d.data));

    const desktopJson = readFileSync(join(dir, 'events', `event_${d.data.id}`, 'event.json'), 'utf8');
    const webJson = await (await getBlob(web.db, `events/event_${w.data.id}/event.json`))?.text();
    expect(webJson).toBe(desktopJson.split(d.data.id).join(w.data.id));

    expect(view(await desktop('events:getActive'))).toEqual({ ok: true });
    expect(((await api.getActive()) as { data: EventRecord }).data.id).toBe(w.data.id);
  });

  it('update, list order, archive, setActive on archived and ready flags match', async () => {
    const create = async (name: string) => {
      const d = ((await desktop('events:create', { ...VALID, name })) as { data: EventRecord }).data;
      const w = ((await api.create({ ...VALID, name })) as { data: EventRecord }).data;
      vi.setSystemTime(new Date(Date.now() + 60_000));
      return { d, w };
    };
    const a = await create('A');
    const b = await create('B');
    const c = await create('C');

    await desktop('events:update', a.d.id, { ...VALID, name: 'A2', qrEnabled: false });
    const updated = await api.update(a.w.id, { ...VALID, name: 'A2', qrEnabled: false });
    expect(updated.ok && updated.data.qrLink).toBeNull();
    vi.setSystemTime(new Date(Date.now() + 60_000));

    await desktop('events:archive', c.d.id);
    await api.archive(c.w.id);

    const names = (result: Result<unknown>) => (result as { data: EventRecord[] }).data.map((e) => e.name);
    expect(names(await api.list())).toEqual(names(await desktop('events:list')));
    expect(names(await api.list())).toEqual(['A2', 'B']);

    // C was active (created last) and is now archived: both clear the active event.
    expect((await desktop('events:getActive')) as unknown).toEqual({ ok: true, data: null });
    expect(await api.getActive()).toEqual({ ok: true, data: null });

    expect(view(await api.setActive(c.w.id))).toEqual(view(await desktop('events:setActive', c.d.id)));
    expect(view(await api.setActive(c.w.id))).toMatchObject({ userMessage: 'No se puede activar un evento archivado.' });

    expect(await api.isReady(b.w.id)).toEqual(await desktop('events:isReady', b.d.id));
    expect(await api.markReady(b.w.id)).toEqual(await desktop('events:markReady', b.d.id));
    expect(await api.isReady(b.w.id)).toEqual({ ok: true, data: true });
    expect(web.kv.get(`event_ready:${b.w.id}`)).toBe('1');
  });

  it('active event and ready flags persist across a reload (new context, same database)', async () => {
    const created = (await api.create(VALID)) as { data: EventRecord };
    await api.markReady(created.data.id);
    const name = web.db.name;
    web.db.close();
    web = await createWebContext(await openWebDb(name));
    const reloaded = eventsApi(() => Promise.resolve(web));
    expect(((await reloaded.getActive()) as { data: EventRecord }).data.id).toBe(created.data.id);
    expect(await reloaded.isReady(created.data.id)).toEqual({ ok: true, data: true });
    expect(((await reloaded.list()) as { data: EventRecord[] }).data).toHaveLength(1);
  });
});
