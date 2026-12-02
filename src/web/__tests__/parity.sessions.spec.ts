import { resolveObjectURL } from 'node:buffer';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import { strFromU8, unzipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Result } from '@shared/types/result';
import type { SessionStartResult } from '@shared/types/session';
import type { SessionPhotoRecord, SessionRecord } from '@shared/types/entities';
import { openNodeSqlite } from '../../../test/helpers/nodeSqlite';
import { setContext, type AppContext } from '../../main/context';
import { registerHistoryHandlers } from '../../main/ipc/history.handlers';
import { registerSessionHandlers } from '../../main/ipc/sessions.handlers';
import { runMigrations } from '../../main/services/database/migrate';
import { createRepositories, type Repositories } from '../../main/services/database/repositories';
import { seedPosePacks } from '../../main/services/database/seed';
import type { Db } from '../../main/services/database/types';
import { SessionService } from '../../main/services/sessions/SessionService';
import { StorageService } from '../../main/services/storage/StorageService';
import type { WebContext } from '../context';
import { composition, fakeJpeg, SESSION_EVENT, unwrap, webHarness } from './sessionHelpers';
import type { PhotoBoothApi } from '@shared/types/api';

type Handler = (event: unknown, ...args: unknown[]) => Promise<Result<unknown>>;

const { handlers, savePath } = vi.hoisted(() => ({ handlers: new Map<string, Handler>(), savePath: { value: '' } }));
vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, fn: Handler) => handlers.set(channel, fn) },
  shell: { openPath: async () => '' },
  dialog: { showSaveDialog: async () => ({ canceled: false, filePath: savePath.value }) }
}));

const view = (result: Result<unknown>) =>
  result.ok
    ? { ok: true }
    : { ok: false, code: result.error.code, userMessage: result.error.userMessage, action: result.error.action };

/** SESSION_EVENT as a desktop events row (0/1 flags). */
const desktopEvent = () => ({
  ...SESSION_EVENT,
  qrEnabled: 0,
  enablePhotos: 1,
  enableVideos: 0,
  webUploadEnabled: 0,
  status: 'active' as const,
  webEventFolio: null
});

const data = <T>(result: Result<unknown>): T => {
  if (!result.ok) throw new Error(result.error.userMessage);
  return result.data as T;
};

describe('parity: sessions + history (desktop handlers + SessionService vs web)', () => {
  let dir: string;
  let sqlite: Db;
  let repos: Repositories;
  let web: WebContext;
  let api: PhotoBoothApi;
  let d: { event: string; template: string };
  let w: { event: string };
  const desktop = (channel: string, ...args: unknown[]) => (handlers.get(channel) as Handler)({}, ...args);

  /** Replaces every id of either side with a placeholder so records and texts compare 1:1. */
  const scrub = (text: string, ids: Record<string, string>) =>
    Object.entries(ids)
      .reduce((out, [id, label]) => out.split(id).join(label), text)
      .replace(/"id": "[^"]+"/g, '"id": "ID"');
  const sameRecord = (desktopValue: unknown, webValue: unknown, dIds: Record<string, string>, wIds: Record<string, string>) =>
    expect(scrub(JSON.stringify(webValue, null, 2), wIds)).toBe(scrub(JSON.stringify(desktopValue, null, 2), dIds));

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-05T18:00:00.000Z'));
    dir = mkdtempSync(join(tmpdir(), 'pbs-parity-sessions-'));
    sqlite = openNodeSqlite();
    runMigrations(sqlite);
    repos = createRepositories(sqlite);
    seedPosePacks(sqlite, repos);
    const storage = new StorageService(dir);
    storage.ensureStructure();
    setContext({ db: sqlite, repos, storage, sessions: new SessionService(repos, storage, sqlite) } as unknown as AppContext);
    if (handlers.size === 0) {
      registerSessionHandlers();
      registerHistoryHandlers();
    }
    const template = repos.templates.create({
      name: 'T',
      type: 'image_slots',
      baseImagePath: 'templates/template_x/template.png',
      widthPx: 1200,
      heightPx: 1800,
      formatLabel: null,
      isArchived: 0
    });
    const event = repos.events.create({ ...desktopEvent(), templateId: template.id });
    d = { event: event.id, template: template.id };
    let eventId: string;
    ({ ctx: web, api, eventId } = await webHarness());
    w = { event: eventId };
  });

  afterEach(() => {
    web.db.close();
    sqlite.close();
    rmSync(dir, { recursive: true, force: true });
    vi.useRealTimers();
  });

  /** Starts a session on both sides and saves `photos` photos; returns both ids. */
  async function startBoth(photos: number) {
    const ds = data<SessionStartResult>(await desktop('sessions:start', d.event));
    const ws = unwrap(await api.sessions.start(w.event));
    for (let i = 0; i < photos; i += 1) {
      await desktop('sessions:savePhoto', ds.session.id, i, fakeJpeg(i), 640, 480);
      unwrap(await api.sessions.savePhoto(ws.session.id, i, fakeJpeg(i), 640, 480));
    }
    const dIds = { [d.event]: 'E', [d.template]: 'T', [ds.session.id]: 'S' };
    const wIds = { [w.event]: 'E', 'tpl-1': 'T', [ws.session.id]: 'S' };
    return { ds, ws, dIds, wIds };
  }

  it('start: same session record (field order included), poses and errors', async () => {
    const { ds, ws, dIds, wIds } = await startBoth(0);
    sameRecord(ds, ws, dIds, wIds);
    const bare = repos.events.create({ ...desktopEvent(), templateId: null });
    const wBare = unwrap(await api.events.create({ ...SESSION_EVENT, templateId: null })).id;
    expect(view(await api.sessions.start(wBare))).toEqual(view(await desktop('sessions:start', bare.id)));
    for (const arg of ['', 42, 'no-such-event']) {
      expect(view(await api.sessions.start(arg as string))).toEqual(view(await desktop('sessions:start', arg)));
    }
  });

  it('savePhoto: same photo row and path, same retake upsert, same index errors', async () => {
    const { ds, ws, dIds, wIds } = await startBoth(1);
    const dPhoto = data<SessionPhotoRecord>(await desktop('sessions:savePhoto', ds.session.id, 0, fakeJpeg(9), null, '1'));
    const wPhoto = unwrap(await api.sessions.savePhoto(ws.session.id, 0, fakeJpeg(9), null, '1' as never));
    sameRecord(dPhoto, wPhoto, dIds, wIds);
    expect(repos.sessionPhotos.list({ where: 'session_id = ?', params: [ds.session.id] })).toHaveLength(1);
    expect(await web.db.countFromIndex('sessionPhotos', 'sessionId', ws.session.id)).toBe(1);
    for (const index of [-1, 3, 1.5, '0']) {
      const expected = view(await desktop('sessions:savePhoto', ds.session.id, index, fakeJpeg(), 1, 1));
      expect(view(await api.sessions.savePhoto(ws.session.id, index as number, fakeJpeg(), 1, 1))).toEqual(expected);
    }
    for (const id of ['', 'nope']) {
      const expected = view(await desktop('sessions:savePhoto', id, 0, fakeJpeg(), 1, 1));
      expect(view(await api.sessions.savePhoto(id, 0, fakeJpeg(), 1, 1))).toEqual(expected);
    }
  });

  it('complete and saveComposition: same rule, same session and output rows', async () => {
    const { ds, ws, dIds, wIds } = await startBoth(2);
    expect(view(await api.sessions.complete(ws.session.id))).toEqual(view(await desktop('sessions:complete', ds.session.id)));
    await desktop('sessions:savePhoto', ds.session.id, 2, fakeJpeg(2), 1, 1);
    unwrap(await api.sessions.savePhoto(ws.session.id, 2, fakeJpeg(2), 1, 1));
    sameRecord(await desktop('sessions:complete', ds.session.id), await api.sessions.complete(ws.session.id), dIds, wIds);

    const args = [...composition(1), '1200', 1800, 'weird'];
    const dSaved = await desktop('sessions:saveComposition', ds.session.id, ...args);
    const wSaved = await api.sessions.saveComposition(ws.session.id, ...(args as [ArrayBuffer, ArrayBuffer, ArrayBuffer, number, number, string]));
    sameRecord(dSaved, wSaved, dIds, wIds);
    const dRows = repos.sessionOutputs.list({ where: 'session_id = ?', params: [ds.session.id] });
    const wRows = await web.db.getAllFromIndex('sessionOutputs', 'sessionId', ws.session.id);
    const byPath = <T extends { filePath: string }>(rows: T[]) => [...rows].sort((a, b) => a.filePath.localeCompare(b.filePath));
    sameRecord(byPath(dRows), byPath(wRows), dIds, wIds);
    expect(view(await api.sessions.saveComposition('', ...composition(1), 1, 1, 'strip'))).toEqual(
      view(await desktop('sessions:saveComposition', '', ...composition(1), 1, 1, 'strip'))
    );
  });

  it('listForEvent order, thumbnail data URL, final bytes and their errors match', async () => {
    const make = async () => {
      const both = await startBoth(3);
      await desktop('sessions:saveComposition', both.ds.session.id, ...composition(1), 1200, 1800, 'strip');
      unwrap(await api.sessions.saveComposition(both.ws.session.id, ...composition(1), 1200, 1800, 'strip'));
      vi.setSystemTime(new Date(Date.now() + 60_000));
      return both;
    };
    const first = await make();
    const second = await make();
    const pending = await startBoth(1);

    const dList = data<SessionRecord[]>(await desktop('sessions:listForEvent', d.event)).map((s) => s.id);
    const wList = unwrap(await api.sessions.listForEvent(w.event)).map((s) => s.id);
    expect(dList).toEqual([second.ds.session.id, first.ds.session.id]);
    expect(wList).toEqual([second.ws.session.id, first.ws.session.id]);

    expect(await api.sessions.getThumbnail(first.ws.session.id)).toEqual(
      await desktop('sessions:getThumbnail', first.ds.session.id)
    );
    const dFinal = data<string>(await desktop('sessions:getFinal', first.ds.session.id));
    const wFinal = unwrap(await api.sessions.getFinal(first.ws.session.id));
    const webBytes = Buffer.from(await (resolveObjectURL(wFinal) as Blob).arrayBuffer());
    expect(`data:image/png;base64,${webBytes.toString('base64')}`).toBe(dFinal);
    for (const channel of ['getThumbnail', 'getFinal'] as const) {
      expect(view(await api.sessions[channel](pending.ws.session.id))).toEqual(
        view(await desktop(`sessions:${channel}`, pending.ds.session.id))
      );
    }
  });

  it('discard removes the session and its originals on both sides (the web also drops outputs)', async () => {
    const { ds, ws } = await startBoth(3);
    expect(await api.sessions.discard(ws.session.id)).toEqual(await desktop('sessions:discard', ds.session.id));
    expect(repos.sessions.getById(ds.session.id)).toBeNull();
    expect(await web.db.get('sessions', ws.session.id)).toBeUndefined();
    expect(await api.sessions.discard('gone')).toEqual(await desktop('sessions:discard', 'gone'));
    expect(view(await api.sessions.discard(''))).toEqual(view(await desktop('sessions:discard', '')));
  });

  it('history: archive record, argument errors and the export zip (session.json byte for byte)', async () => {
    const { ds, ws, dIds, wIds } = await startBoth(3);
    await desktop('sessions:saveComposition', ds.session.id, ...composition(1), 1200, 1800, 'strip');
    unwrap(await api.sessions.saveComposition(ws.session.id, ...composition(1), 1200, 1800, 'strip'));

    savePath.value = join(dir, 'export.zip');
    expect(data<string>(await desktop('history:exportSession', ds.session.id))).toBe(savePath.value);
    const written: Blob[] = [];
    vi.stubGlobal('window', {
      showSaveFilePicker: async (o: { suggestedName: string }) => ({
        name: o.suggestedName,
        createWritable: async () => ({ write: async (b: Blob) => void written.push(b), close: async () => undefined })
      })
    });
    expect(unwrap(await api.history.exportSession(ws.session.id))).toBe(`session_export_${ws.session.id.slice(0, 8)}.zip`);
    vi.unstubAllGlobals();

    const dZip = new AdmZip(readFileSync(savePath.value));
    const dNames = dZip.getEntries().filter((e) => !e.isDirectory).map((e) => e.entryName).sort();
    const wEntries = unzipSync(new Uint8Array(await (written[0] as Blob).arrayBuffer()));
    expect(Object.keys(wEntries).sort()).toEqual(dNames);
    const dJson = dZip.readAsText('session.json');
    expect(scrub(strFromU8(wEntries['session.json'] as Uint8Array), wIds)).toBe(scrub(dJson, dIds));

    vi.setSystemTime(new Date(Date.now() + 1000));
    sameRecord(await desktop('history:archive', ds.session.id), await api.history.archive(ws.session.id), dIds, wIds);
    for (const channel of ['archive', 'openFinal', 'openOriginals', 'exportSession'] as const) {
      for (const arg of ['', 7]) {
        expect(view(await api.history[channel](arg as string))).toEqual(view(await desktop(`history:${channel}`, arg)));
      }
    }
  });
});
