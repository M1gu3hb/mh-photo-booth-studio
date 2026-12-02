import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { upload } from '@vercel/blob/client';
import { webPublishing } from '../context';
import { directUploadTimeoutMs } from '../web/mediaUpload';
import { json, publishHarness, type PublishHarness } from './webPublishHelpers';
import { SESSION_EVENT, unwrap } from './sessionHelpers';

// The real module is never loaded: big files go through this mock, never to Vercel Blob.
vi.mock('@vercel/blob/client', () => ({ upload: vi.fn() }));
const uploadMock = vi.mocked(upload);

const errorOf = (result: { ok: boolean; error?: { userMessage: string } }) => (result.ok ? null : result.error?.userMessage);
const uploads = (h: PublishHarness) => h.site.paths().filter((p) => p === '/api/upload').length;
const BIG = 5_000_000;
const TOKEN_REFUSED = new Error('Vercel Blob: Failed to  retrieve the client token');

/** Web Locks stand-in: one holder per name at a time, the rest wait in order (like navigator.locks). */
function fakeLocks(): Pick<LockManager, 'request'> {
  const tails = new Map<string, Promise<unknown>>();
  const request = (name: string, callback: () => Promise<unknown>): Promise<unknown> => {
    const run = (tails.get(name) ?? Promise.resolve()).then(callback, callback);
    tails.set(name, run.catch(() => undefined));
    return run;
  };
  return { request: request as unknown as LockManager['request'] };
}

describe('web publishing safety (privacy, refused keys, stalled uploads, two windows)', () => {
  let h: PublishHarness;

  beforeEach(async () => {
    uploadMock.mockReset();
    h = await publishHarness();
  });

  afterEach(() => {
    vi.useRealTimers();
    h.ctx.db.close();
  });

  it('never auto-publishes photos composed while web upload was off (a rehearsal), only later ones', async () => {
    const off = await publishHarness(false);
    try {
      const rehearsal = await off.completedSession();
      unwrap(await off.api.events.update(off.eventId, { ...SESSION_EVENT, webUploadEnabled: true }));
      await off.ctx.webRetry.drainDue();
      expect(off.site.fetch).not.toHaveBeenCalled();

      const guest = await off.completedSession();
      await off.ctx.webRetry.drainDue();
      const refs = off.site.calls.filter((c) => c.path === '/api/upload').map((c) => (c.init.body as FormData).get('clientRef'));
      expect(refs).toEqual([guest]);
      // The operator can still publish the rehearsal photo by hand.
      unwrap(await off.api.web.publishSessionFinal(rehearsal));
    } finally {
      off.ctx.db.close();
    }
  });

  it('a refused key stops the retry run: the other rows are not sent and keep their state', async () => {
    const first = await h.completedSession();
    const second = await h.completedSession();
    h.site.answer['/api/upload'] = async () => Promise.reject(new TypeError('Failed to fetch'));
    await h.api.web.publishSessionFinal(first);
    await h.api.web.publishSessionFinal(second);
    expect(uploads(h)).toBe(2);

    h.site.answer['/api/upload'] = async () => json(401, { ok: false, error: 'unauthorized' });
    expect(unwrap(await h.api.web.retryPending(h.eventId))).toMatchObject({ retried: 1, succeeded: 0, skippedOffline: 0 });
    expect(uploads(h)).toBe(3);
    const rows = await h.rows();
    expect(rows.filter((row) => row.nextAttemptAt === null).map((row) => row.errorMessage)).toEqual([
      'La clave de la página web no coincide.'
    ]);
    expect(rows.filter((row) => row.nextAttemptAt !== null)).toHaveLength(1);
  });

  it('a Blob token refused for the key waits for a new key (probed, no backoff)', async () => {
    uploadMock.mockRejectedValue(TOKEN_REFUSED);
    h.site.answer['/api/register-media'] = async () => json(401, { ok: false, error: 'unauthorized' });
    const sessionId = await h.completedSession(BIG);
    expect(errorOf(await h.api.web.publishSessionFinal(sessionId))).toBe('La clave de la página web no coincide.');
    expect((await h.rows())[0]).toMatchObject({ status: 'failed', nextAttemptAt: null });
    // The probe is the side-effect-free {} body, never a real registration.
    expect(JSON.parse(String(h.site.calls.find((c) => c.path === '/api/register-media')?.init.body))).toEqual({});
  });

  it('other Blob failures back off without stopping the run; a dropped connection is a network failure', async () => {
    uploadMock.mockRejectedValue(TOKEN_REFUSED);
    h.site.answer['/api/register-media'] = async () => json(400, { ok: false });
    const big = await h.completedSession(BIG);
    expect(errorOf(await h.api.web.publishSessionFinal(big))).toBe('No se pudo subir el archivo grande.');
    const [bigRow] = await h.rows();
    expect(bigRow).toMatchObject({ status: 'failed', attempts: 1 });
    expect(bigRow?.nextAttemptAt).not.toBeNull();

    // A small one queued behind it is still retried in the same run (the run did not stop).
    const small = await h.completedSession();
    h.site.answer['/api/upload'] = async () => Promise.reject(new TypeError('Failed to fetch'));
    await h.api.web.publishSessionFinal(small);
    h.site.answer['/api/upload'] = undefined;
    expect(unwrap(await h.api.web.retryPending(h.eventId))).toMatchObject({ retried: 2, succeeded: 1, skippedOffline: 0 });

    uploadMock.mockRejectedValue(new TypeError('Failed to fetch'));
    const other = await h.completedSession(BIG);
    const result = await h.api.web.publishSessionFinal(other);
    expect(errorOf(result)).toBe('No se pudo subir el archivo grande.');
    expect(result.ok ? null : result.error.action).toBe('Revisa tu internet y reintenta desde "Página web".');
  });

  it('a stalled direct upload is aborted by its size-based timeout and frees the media', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let started: () => void = () => undefined;
    const isStarted = new Promise<void>((resolve) => (started = resolve));
    uploadMock.mockImplementation(
      (_pathname, _body, options) =>
        new Promise((_resolve, reject) => {
          options?.abortSignal?.addEventListener('abort', () => reject(new Error('Vercel Blob: The request was aborted.')));
          started();
        })
    );
    const sessionId = await h.completedSession(BIG);
    const running = h.api.web.publishSessionFinal(sessionId);
    await isStarted;
    expect(unwrap(await h.api.web.uploadActivity(h.eventId)).inFlight).toBe(1);
    vi.advanceTimersByTime(directUploadTimeoutMs(BIG) - 1);
    expect(unwrap(await h.api.web.uploadActivity(h.eventId)).inFlight).toBe(1);
    vi.advanceTimersByTime(1);
    expect(errorOf(await running)).toBe('No se pudo subir el archivo grande.');
    expect(unwrap(await h.api.web.uploadActivity(h.eventId)).inFlight).toBe(0);
    expect((await h.rows())[0]).toMatchObject({ status: 'failed', attempts: 1 });
    expect(directUploadTimeoutMs(BIG)).toBe(220_000);
  });

  it('two windows creating the folio of one event at once make a single POST /api/event', async () => {
    const deps = {
      fetch: h.site.fetch as unknown as typeof fetch,
      isOnline: () => true,
      qr: async (url: string) => `qr:${url}`,
      locks: fakeLocks()
    };
    const windowA = webPublishing(h.ctx.db, h.ctx.kv, deps).web;
    const windowB = webPublishing(h.ctx.db, h.ctx.kv, deps).web;
    const [a, b] = await Promise.all([windowA.ensureEventFolio(h.eventId), windowB.ensureEventFolio(h.eventId)]);
    expect(a.eventFolio).toBe(b.eventFolio);
    expect(h.site.paths()).toEqual(['/api/event']);
  });
});
