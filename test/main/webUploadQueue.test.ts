import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { openNodeSqlite } from '../helpers/nodeSqlite';
import { runMigrations } from '../../src/main/services/database/migrate';
import { createRepositories, type Repositories } from '../../src/main/services/database/repositories';
import { StorageService } from '../../src/main/services/storage/StorageService';
import { SessionService } from '../../src/main/services/sessions/SessionService';
import { WebService } from '../../src/main/services/web/WebService';
import {
  STALE_PENDING_MS,
  mediaKey,
  pickPublishFile,
  selectRetryCandidates
} from '../../src/main/services/web/uploadQueue';
import { SETTING_KEYS } from '../../src/shared/constants/settings';
import type { Db } from '../../src/main/services/database/types';
import type { SessionOutputRecord, WebUploadStatus } from '../../src/shared/types/entities';

const NOW = Date.parse('2026-12-05T20:00:00.000Z');
const minutesAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();
const EVENT_FOLIO = 'MH-TEST';

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
}
function deferred(): Deferred {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'pbs-webq-'));
  const db = openNodeSqlite();
  runMigrations(db);
  const repos = createRepositories(db);
  const storage = new StorageService(dir);
  storage.ensureStructure();
  const template = repos.templates.create({
    name: 'T',
    type: 'image_slots',
    baseImagePath: 'templates/template_x/template.png',
    widthPx: 1200,
    heightPx: 1800,
    formatLabel: null,
    isArchived: 0
  });
  const event = repos.events.create({
    name: 'Evento prueba',
    eventType: 'otro',
    eventDate: '2026-12-05',
    clientReference: null,
    templateId: template.id,
    defaultPhotoCount: 1,
    defaultCopies: 1,
    qrEnabled: 0,
    qrLink: null,
    status: 'active',
    enablePhotos: 1,
    enableVideos: 0,
    webUploadEnabled: 1,
    webEventFolio: EVENT_FOLIO,
    videoTemplateId: null
  });
  return { dir, db, repos, storage, eventId: event.id };
}

function addRow(
  db: Db,
  repos: Repositories,
  eventId: string,
  sessionId: string,
  status: WebUploadStatus,
  at: string
): string {
  const row = repos.webUploads.create({
    eventId,
    sessionId,
    videoId: null,
    mediaType: 'photo',
    folio: status === 'done' ? `${EVENT_FOLIO}-X` : null,
    pageUrl: status === 'done' ? 'https://example.test/f/x' : null,
    mediaUrl: status === 'done' ? 'https://example.test/m/x.jpg' : null,
    status,
    errorMessage: status === 'failed' ? 'sin internet' : null
  });
  db.prepare('UPDATE web_uploads SET created_at = ?, updated_at = ? WHERE id = ?').run(at, at, row.id);
  return row.id;
}

describe('selectRetryCandidates (MAIN-04 / GAP4-07)', () => {
  let ctx: ReturnType<typeof setup>;
  beforeEach(() => {
    ctx = setup();
  });
  afterEach(() => {
    ctx.db.close();
    rmSync(ctx.dir, { recursive: true, force: true });
  });

  const select = (inFlight: string[] = []) =>
    selectRetryCandidates(ctx.repos.webUploads.list({ where: 'event_id = ?', params: [ctx.eventId] }), {
      nowMs: NOW,
      staleMs: STALE_PENDING_MS,
      inFlight: new Set(inFlight)
    });

  it('retries failed rows and stale pending rows, oldest first', () => {
    const { db, repos, eventId } = ctx;
    const failed = addRow(db, repos, eventId, 's-failed', 'failed', minutesAgo(5));
    const stale = addRow(db, repos, eventId, 's-stale', 'pending', minutesAgo(30));
    const picked = select();
    expect(picked.map((c) => c.reuseRowId)).toEqual([stale, failed]);
    expect(picked.every((c) => !c.force && !c.alreadyPublished)).toBe(true);
  });

  it('never picks a recent pending row (it may still be uploading)', () => {
    const { db, repos, eventId } = ctx;
    addRow(db, repos, eventId, 's-fresh', 'pending', minutesAgo(1));
    // An older failure of the same media waits too: the fresh attempt may still win.
    addRow(db, repos, eventId, 's-fresh', 'failed', minutesAgo(10));
    expect(select()).toEqual([]);
  });

  it('never picks media that is uploading right now, however old its row', () => {
    const { db, repos, eventId } = ctx;
    addRow(db, repos, eventId, 's-busy', 'pending', minutesAgo(60));
    addRow(db, repos, eventId, 's-busy2', 'failed', minutesAgo(60));
    const picked = select([mediaKey('photo', 's-busy'), mediaKey('photo', 's-busy2')]);
    expect(picked).toEqual([]);
  });

  it('groups duplicate rows of one media: reuses the newest, drops the rest', () => {
    const { db, repos, eventId } = ctx;
    const older = addRow(db, repos, eventId, 's-dup', 'failed', minutesAgo(20));
    const newer = addRow(db, repos, eventId, 's-dup', 'failed', minutesAgo(10));
    const [only, ...rest] = select();
    expect(rest).toEqual([]);
    expect(only?.reuseRowId).toBe(newer);
    expect(only?.dropRowIds).toEqual([older]);
  });

  it('forces a re-upload when the failure is NEWER than the published version (Repetir foto)', () => {
    const { db, repos, eventId } = ctx;
    addRow(db, repos, eventId, 's-retake', 'done', minutesAgo(20));
    addRow(db, repos, eventId, 's-retake', 'failed', minutesAgo(5));
    expect(select()[0]).toMatchObject({ force: true, alreadyPublished: false });
  });

  it('only cleans up failures that a later upload already fixed', () => {
    const { db, repos, eventId } = ctx;
    addRow(db, repos, eventId, 's-fixed', 'failed', minutesAgo(20));
    addRow(db, repos, eventId, 's-fixed', 'done', minutesAgo(5));
    expect(select()[0]).toMatchObject({ force: false, alreadyPublished: true });
  });

  it('ignores done-only media and rows without a session/video id', () => {
    const { db, repos, eventId } = ctx;
    addRow(db, repos, eventId, 's-ok', 'done', minutesAgo(5));
    repos.webUploads.create({
      eventId,
      sessionId: null,
      videoId: null,
      mediaType: 'photo',
      folio: null,
      pageUrl: null,
      mediaUrl: null,
      status: 'failed',
      errorMessage: null
    });
    expect(select()).toEqual([]);
  });
});

describe('pickPublishFile (GAP4-03)', () => {
  const output = (over: Partial<SessionOutputRecord>): SessionOutputRecord => ({
    id: 'o',
    sessionId: 's',
    outputType: 'strip',
    filePath: 'events/e/outputs/session_s/final.png',
    widthPx: 1200,
    heightPx: 1800,
    format: 'png',
    createdAt: '2026-12-05T00:00:00.000Z',
    ...over
  });
  const outputs = [
    output({ id: 'png' }),
    output({ id: 'jpg', filePath: 'events/e/outputs/session_s/final.jpg', format: 'jpg' }),
    output({ id: 't', outputType: 'thumbnail', filePath: 'events/e/outputs/session_s/thumbnail.jpg', format: 'jpg' })
  ];

  it('publishes the final JPG (not the thumbnail) as image/jpeg', () => {
    expect(pickPublishFile('events/e/outputs/session_s/final.png', outputs, () => true)).toEqual({
      relativePath: 'events/e/outputs/session_s/final.jpg',
      contentType: 'image/jpeg'
    });
  });

  it('falls back to the final PNG when the JPG is missing', () => {
    const png = 'events/e/outputs/session_s/final.png';
    expect(pickPublishFile(png, outputs, (rel) => !rel.endsWith('final.jpg'))).toEqual({
      relativePath: png,
      contentType: 'image/png'
    });
    expect(pickPublishFile(png, [], () => true)?.contentType).toBe('image/png');
    expect(pickPublishFile(null, [], () => true)).toBeNull();
  });
});

describe('WebService uploads (in-flight registry + JPG)', () => {
  let ctx: ReturnType<typeof setup>;
  let web: WebService;
  let sessionId: string;
  let gate: Deferred;
  let uploads: { name: string; type: string; fileName: string; fileType: string }[];
  let fetchMock: ReturnType<typeof vi.fn>;
  let sessions: SessionService;

  beforeEach(async () => {
    ctx = setup();
    ctx.repos.settings.set(SETTING_KEYS.webSiteUrl, 'https://example.test');
    ctx.repos.settings.set(SETTING_KEYS.webApiKey, 'test-key');
    web = new WebService(ctx.repos, ctx.storage);
    sessions = new SessionService(ctx.repos, ctx.storage, ctx.db);
    sessionId = sessions.start(ctx.eventId).session.id;
    await sessions.saveComposition(
      sessionId,
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]),
      new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 4, 5, 6]),
      new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 7]),
      1200,
      1800,
      'strip'
    );
    gate = deferred();
    uploads = [];
    fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const form = init.body as FormData;
      const file = form.get('file') as unknown as { name: string; type: string };
      uploads.push({
        name: String(form.get('name')),
        type: String(form.get('type')),
        fileName: file.name,
        fileType: file.type
      });
      await gate.promise;
      const folio = `${EVENT_FOLIO}-${sessionId.replace(/-/g, '').slice(0, 8).toUpperCase()}`;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          folio,
          page: `https://example.test/f/${folio}`,
          url: `https://blob.example.test/${uploads.length}.jpg`
        })
      };
    });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    gate.resolve();
    vi.unstubAllGlobals();
    ctx.db.close();
    rmSync(ctx.dir, { recursive: true, force: true });
  });

  const rows = () => ctx.repos.webUploads.list({ where: 'event_id = ?', params: [ctx.eventId] });

  it('uploads final.jpg as image/jpeg', async () => {
    gate.resolve();
    const result = await web.publishSessionFinal(sessionId);
    expect(uploads).toEqual([
      { name: 'final.jpg', type: 'photo', fileName: 'final.jpg', fileType: 'image/jpeg' }
    ]);
    expect(result.folio.startsWith(`${EVENT_FOLIO}-`)).toBe(true);
    expect(rows()[0]?.status).toBe('done');
  });

  it('retry leaves an upload in flight alone — no "row not found" when it finishes', async () => {
    const publishing = web.publishSessionFinal(sessionId);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [row] = rows();
    expect(row?.status).toBe('pending');
    // Make the row look old: even past the age threshold, in-flight wins.
    const old = new Date(Date.now() - 2 * STALE_PENDING_MS).toISOString();
    ctx.db.prepare('UPDATE web_uploads SET created_at = ?, updated_at = ? WHERE id = ?').run(old, old, row?.id);
    expect(web.uploadActivity(ctx.eventId)).toEqual({ inFlight: 1, retrying: false });

    const retry = await web.retryPending(ctx.eventId);
    expect(retry).toEqual({ retried: 0, succeeded: 0, inFlight: 1, cleaned: 0, skippedOffline: 0 });
    expect(ctx.repos.webUploads.getById(row?.id ?? '')?.status).toBe('pending');

    gate.resolve();
    await expect(publishing).resolves.toMatchObject({ uploadId: row?.id });
    expect(ctx.repos.webUploads.getById(row?.id ?? '')?.status).toBe('done');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(web.uploadActivity(ctx.eventId)).toEqual({ inFlight: 0, retrying: false });
  });

  it('a second publish of the same media joins the running upload', async () => {
    const first = web.publishSessionFinal(sessionId);
    const second = web.publishSessionFinal(sessionId);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    gate.resolve();
    const [a, b] = await Promise.all([first, second]);
    expect(b.uploadId).toBe(a.uploadId);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(rows()).toHaveLength(1);
  });

  it('a forced re-publish (Repetir foto) waits for the running upload, then uploads again', async () => {
    const first = web.publishSessionFinal(sessionId);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const forced = web.publishSessionFinal(sessionId, true);
    await new Promise((r) => setTimeout(r, 20));
    expect(fetchMock).toHaveBeenCalledTimes(1); // still waiting for the first one
    gate.resolve();
    await first;
    const result = await forced;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.folio).toBe((await first).folio); // same folio on the web
  });

  it('a concurrent retry returns the running retry and reuses the failed row', async () => {
    const failedId = addRow(ctx.db, ctx.repos, ctx.eventId, sessionId, 'failed', new Date().toISOString());
    const run1 = web.retryPending(ctx.eventId);
    const run2 = web.retryPending(ctx.eventId);
    expect(run2).toBe(run1);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(web.uploadActivity(ctx.eventId)).toEqual({ inFlight: 1, retrying: true });
    gate.resolve();
    await expect(run1).resolves.toEqual({
      retried: 1,
      succeeded: 1,
      inFlight: 0,
      cleaned: 0,
      skippedOffline: 0
    });
    expect(rows().map((r) => [r.id, r.status])).toEqual([[failedId, 'done']]);
    expect(web.uploadActivity(ctx.eventId)).toEqual({ inFlight: 0, retrying: false });
  });

  it('clears failed rows of a discarded session or deleted video instead of failing them forever', async () => {
    addRow(ctx.db, ctx.repos, ctx.eventId, sessionId, 'failed', new Date().toISOString());
    sessions.discard(sessionId); // "Repetir sesión" after the upload failed
    ctx.repos.webUploads.create({
      eventId: ctx.eventId,
      sessionId: null,
      videoId: 'video-borrado',
      mediaType: 'video',
      folio: null,
      pageUrl: null,
      mediaUrl: null,
      status: 'failed',
      errorMessage: 'sin internet'
    });

    const result = await web.retryPending(ctx.eventId);

    expect(result).toEqual({ retried: 0, succeeded: 0, inFlight: 0, cleaned: 2, skippedOffline: 0 });
    expect(rows()).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('stops at the first connection failure and leaves the rest for a later click', async () => {
    const second = sessions.start(ctx.eventId).session.id;
    await sessions.saveComposition(
      second,
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9]),
      new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9]),
      new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9]),
      1200,
      1800,
      'strip'
    );
    const firstRow = addRow(ctx.db, ctx.repos, ctx.eventId, sessionId, 'failed', minutesAgo(10));
    const secondRow = addRow(ctx.db, ctx.repos, ctx.eventId, second, 'failed', minutesAgo(5));
    const offlineFetch = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    vi.stubGlobal('fetch', offlineFetch);

    const result = await web.retryPending(ctx.eventId);

    expect(result).toEqual({ retried: 1, succeeded: 0, inFlight: 0, cleaned: 0, skippedOffline: 1 });
    expect(offlineFetch).toHaveBeenCalledTimes(1);
    expect(ctx.repos.webUploads.getById(firstRow)).toMatchObject({
      status: 'failed',
      errorMessage: 'No se pudo conectar con la página web.'
    });
    // Untouched: still the original failure, still retryable.
    expect(ctx.repos.webUploads.getById(secondRow)).toMatchObject({
      status: 'failed',
      errorMessage: 'sin internet'
    });
  });

  it('a forced re-publish (Repetir foto) keeps ONE done row per photo', async () => {
    gate.resolve();
    await web.publishSessionFinal(sessionId);
    const replaced = await web.publishSessionFinal(sessionId, true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(rows().map((r) => [r.id, r.status])).toEqual([[replaced.uploadId, 'done']]);
  });
});

describe('WebService.ensureEventFolio', () => {
  let ctx: ReturnType<typeof setup>;

  beforeEach(() => {
    ctx = setup();
    ctx.repos.settings.set(SETTING_KEYS.webSiteUrl, 'https://example.test');
    ctx.repos.events.update(ctx.eventId, { webEventFolio: null });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    ctx.db.close();
    rmSync(ctx.dir, { recursive: true, force: true });
  });

  it('concurrent calls share ONE POST /api/event, so the event never gets two web folios', async () => {
    const gate = deferred();
    let created = 0;
    const fetchMock = vi.fn(async () => {
      created += 1;
      const folio = `EV-${created}`;
      await gate.promise;
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, eventFolio: folio, page: `https://example.test/f/${folio}` })
      };
    });
    vi.stubGlobal('fetch', fetchMock);
    const web = new WebService(ctx.repos, ctx.storage);

    const prewarm = web.ensureEventFolio(ctx.eventId);
    const firstGuest = web.ensureEventFolio(ctx.eventId);
    gate.resolve();
    const [a, b] = await Promise.all([prewarm, firstGuest]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(a.eventFolio).toBe('EV-1');
    expect(b.eventFolio).toBe('EV-1');
    expect(ctx.repos.events.getById(ctx.eventId)?.webEventFolio).toBe('EV-1');
    // Later calls reuse the stored folio without the network.
    await web.ensureEventFolio(ctx.eventId);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
