import { strFromU8, unzipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PhotoBoothApi } from '@shared/types/api';
import { createWebApi } from '../api/createWebApi';
import { createWebContext, type WebContext } from '../context';
import { openWebDb } from '../db/schema';
import { getBlob } from '../files/fileStore';
import {
  captureAll,
  composition,
  fakeJpeg,
  pathsUnder,
  SESSION_EVENT,
  unwrap,
  webHarness
} from './sessionHelpers';

const errorOf = (result: { ok: boolean; error?: { code: string; userMessage: string } }) =>
  result.ok ? null : { code: result.error?.code, userMessage: result.error?.userMessage };

describe('web sessions: capture → compose → history', () => {
  let ctx: WebContext;
  let api: PhotoBoothApi;
  let eventId: string;

  beforeEach(async () => {
    ({ ctx, api, eventId } = await webHarness());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    ctx.db.close();
  });

  const originals = (sessionId: string) => `events/event_${eventId}/originals/session_${sessionId}`;
  const outputs = (sessionId: string) => `events/event_${eventId}/outputs/session_${sessionId}`;

  it('start uses the pose pack of the event type, stores origin web and hides it from the renderer', async () => {
    const started = unwrap(await api.sessions.start(eventId));
    expect(started.photoCount).toBe(3);
    expect(started.poses[0]).toBe('La festejada al centro');
    expect(started.session).toMatchObject({ status: 'in_progress', templateId: 'tpl-1', photoCount: 3 });
    expect(started.session).not.toHaveProperty('origin');
    expect((await ctx.db.get('sessions', started.session.id))?.origin).toBe('web');
  });

  it('start falls back to the default pack and refuses an event without template', async () => {
    const otro = unwrap(await api.events.create({ ...SESSION_EVENT, eventType: 'otro' })).id;
    expect(unwrap(await api.sessions.start(otro)).poses[0]).toBe('Prepárense');
    const bare = unwrap(await api.events.create({ ...SESSION_EVENT, templateId: null })).id;
    expect(errorOf(await api.sessions.start(bare))).toEqual({
      code: 'SESSION_NO_TEMPLATE',
      userMessage: 'El evento no tiene una plantilla asignada.'
    });
    expect(errorOf(await api.sessions.start('no-such-event'))?.code).toBe('EVENT_NOT_FOUND');
  });

  it('a retake keeps one row per index and the newest photo', async () => {
    const { session } = unwrap(await api.sessions.start(eventId));
    unwrap(await api.sessions.savePhoto(session.id, 0, fakeJpeg(1), 640, 480));
    const retake = unwrap(await api.sessions.savePhoto(session.id, 0, fakeJpeg(7), 800, 600));
    unwrap(await api.sessions.savePhoto(session.id, 1, fakeJpeg(2), null, null));

    const rows = await ctx.db.getAllFromIndex('sessionPhotos', 'sessionId', session.id);
    expect(rows.map((r) => r.photoIndex).sort()).toEqual([0, 1]);
    expect(rows.find((r) => r.photoIndex === 0)).toEqual(retake);
    expect(retake).toMatchObject({ originalPath: `${originals(session.id)}/photo_01.jpg`, widthPx: 800, heightPx: 600 });
    const stored = await getBlob(ctx.db, retake.originalPath);
    expect(new Uint8Array(await (stored as Blob).arrayBuffer())).toEqual(new Uint8Array(fakeJpeg(7)));
    expect(stored?.type).toBe('image/jpeg');
  });

  it('savePhoto rejects an index outside the session like the desktop', async () => {
    const { session } = unwrap(await api.sessions.start(eventId));
    for (const index of [-1, 3, 1.5, Number.NaN]) {
      expect(errorOf(await api.sessions.savePhoto(session.id, index, fakeJpeg(), 1, 1))).toEqual({
        code: 'CAPTURE_FAILED',
        userMessage: 'Índice de foto inválido.'
      });
    }
    expect(await pathsUnder(ctx, originals(session.id))).toEqual([]);
    expect(errorOf(await api.sessions.savePhoto('nope', 0, fakeJpeg(), 1, 1))?.code).toBe('SESSION_NOT_FOUND');
  });

  it('complete before all photos are taken returns SESSION_INCOMPLETE', async () => {
    const { session } = unwrap(await api.sessions.start(eventId));
    unwrap(await api.sessions.savePhoto(session.id, 0, fakeJpeg(), 1, 1));
    expect(errorOf(await api.sessions.complete(session.id))).toEqual({
      code: 'SESSION_INCOMPLETE',
      userMessage: 'Faltan fotos por capturar.'
    });
    unwrap(await api.sessions.savePhoto(session.id, 1, fakeJpeg(), 1, 1));
    unwrap(await api.sessions.savePhoto(session.id, 2, fakeJpeg(), 1, 1));
    expect(unwrap(await api.sessions.complete(session.id)).status).toBe('completed');
  });

  it('calling saveComposition twice leaves one set of outputs', async () => {
    const sessionId = await captureAll(api, eventId);
    unwrap(await api.sessions.saveComposition(sessionId, ...composition(1), 1200, 1800, 'strip'));
    const saved = unwrap(await api.sessions.saveComposition(sessionId, ...composition(2), 1201, 1800, 'postcard'));

    expect(saved).toMatchObject({
      status: 'completed',
      finalOutputPath: `${outputs(sessionId)}/final.png`,
      thumbnailPath: `${outputs(sessionId)}/thumbnail.jpg`
    });
    const rows = await ctx.db.getAllFromIndex('sessionOutputs', 'sessionId', sessionId);
    expect(rows.map((r) => [r.outputType, r.format, r.widthPx]).sort()).toEqual([
      ['postcard', 'jpg', 1201],
      ['postcard', 'png', 1201],
      ['thumbnail', 'jpg', null]
    ]);
    expect(await pathsUnder(ctx, outputs(sessionId))).toEqual(
      ['final.jpg', 'final.png', 'thumbnail.jpg'].map((f) => `${outputs(sessionId)}/${f}`)
    );
    const thumb = await getBlob(ctx.db, `${outputs(sessionId)}/thumbnail.jpg`);
    expect(new Uint8Array(await (thumb as Blob).arrayBuffer())).toEqual(new Uint8Array(composition(2)[2]));
  });

  it('lists completed sessions newest first; thumbnail is a data URL and the final an object URL', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-05T20:00:00.000Z'));
    const first = await captureAll(api, eventId);
    unwrap(await api.sessions.saveComposition(first, ...composition(1), 1200, 1800, 'strip'));
    vi.setSystemTime(new Date('2026-12-05T20:05:00.000Z'));
    const second = await captureAll(api, eventId);
    unwrap(await api.sessions.saveComposition(second, ...composition(2), 1200, 1800, 'strip'));
    unwrap(await api.sessions.start(eventId)); // in progress: never listed
    vi.useRealTimers();

    expect(unwrap(await api.sessions.listForEvent(eventId)).map((s) => s.id)).toEqual([second, first]);
    const thumb = unwrap(await api.sessions.getThumbnail(first));
    expect(thumb).toBe(`data:image/jpeg;base64,${Buffer.from(composition(1)[2]).toString('base64')}`);
    expect(unwrap(await api.sessions.getFinal(first))).toMatch(/^blob:/);

    const pending = unwrap(await api.sessions.start(eventId)).session.id;
    expect(errorOf(await api.sessions.getFinal(pending))?.userMessage).toBe('Esta sesión no tiene imagen final.');
  });

  it('discard removes every blob under both session prefixes and every row', async () => {
    const sessionId = await captureAll(api, eventId);
    unwrap(await api.sessions.saveComposition(sessionId, ...composition(1), 1200, 1800, 'strip'));
    const other = await captureAll(api, eventId);

    expect(unwrap(await api.sessions.discard(sessionId))).toBeUndefined();
    expect(await pathsUnder(ctx, originals(sessionId))).toEqual([]);
    expect(await pathsUnder(ctx, outputs(sessionId))).toEqual([]);
    expect(await ctx.db.get('sessions', sessionId)).toBeUndefined();
    expect(await ctx.db.getAllFromIndex('sessionPhotos', 'sessionId', sessionId)).toEqual([]);
    expect(await ctx.db.getAllFromIndex('sessionOutputs', 'sessionId', sessionId)).toEqual([]);
    expect(await pathsUnder(ctx, originals(other))).toHaveLength(3);
    expect((await api.sessions.discard(sessionId)).ok).toBe(true);
  });

  it('history.archive hides the session from the list', async () => {
    const sessionId = await captureAll(api, eventId);
    unwrap(await api.sessions.saveComposition(sessionId, ...composition(1), 1200, 1800, 'strip'));
    expect(unwrap(await api.history.archive(sessionId)).status).toBe('archived');
    expect(unwrap(await api.sessions.listForEvent(eventId))).toEqual([]);
    expect(errorOf(await api.history.archive(''))).toEqual({
      code: 'INVALID_ARGUMENT',
      userMessage: 'Falta un dato requerido.'
    });
  });

  it('history.exportSession saves {originals/, outputs/, session.json} and returns the file name', async () => {
    const sessionId = await captureAll(api, eventId);
    unwrap(await api.sessions.saveComposition(sessionId, ...composition(1), 1200, 1800, 'strip'));
    const written: Blob[] = [];
    const showSaveFilePicker = vi.fn(async (options?: { suggestedName?: string }) => ({
      name: options?.suggestedName ?? '',
      createWritable: async () => ({ write: async (blob: Blob) => void written.push(blob), close: async () => undefined })
    }));
    vi.stubGlobal('window', { showSaveFilePicker });

    const name = unwrap(await api.history.exportSession(sessionId));
    expect(name).toBe(`session_export_${sessionId.slice(0, 8)}.zip`);
    const entries = unzipSync(new Uint8Array(await (written[0] as Blob).arrayBuffer()));
    expect(Object.keys(entries).sort()).toEqual([
      'originals/photo_01.jpg',
      'originals/photo_02.jpg',
      'originals/photo_03.jpg',
      'outputs/final.jpg',
      'outputs/final.png',
      'outputs/thumbnail.jpg',
      'session.json'
    ]);
    const meta = JSON.parse(strFromU8(entries['session.json'] as Uint8Array));
    expect(meta.session.id).toBe(sessionId);
    expect(meta.session).not.toHaveProperty('origin');
    expect(meta.photos.map((p: { photoIndex: number }) => p.photoIndex)).toEqual([0, 1, 2]);

    unwrap(await api.history.openOriginals(sessionId));
    const originalsZip = unzipSync(new Uint8Array(await (written[1] as Blob).arrayBuffer()));
    expect(Object.keys(originalsZip).sort()).toEqual(['photo_01.jpg', 'photo_02.jpg', 'photo_03.jpg']);
  });

  it('a cancelled export resolves null and openFinal opens the object URL in a new tab', async () => {
    const sessionId = await captureAll(api, eventId);
    unwrap(await api.sessions.saveComposition(sessionId, ...composition(1), 1200, 1800, 'strip'));
    const open = vi.fn(() => null);
    vi.stubGlobal('window', {
      open,
      showSaveFilePicker: () => Promise.reject(new DOMException('cancel', 'AbortError'))
    });
    expect(await api.history.exportSession(sessionId)).toEqual({ ok: true, data: null });
    // A cancel is not a failure: false would make Historial warn "No se pudo abrir la carpeta".
    expect(await api.history.openOriginals(sessionId)).toEqual({ ok: true, data: true });
    expect(await api.history.openFinal(sessionId)).toEqual({ ok: true, data: true });
    expect(open).toHaveBeenCalledWith(expect.stringMatching(/^blob:/), '_blank', 'noopener');
    const pending = unwrap(await api.sessions.start(eventId)).session.id;
    expect(await api.history.openFinal(pending)).toEqual({ ok: true, data: false });
  });

  it('everything survives a reload (new context, same database)', async () => {
    const sessionId = await captureAll(api, eventId);
    unwrap(await api.sessions.saveComposition(sessionId, ...composition(1), 1200, 1800, 'strip'));
    const name = ctx.db.name;
    ctx.db.close();
    ctx = await createWebContext(await openWebDb(name));
    api = createWebApi(() => Promise.resolve(ctx));
    expect(unwrap(await api.sessions.listForEvent(eventId)).map((s) => s.id)).toEqual([sessionId]);
    expect(unwrap(await api.sessions.getThumbnail(sessionId))).toMatch(/^data:image\/jpeg;base64,/);
  });
});
