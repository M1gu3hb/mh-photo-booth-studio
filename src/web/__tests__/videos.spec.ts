import { resolveObjectURL } from 'node:buffer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PhotoBoothApi } from '@shared/types/api';
import { videosApi } from '../api/media';
import { MAX_VIDEO_IMPORT_BYTES, VIDEO_IMPORT_ACCEPT } from '../services/videosService';
import type { WebContext } from '../context';
import { cachedObjectUrl } from '../files/objectUrls';
import { getBlob } from '../files/fileStore';
import { QUEUED_VIDEO_OFFLINE_MESSAGE } from '../web/folioClient';
import { mediaFolio } from '../web/mediaFolio';
import { unwrap, webHarness } from './sessionHelpers';
import { EVENT_FOLIO, publishHarness } from './webPublishHelpers';

/**
 * Web-only behaviour of videos.* (stage 6): the picker opens inside the click, the
 * 500 MB import ceiling, object URLs for playback, and a recorded clip flowing
 * through the publish queue (offline first, then drained).
 */

/** About 10 s of webm at a low bitrate: big enough to be a real clip, under the simple-upload limit. */
const TEN_SECONDS = new Uint8Array(256 * 1024).map((_, i) => i % 251);

async function blobBytes(url: string): Promise<Uint8Array> {
  const blob = resolveObjectURL(url);
  if (!blob) throw new Error(`no blob behind ${url}`);
  return new Uint8Array(await blob.arrayBuffer());
}

describe('videos in the browser', () => {
  let ctx: WebContext | null = null;

  afterEach(() => {
    ctx?.db.close();
    ctx = null;
  });

  async function harness(pick: (accept: string, multiple: boolean) => Promise<File[] | null>) {
    const h = await webHarness();
    ctx = h.ctx;
    return { ...h, videos: videosApi(() => Promise.resolve(h.ctx), pick) };
  }

  it('importVideo opens the picker synchronously (inside the click) for MP4, WEBM and MOV', async () => {
    const pick = vi.fn(async () => null);
    const { videos, eventId } = await harness(pick);
    const pending = videos.importVideo(eventId);
    expect(pick).toHaveBeenCalledWith(VIDEO_IMPORT_ACCEPT, false);
    for (const type of ['video/mp4', 'video/webm', 'video/quicktime', '.mp4', '.webm', '.mov']) {
      expect(VIDEO_IMPORT_ACCEPT.split(',')).toContain(type);
    }
    await expect(pending).resolves.toEqual({ ok: true, data: null });
  });

  it('importVideo without an event id fails before opening any picker', async () => {
    const pick = vi.fn(async () => null);
    const { videos } = await harness(pick);
    const result = await videos.importVideo('');
    expect(result).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT', userMessage: 'Falta el identificador (evento).' } });
    expect(pick).not.toHaveBeenCalled();
  });

  it('importVideo refuses a file over 500 MB and stores nothing', async () => {
    const huge = { name: 'fiesta.mp4', size: MAX_VIDEO_IMPORT_BYTES + 1, type: 'video/mp4' } as File;
    const { videos, eventId, ctx: c } = await harness(async () => [huge]);
    expect(MAX_VIDEO_IMPORT_BYTES).toBe(500 * 1024 * 1024);
    const result = await videos.importVideo(eventId);
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'VIDEO_ERROR', userMessage: 'El video es demasiado grande (máx. 500 MB).', module: 'camera' }
    });
    expect(await c.db.count('videos')).toBe(0);
    expect(await c.db.count('files')).toBe(1); // only event.json
  });

  it('an imported .mov keeps its bytes with the video/quicktime type', async () => {
    const file = new File([TEN_SECONDS], 'Brindis.MOV');
    const { videos, eventId, ctx: c } = await harness(async () => [file]);
    const video = unwrap(await videos.importVideo(eventId));
    expect(video).toMatchObject({ source: 'imported', durationMs: null, sizeBytes: TEN_SECONDS.length });
    const blob = await getBlob(c.db, video?.filePath ?? '');
    expect(blob?.type).toBe('video/quicktime');
    expect(new Uint8Array(await (blob as Blob).arrayBuffer())).toEqual(TEN_SECONDS);
  });

  it('getDataUrl answers a cached object URL of the clip, and delete releases it with the file', async () => {
    const { videos, eventId, ctx: c } = await harness(async () => null);
    const video = unwrap(await videos.saveRecorded(eventId, TEN_SECONDS.slice().buffer, 'webm', 10_000));
    expect((await getBlob(c.db, video.filePath))?.type).toBe('video/webm');
    const url = unwrap(await videos.getDataUrl(video.id));
    expect(url.startsWith('blob:')).toBe(true);
    expect(unwrap(await videos.getDataUrl(video.id))).toBe(url);
    expect(await blobBytes(url)).toEqual(TEN_SECONDS);

    unwrap(await videos.delete(video.id));
    expect(cachedObjectUrl(video.filePath)).toBeUndefined();
    expect(await getBlob(c.db, video.filePath)).toBeNull();
    await expect(videos.getDataUrl(video.id)).resolves.toMatchObject({
      ok: false,
      error: { code: 'VIDEO_ERROR', userMessage: 'El video ya no existe.' }
    });
  });

  it('a stored row whose file is gone answers the missing-file message', async () => {
    const { videos, eventId, ctx: c } = await harness(async () => null);
    const video = unwrap(await videos.saveRecorded(eventId, TEN_SECONDS.slice().buffer, 'webm', 10_000));
    await c.db.delete('files', video.filePath);
    await expect(videos.getDataUrl(video.id)).resolves.toMatchObject({
      ok: false,
      error: { code: 'VIDEO_ERROR', userMessage: 'No se encontró el archivo del video.' }
    });
  });
});

describe('a 10 s clip: record → save → list → publish queue', () => {
  it('saves, lists, queues while offline and is published once the connection is back', async () => {
    const h = await publishHarness(true);
    const api: PhotoBoothApi = h.api;
    try {
      const saved = unwrap(await api.videos.saveRecorded(h.eventId, TEN_SECONDS.slice().buffer, 'webm', 10_000));
      expect(saved).toMatchObject({ source: 'recorded', durationMs: 10_000, sizeBytes: TEN_SECONDS.length });
      expect(unwrap(await api.videos.list(h.eventId)).map((v) => v.id)).toEqual([saved.id]);

      h.setOnline(false);
      const offline = await api.web.publishVideo(saved.id);
      expect(offline).toMatchObject({
        ok: false,
        error: { code: 'WEB_OFFLINE', userMessage: 'Sin internet: el video quedó en cola y se subirá solo.' }
      });
      const queued = await h.rows();
      expect(queued).toHaveLength(1);
      expect(queued[0]).toMatchObject({ mediaType: 'video', videoId: saved.id, sessionId: null });
      expect(queued[0].status).not.toBe('done');
      // "Página web" lists the row's own text: it must match the toast, not the photo wording.
      expect(queued[0].errorMessage).toBe(QUEUED_VIDEO_OFFLINE_MESSAGE);
      const listed = unwrap(await api.web.listUploads(h.eventId)).find((u) => u.videoId === saved.id);
      expect(listed?.errorMessage).toBe(QUEUED_VIDEO_OFFLINE_MESSAGE);
      expect(h.site.calls).toEqual([]);

      h.setOnline(true);
      expect(unwrap(await api.web.retryPending(h.eventId))).toMatchObject({ retried: 1, succeeded: 1 });
      const [row] = await h.rows();
      const folio = mediaFolio(EVENT_FOLIO, saved.id);
      expect(row).toMatchObject({ status: 'done', videoId: saved.id, folio });
      const upload = h.site.calls.find((call) => call.path === '/api/upload');
      const form = upload?.init.body as FormData;
      expect(form.get('type')).toBe('video');
      expect(form.get('clientRef')).toBe(saved.id);
      expect((form.get('file') as File).type).toBe('video/webm');
      const uploads = unwrap(await api.web.listUploads(h.eventId));
      expect(uploads.find((u) => u.videoId === saved.id)?.status).toBe('done');
    } finally {
      h.ctx.db.close();
    }
  });
});
