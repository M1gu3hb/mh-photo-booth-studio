import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { upload } from '@vercel/blob/client';
import { FOLIO_SITE_URL } from '../config';
import { clearRingLog, readRingLog } from '../logging/ringLog';
import { QUEUED_OFFLINE_MESSAGE } from '../web/folioClient';
import { startRetryLoop, type RetryLoop } from '../web/retryLoop';
import { EVENT_FOLIO, FAKE_KEY, json, OTHER_HOST, publishHarness, type PublishHarness } from './webPublishHelpers';
import { unwrap } from './sessionHelpers';

// The real module is never loaded: big files go through this mock, never to Vercel Blob.
vi.mock('@vercel/blob/client', () => ({ upload: vi.fn() }));
const uploadMock = vi.mocked(upload);

const errorOf = (result: { ok: boolean; error?: { userMessage: string } }) => (result.ok ? null : result.error?.userMessage);
const MINUTE = 60_000;

describe('web upload queue (queue-first publishing through the /api proxy)', () => {
  let h: PublishHarness;
  let loop: RetryLoop | null = null;

  beforeEach(async () => {
    uploadMock.mockReset();
    h = await publishHarness();
  });

  afterEach(() => {
    loop?.stop();
    loop = null;
    h.ctx.db.close();
  });

  it('creates the pending row BEFORE POST /api/event, then publishes with pageUrl on the configured site', async () => {
    const sessionId = await h.completedSession();
    const seenAtEvent: unknown[] = [];
    h.site.onEvent = async () => {
      seenAtEvent.push(...(await h.rows()).map((row) => ({ status: row.status, sessionId: row.sessionId, folio: row.folio })));
    };
    const result = unwrap(await h.api.web.publishSessionFinal(sessionId));

    expect(seenAtEvent).toEqual([{ status: 'pending', sessionId, folio: null }]);
    expect(h.site.paths()).toEqual(['/api/event', '/api/upload']);
    const folio = `${EVENT_FOLIO}-${sessionId.replace(/-/g, '').slice(0, 8).toUpperCase()}`;
    // The API echoed OTHER_HOST in `page`; the QR must still point at the configured site.
    expect(result).toMatchObject({ folio, pageUrl: `${FOLIO_SITE_URL}/f/${folio}`, qrDataUrl: `qr:${FOLIO_SITE_URL}/f/${folio}` });
    expect(result.pageUrl).not.toContain(OTHER_HOST);
    const [row] = await h.rows();
    expect(row).toMatchObject({ status: 'done', folio, pageUrl: `${FOLIO_SITE_URL}/f/${folio}`, errorMessage: null });
    expect((await h.ctx.db.get('events', h.eventId))?.webEventFolio).toBe(EVENT_FOLIO);
    const event = unwrap(await h.api.web.ensureEventFolio(h.eventId));
    expect(event.pageUrl).toBe(`${FOLIO_SITE_URL}/f/${EVENT_FOLIO}`);

    const form = h.site.calls[1]?.init.body as FormData;
    expect(Object.fromEntries([...form.entries()].filter(([key]) => key !== 'file'))).toEqual({
      eventFolio: EVENT_FOLIO,
      type: 'photo',
      name: 'final.jpg',
      clientRef: sessionId
    });
    expect((form.get('file') as File).type).toBe('image/jpeg');
    expect((h.site.calls[1]?.init.headers as Record<string, string>)['x-api-key']).toBe(FAKE_KEY);
  });

  it('offline: a Result error with the Spanish queue message, the row stays pending, and "online" drains it', async () => {
    const sessionId = await h.completedSession();
    h.setOnline(false);
    clearRingLog();
    const result = await h.api.web.publishSessionFinal(sessionId);
    expect(errorOf(result)).toBe(QUEUED_OFFLINE_MESSAGE);
    expect(h.site.fetch).not.toHaveBeenCalled();
    expect((await h.rows()).map((row) => [row.status, row.sessionId])).toEqual([['pending', sessionId]]);
    // Expected while offline: logged once, so a long offline event cannot evict real errors.
    expect(errorOf(await h.api.web.ensureEventFolio(h.eventId))).toBe('Sin internet: el folio del evento se creará al volver la conexión.');
    expect(errorOf(await h.api.web.publishSessionFinal(await h.completedSession()))).toBe(QUEUED_OFFLINE_MESSAGE);
    expect(readRingLog().filter((entry) => entry.code === 'WEB_OFFLINE')).toHaveLength(1);

    const target = new EventTarget();
    loop = startRetryLoop({ runner: async () => h.ctx.webRetry, target, locks: null, intervalMs: 3_600_000 });
    await loop.tick();
    expect((await h.rows()).map((row) => row.status)).toEqual(['pending', 'pending']); // still offline: nothing sent

    h.setOnline(true);
    target.dispatchEvent(new Event('online'));
    await vi.waitFor(async () => expect((await h.rows()).map((row) => row.status)).toEqual(['done', 'done']));
    expect(h.site.paths()).toEqual(['/api/event', '/api/upload', '/api/upload']);
  });

  it('a 401 leaves the row failed with no retry until the key changes', async () => {
    const sessionId = await h.completedSession();
    h.site.answer['/api/event'] = async () => json(401, { ok: false, error: 'unauthorized' });
    expect(errorOf(await h.api.web.publishSessionFinal(sessionId))).toBe('La clave de la página web no coincide.');
    expect((await h.rows())[0]).toMatchObject({ status: 'failed', errorMessage: 'La clave de la página web no coincide.', attempts: 1, nextAttemptAt: null });

    h.advance(60 * MINUTE);
    await h.ctx.webRetry.drainDue();
    expect(h.site.fetch).toHaveBeenCalledTimes(1);

    h.site.answer['/api/event'] = undefined;
    unwrap(await h.api.web.setConfig({ apiKey: FAKE_KEY })); // same key: still waiting
    await h.ctx.webRetry.drainDue();
    expect(h.site.fetch).toHaveBeenCalledTimes(1);

    unwrap(await h.api.web.setConfig({ apiKey: `${FAKE_KEY}-2` }));
    await h.ctx.webRetry.drainDue();
    expect((await h.rows()).map((row) => row.status)).toEqual(['done']);
  });

  it('a 5 MB final goes to upload() with the relative /api/blob-token, then register-media', async () => {
    uploadMock.mockImplementation(async (pathname) => ({
      url: `https://blob.example.test/${pathname}`,
      downloadUrl: '',
      pathname,
      contentType: 'image/jpeg',
      contentDisposition: ''
    }));
    const sessionId = await h.completedSession(5_000_000);
    const result = unwrap(await h.api.web.publishSessionFinal(sessionId));

    expect(uploadMock).toHaveBeenCalledTimes(1);
    const [pathname, body, options] = uploadMock.mock.calls[0] as unknown as [string, Blob, Record<string, unknown>];
    expect(pathname).toMatch(new RegExp(`^media/${EVENT_FOLIO}/\\d+-[a-z0-9]+\\.jpg$`));
    expect(body.size).toBe(5_000_000);
    expect(options).toEqual({
      access: 'public',
      handleUploadUrl: '/api/blob-token',
      clientPayload: JSON.stringify({ apiKey: FAKE_KEY }),
      multipart: false,
      contentType: 'image/jpeg',
      abortSignal: expect.any(AbortSignal)
    });
    expect(h.site.paths()).toEqual(['/api/event', '/api/register-media']);
    const registerAt = h.site.fetch.mock.invocationCallOrder[1] as number;
    expect(uploadMock.mock.invocationCallOrder[0]).toBeLessThan(registerAt);
    expect(JSON.parse(String(h.site.calls[1]?.init.body))).toEqual({
      eventFolio: EVENT_FOLIO,
      type: 'photo',
      name: 'final.jpg',
      url: `https://blob.example.test/${pathname}`,
      key: pathname,
      clientRef: sessionId
    });
    expect(result.pageUrl).toBe(`${FOLIO_SITE_URL}/f/${result.folio}`);

    const big = await h.completedSession(9_000_000);
    unwrap(await h.api.web.publishSessionFinal(big));
    expect((uploadMock.mock.calls[1]?.[2] as { multipart: boolean }).multipart).toBe(true);
  });

  it('3 concurrent ensureEventFolio calls make 1 POST, and the stored folio is reused', async () => {
    const results = await Promise.all([1, 2, 3].map(() => h.api.web.ensureEventFolio(h.eventId)));
    expect(results.map((r) => unwrap(r).eventFolio)).toEqual([EVENT_FOLIO, EVENT_FOLIO, EVENT_FOLIO]);
    unwrap(await h.api.web.ensureEventFolio(h.eventId));
    expect(h.site.paths()).toEqual(['/api/event']);
  });

  it('reconciles browser sessions with no row, never origin "import" ones nor events without web upload', async () => {
    const web = await h.completedSession();
    const imported = await h.completedSession();
    const stored = await h.ctx.db.get('sessions', imported);
    await h.ctx.db.put('sessions', { ...stored!, origin: 'import' });

    await h.ctx.webRetry.drainDue();
    const clientRefs = h.site.calls.filter((c) => c.path === '/api/upload').map((c) => (c.init.body as FormData).get('clientRef'));
    expect(clientRefs).toEqual([web]);
    expect((await h.rows()).map((row) => row.sessionId)).toEqual([web]);

    await h.ctx.webRetry.drainDue(); // already queued: nothing new
    expect(h.site.paths().filter((p) => p === '/api/upload')).toHaveLength(1);

    const off = await publishHarness(false);
    await off.completedSession();
    await off.ctx.webRetry.drainDue();
    expect(off.site.fetch).not.toHaveBeenCalled();
    off.ctx.db.close();
  });

  it('reuses a published row; force uploads again and keeps one done row per media', async () => {
    const sessionId = await h.completedSession();
    const first = unwrap(await h.api.web.publishSessionFinal(sessionId));
    const again = unwrap(await h.api.web.publishSessionFinal(sessionId));
    expect(again.uploadId).toBe(first.uploadId);
    expect(h.site.paths()).toEqual(['/api/event', '/api/upload']);

    const forced = unwrap(await h.api.web.publishSessionFinal(sessionId, true));
    expect(forced.uploadId).not.toBe(first.uploadId);
    expect(forced.folio).toBe(first.folio);
    const uploads = unwrap(await h.api.web.listUploads(h.eventId));
    expect(uploads.map((u) => [u.id, u.status])).toEqual([[forced.uploadId, 'done']]);
    expect(Object.keys(uploads[0] ?? {})).not.toContain('attempts');
    expect(Object.keys(uploads[0] ?? {})).not.toContain('nextAttemptAt');
  });

  it('a network failure backs off 1, 2… min; the manual retry ignores the backoff', async () => {
    const sessionId = await h.completedSession();
    h.site.answer['/api/upload'] = async () => Promise.reject(new TypeError('Failed to fetch'));
    expect(errorOf(await h.api.web.publishSessionFinal(sessionId))).toBe('No se pudo conectar con la página web.');
    const failedAt = Date.parse((await h.rows())[0]?.nextAttemptAt as string);
    expect((await h.rows())[0]).toMatchObject({ status: 'failed', attempts: 1 });

    await h.ctx.webRetry.drainDue();
    expect(h.site.paths().filter((p) => p === '/api/upload')).toHaveLength(1); // not due yet
    h.advance(MINUTE + 1);
    await h.ctx.webRetry.drainDue();
    expect(h.site.paths().filter((p) => p === '/api/upload')).toHaveLength(2);
    const second = (await h.rows())[0];
    expect(second).toMatchObject({ status: 'failed', attempts: 2 });
    expect(Date.parse(second?.nextAttemptAt as string) - failedAt).toBeGreaterThanOrEqual(2 * MINUTE);

    h.site.answer['/api/upload'] = undefined;
    expect(unwrap(await h.api.web.retryPending(h.eventId))).toEqual({ retried: 1, succeeded: 1, inFlight: 0, cleaned: 0, skippedOffline: 0 });
    expect((await h.rows()).map((row) => row.status)).toEqual(['done']);
  });

  it('leaves a row leased by another window alone until its lease expires', async () => {
    const sessionId = await h.completedSession();
    h.setOnline(false);
    await h.api.web.publishSessionFinal(sessionId);
    h.setOnline(true);
    const [row] = await h.rows();
    await h.ctx.db.put('webUploads', { ...row!, nextAttemptAt: new Date(Date.now() + 10 * MINUTE).toISOString() });
    expect(unwrap(await h.api.web.retryPending(h.eventId))).toMatchObject({ retried: 0, inFlight: 1 });
    h.advance(11 * MINUTE);
    expect(unwrap(await h.api.web.retryPending(h.eventId))).toMatchObject({ retried: 1, succeeded: 1 });
  });

  it('clears the rows of a discarded session instead of uploading', async () => {
    const sessionId = await h.completedSession();
    h.setOnline(false);
    await h.api.web.publishSessionFinal(sessionId);
    h.setOnline(true);
    unwrap(await h.api.sessions.discard(sessionId));
    expect(unwrap(await h.api.web.retryPending(h.eventId))).toMatchObject({ retried: 0, cleaned: 1 });
    expect(await h.rows()).toEqual([]);
  });

  it('reports uploads in flight and validates arguments like web.handlers', async () => {
    const sessionId = await h.completedSession();
    let release: () => void = () => undefined;
    h.site.answer['/api/upload'] = () =>
      new Promise((resolve) => {
        release = () => resolve(json(200, { ok: true, folio: 'MH-7Q2K-X', url: 'https://blob.example.test/x.jpg' }));
      });
    const running = h.api.web.publishSessionFinal(sessionId);
    await vi.waitFor(() => expect(h.site.paths()).toContain('/api/upload'));
    expect(unwrap(await h.api.web.uploadActivity(h.eventId))).toEqual({ inFlight: 1, retrying: false });
    release();
    unwrap(await running);
    expect(unwrap(await h.api.web.uploadActivity(h.eventId))).toEqual({ inFlight: 0, retrying: false });

    expect(errorOf(await h.api.web.publishSessionFinal(''))).toBe('Falta el identificador (sesión).');
    expect(errorOf(await h.api.web.setConfig({ siteUrl: 'ftp://x' }))).toBe('La URL de la página no es válida.');
    expect(unwrap(await h.api.web.setConfig({ siteUrl: `${FOLIO_SITE_URL}//` })).siteUrl).toBe(FOLIO_SITE_URL);
  });

  it('openPage opens only http(s) URLs, with noopener,noreferrer', async () => {
    const open = vi.fn();
    vi.stubGlobal('window', { open });
    try {
      expect(unwrap(await h.api.web.openPage(`${FOLIO_SITE_URL}/f/MH-7Q2K`))).toEqual({ ok: true });
      expect(open).toHaveBeenCalledWith(`${FOLIO_SITE_URL}/f/MH-7Q2K`, '_blank', 'noopener,noreferrer');
      expect(errorOf(await h.api.web.openPage('javascript:alert(1)'))).toBe('La URL no es válida.');
      expect(open).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
