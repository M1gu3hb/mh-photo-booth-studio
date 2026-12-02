import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VideoRecord, VideoTemplateRecord } from '@shared/types/entities';
import type { Result } from '@shared/types/result';
import { openNodeSqlite } from '../../../test/helpers/nodeSqlite';
import { setContext, type AppContext } from '../../main/context';
import { registerWebHandlers } from '../../main/ipc/web.handlers';
import { runMigrations } from '../../main/services/database/migrate';
import { createRepositories, type Repositories } from '../../main/services/database/repositories';
import type { Db } from '../../main/services/database/types';
import { EventService } from '../../main/services/events/EventService';
import { StorageService } from '../../main/services/storage/StorageService';
import { VideoService } from '../../main/services/videos/VideoService';
import { VideoTemplateService } from '../../main/services/videos/VideoTemplateService';
import { videosApi, videoTemplatesApi } from '../api/media';
import { createWebContext, type WebContext } from '../context';
import { openWebDb } from '../db/schema';
import { getBlob } from '../files/fileStore';
import { SESSION_EVENT } from './sessionHelpers';

/**
 * Parity of videos.* and videoTemplates.* (final spec §5, stage 6): the web port must
 * answer like src/main/ipc/web.handlers.ts + VideoService / VideoTemplateService for
 * the same raw arguments — coercion, Spanish errors, stored layout and list order.
 * The one planned difference is getDataUrl: an object URL instead of a base64 data URL.
 */

type Handler = (event: unknown, ...args: unknown[]) => Promise<Result<unknown>>;

const { handlers, dialogPick } = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  dialogPick: { paths: [] as string[] }
}));
vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, fn: Handler) => handlers.set(channel, fn) },
  shell: { openExternal: async () => undefined },
  dialog: {
    showOpenDialog: async () => ({ canceled: dialogPick.paths.length === 0, filePaths: dialogPick.paths })
  }
}));

const view = (result: Result<unknown>) =>
  result.ok
    ? { ok: true }
    : { ok: false, code: result.error.code, userMessage: result.error.userMessage, action: result.error.action };

/** A record without the fields that differ between the two stores (ids, paths, timestamps). */
function videoFields(record: VideoRecord) {
  const { id: _id, eventId: _e, filePath: _f, createdAt: _c, updatedAt: _u, ...rest } = record;
  return rest;
}

function templateFields(record: VideoTemplateRecord) {
  const { id: _id, createdAt: _c, updatedAt: _u, ...rest } = record;
  return rest;
}

const CLIP = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4, 5]);
const clip = (): ArrayBuffer => CLIP.slice().buffer;

const OVERLAY = {
  items: [{ kind: 'text', id: 't1', text: 'XV Ana', x: 0.1, y: 0.8, size: 0.08, font: 'script', color: '#fff', opacity: 1 }]
};

describe('parity: videos + videoTemplates (desktop web.handlers + services vs web)', () => {
  let dir: string;
  let sqlite: Db;
  let repos: Repositories;
  let web: WebContext;
  let picked: File[] | null;
  let videos: ReturnType<typeof videosApi>;
  let templates: ReturnType<typeof videoTemplatesApi>;
  let desktopEvent: string;
  let webEvent: string;
  const desktop = (channel: string, ...args: unknown[]) => (handlers.get(channel) as Handler)({}, ...args);

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'pbs-parity-videos-'));
    sqlite = openNodeSqlite();
    runMigrations(sqlite);
    repos = createRepositories(sqlite);
    const storage = new StorageService(dir);
    storage.ensureStructure();
    const events = new EventService(repos, storage);
    desktopEvent = (await events.create(SESSION_EVENT)).id;
    setContext({
      db: sqlite,
      repos,
      storage,
      events,
      videos: new VideoService(repos, storage),
      videoTemplates: new VideoTemplateService(repos)
    } as unknown as AppContext);
    if (handlers.size === 0) registerWebHandlers();
    web = await createWebContext(await openWebDb(`parity-videos-${randomUUID()}`));
    webEvent = (await web.events.create(SESSION_EVENT)).id;
    picked = null;
    dialogPick.paths = [];
    const provide = () => Promise.resolve(web);
    videos = videosApi(provide, async () => picked);
    templates = videoTemplatesApi(provide);
  });

  afterEach(() => {
    vi.useRealTimers();
    web.db.close();
    sqlite.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    ['a webm clip', 'webm', 10_000],
    ['an extension with its dot', '.mp4', 4_321],
    ['a non-string extension (falls back to webm)', 42, 1_000],
    ['a non-number duration (null)', 'webm', 'diez']
  ])('saveRecorded stores %s exactly like the desktop', async (_label, ext, duration) => {
    const d = (await desktop('videos:saveRecorded', desktopEvent, clip(), ext, duration)) as Result<VideoRecord>;
    const w = await videos.saveRecorded(webEvent, clip(), ext as string, duration as number);
    if (!d.ok || !w.ok) throw new Error('saveRecorded failed');
    expect(videoFields(w.data)).toEqual(videoFields(d.data));
    const suffix = d.data.filePath.slice(d.data.filePath.lastIndexOf('.'));
    expect(d.data.filePath).toBe(`events/event_${desktopEvent}/videos/video_${d.data.id}${suffix}`);
    expect(w.data.filePath).toBe(`events/event_${webEvent}/videos/video_${w.data.id}${suffix}`);
    expect(w.data.eventId).toBe(webEvent);
    expect(new Uint8Array(readFileSync(join(dir, d.data.filePath)))).toEqual(CLIP);
    const blob = await getBlob(web.db, w.data.filePath);
    expect(new Uint8Array(await (blob as Blob).arrayBuffer())).toEqual(CLIP);
  });

  it.each([
    ['saveRecorded', ['', clip(), 'webm', 1]],
    ['saveRecorded', [42, clip(), 'webm', 1]],
    ['saveRecorded', ['no-such-event', clip(), 'webm', 1]],
    ['list', ['']],
    ['list', [null]],
    ['delete', ['']],
    ['delete', ['no-such-video']],
    ['getDataUrl', ['']],
    ['getDataUrl', ['no-such-video']],
    ['importVideo', ['']]
  ])('videos.%s(%j) gives the same Result', async (method, args) => {
    const expected = view(await desktop(`videos:${method}`, ...args));
    const call = videos[method as keyof typeof videos] as (...a: unknown[]) => Promise<Result<unknown>>;
    expect(view(await call(...args))).toEqual(expected);
  });

  it('an empty recording is refused with the desktop message', async () => {
    const d = await desktop('videos:saveRecorded', desktopEvent, new ArrayBuffer(0), 'webm', 1);
    const w = await videos.saveRecorded(webEvent, new ArrayBuffer(0), 'webm', 1);
    expect(view(w)).toEqual(view(d));
    expect(view(w)).toMatchObject({ code: 'VIDEO_ERROR', userMessage: 'La grabación quedó vacía.' });
  });

  it('lists the event clips newest first and delete removes the row and its file', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const dIds: string[] = [];
    const wIds: string[] = [];
    for (const [i, ms] of [1_000, 2_000, 3_000].entries()) {
      vi.setSystemTime(new Date(Date.UTC(2026, 11, 5, 18, i)));
      dIds.push(((await desktop('videos:saveRecorded', desktopEvent, clip(), 'webm', ms)) as { data: VideoRecord }).data.id);
      const saved = await videos.saveRecorded(webEvent, clip(), 'webm', ms);
      if (saved.ok) wIds.push(saved.data.id);
    }
    const d = (await desktop('videos:list', desktopEvent)) as Result<VideoRecord[]>;
    const w = await videos.list(webEvent);
    if (!d.ok || !w.ok) throw new Error('list failed');
    expect(w.data.map((v) => v.durationMs)).toEqual(d.data.map((v) => v.durationMs));
    expect(w.data.map((v) => v.durationMs)).toEqual([3_000, 2_000, 1_000]);

    const dPath = join(dir, d.data[0].filePath);
    expect(view(await desktop('videos:delete', dIds[2]))).toEqual({ ok: true });
    expect(view(await videos.delete(wIds[2]))).toEqual({ ok: true });
    expect(existsSync(dPath)).toBe(false);
    expect(await getBlob(web.db, w.data[0].filePath)).toBeNull();
    const after = await videos.list(webEvent);
    expect(after.ok && after.data.map((v) => v.durationMs)).toEqual([2_000, 1_000]);
    const other = await videos.list('another-event');
    expect(other.ok && other.data).toEqual([]);
  });

  it.each([
    ['a .MOV file', 'Fiesta.MOV', true],
    ['an .mp4 file', 'clip.mp4', true],
    ['an unsupported .avi file', 'clip.avi', false]
  ])('importVideo of %s matches the desktop', async (_label, name, ok) => {
    const source = join(dir, name);
    writeFileSync(source, CLIP);
    dialogPick.paths = [source];
    picked = [new File([CLIP], name, { type: '' })];
    const d = (await desktop('videos:importVideo', desktopEvent)) as Result<VideoRecord | null>;
    const w = await videos.importVideo(webEvent);
    expect(view(w)).toEqual(view(d));
    expect(d.ok).toBe(ok);
    if (!d.ok || !w.ok || !d.data || !w.data) return;
    expect(videoFields(w.data)).toEqual(videoFields(d.data));
    expect(w.data.filePath).toBe(`events/event_${webEvent}/videos/video_${w.data.id}${name.slice(name.lastIndexOf('.')).toLowerCase()}`);
    expect(d.data.filePath.endsWith(name.slice(name.lastIndexOf('.')).toLowerCase())).toBe(true);
  });

  it('importVideo for an event that no longer exists, and a cancelled dialog, match the desktop', async () => {
    const source = join(dir, 'clip.webm');
    writeFileSync(source, CLIP);
    dialogPick.paths = [source];
    picked = [new File([CLIP], 'clip.webm')];
    expect(view(await videos.importVideo('gone'))).toEqual(view(await desktop('videos:importVideo', 'gone')));
    dialogPick.paths = [];
    picked = null;
    const d = (await desktop('videos:importVideo', desktopEvent)) as Result<null>;
    const w = await videos.importVideo(webEvent);
    expect(w).toEqual(d);
    expect(w).toEqual({ ok: true, data: null });
  });

  it.each([
    ['a named overlay', { name: '  Overlay boda  ', config: OVERLAY }],
    ['no input', null],
    ['a blank name', { name: '   ', config: { items: [] } }],
    ['a long name and no config', { name: 'x'.repeat(200) }],
    ['an object without a name', {}]
  ])('videoTemplates.create with %s matches the desktop', async (_label, input) => {
    const d = (await desktop('videoTemplates:create', input)) as Result<VideoTemplateRecord>;
    const w = await templates.create(input as never);
    expect(view(w)).toEqual(view(d));
    if (d.ok && w.ok) expect(templateFields(w.data)).toEqual(templateFields(d.data));
  });

  it.each([
    ['get', ['']],
    ['get', ['no-such-template']],
    ['save', ['', { name: 'x', config: { items: [] } }]],
    ['save', ['no-such-template', { name: 'x', config: { items: [] } }]],
    ['delete', ['']],
    ['delete', ['no-such-template']]
  ])('videoTemplates.%s(%j) gives the same Result', async (method, args) => {
    const expected = view(await desktop(`videoTemplates:${method}`, ...args));
    const call = templates[method as keyof typeof templates] as (...a: unknown[]) => Promise<Result<unknown>>;
    expect(view(await call(...args))).toEqual(expected);
  });

  it('saves, lists most recently updated first and delete clears the events that used the template', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const dIds: Record<string, string> = {};
    const wIds: Record<string, string> = {};
    for (const [i, name] of ['A', 'B', 'C'].entries()) {
      vi.setSystemTime(new Date(Date.UTC(2026, 11, 5, 18, i)));
      dIds[name] = ((await desktop('videoTemplates:create', { name, config: OVERLAY })) as { data: VideoTemplateRecord }).data.id;
      const created = await templates.create({ name, config: OVERLAY } as never);
      if (created.ok) wIds[name] = created.data.id;
    }
    vi.setSystemTime(new Date(Date.UTC(2026, 11, 5, 19)));
    const input = { name: ' A2 ', config: { items: [] } };
    const ds = (await desktop('videoTemplates:save', dIds.A, input)) as Result<VideoTemplateRecord>;
    const ws = await templates.save(wIds.A, input as never);
    if (!ds.ok || !ws.ok) throw new Error('save failed');
    expect(templateFields(ws.data)).toEqual(templateFields(ds.data));
    expect(ws.data.createdAt < ws.data.updatedAt).toBe(true);

    const d = (await desktop('videoTemplates:list')) as Result<VideoTemplateRecord[]>;
    const w = await templates.list();
    if (!d.ok || !w.ok) throw new Error('list failed');
    expect(w.data.map((t) => t.name)).toEqual(d.data.map((t) => t.name));
    expect(w.data.map((t) => t.name)).toEqual(['A2', 'C', 'B']);

    sqlite.prepare('UPDATE events SET video_template_id = ? WHERE id = ?').run(dIds.B, desktopEvent);
    const event = await web.events.repo.require(webEvent);
    await web.db.put('events', { ...event, videoTemplateId: wIds.B });
    expect(await desktop('videoTemplates:delete', dIds.B)).toEqual({ ok: true, data: { ok: true } });
    expect(await templates.delete(wIds.B)).toEqual({ ok: true, data: { ok: true } });
    expect(repos.events.getById(desktopEvent)?.videoTemplateId).toBeNull();
    const after = await web.events.repo.require(webEvent);
    expect(after.videoTemplateId).toBeNull();
    // Like the desktop UPDATE, clearing the reference does not touch updatedAt.
    expect(after.updatedAt).toBe(event.updatedAt);
    const list = await templates.list();
    expect(list.ok && list.data.map((t) => t.name)).toEqual(['A2', 'C']);
  });
});
