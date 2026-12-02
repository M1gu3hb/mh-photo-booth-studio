import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mediaFolio as websiteMediaFolio } from '../../../website/lib/folio';
import type { WebConfig } from '@shared/types/web';
import { FolioClient, QUEUED_OFFLINE_MESSAGE, WEB_NO_KEY, failureKind, type FolioClientDeps } from '../web/folioClient';
import { folioPageUrl, mediaFolio } from '../web/mediaFolio';

const SITE = 'https://folios.example.test';
const CONFIG: WebConfig = { siteUrl: SITE, apiKey: 'fake-key-for-specs' };

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

type FetchMock = ReturnType<typeof vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>>;

function client(fetchMock: FetchMock, over: Partial<FolioClientDeps> = {}): FolioClient {
  return new FolioClient({ config: () => CONFIG, fetch: fetchMock as unknown as typeof fetch, isOnline: () => true, ...over });
}

const failure = async (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (err: { userMessage: string; action: string }) => ({ userMessage: err.userMessage, action: err.action, kind: failureKind(err) })
  );

describe('mediaFolio (website/lib/folio.ts parity)', () => {
  it('matches the website for sample UUIDs and event folios', () => {
    const refs = ['0f8fad5b-d9cb-469f-a165-70867728950e', '7c9e6679-7425-40de-944b-e07fc1f90ae7', ...Array.from({ length: 50 }, () => randomUUID())];
    for (const eventFolio of ['MH-7Q2K', 'MH-ACDE', 'mh-x9y9']) {
      for (const ref of refs) expect(mediaFolio(eventFolio, ref)).toBe(websiteMediaFolio(eventFolio, ref));
    }
    expect(mediaFolio('MH-7Q2K', '0f8fad5b-d9cb-469f-a165-70867728950e')).toBe('MH-7Q2K-0F8FAD5B');
  });

  it('builds page URLs on the configured site host', () => {
    expect(folioPageUrl(SITE, 'MH-7Q2K-0F8FAD5B')).toBe(`${SITE}/f/MH-7Q2K-0F8FAD5B`);
  });
});

describe('FolioClient (same-origin proxy)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('posts to /api<path> on its own origin with the x-api-key header, never to siteUrl', async () => {
    const fetchMock: FetchMock = vi.fn(async () => json(200, { ok: true, eventFolio: 'MH-7Q2K' }));
    await expect(client(fetchMock).postJson('/event', { name: 'Boda' })).resolves.toEqual({ ok: true, eventFolio: 'MH-7Q2K' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/event');
    expect(url).not.toContain(SITE);
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ 'content-type': 'application/json', 'x-api-key': CONFIG.apiKey });
    expect(init.body).toBe(JSON.stringify({ name: 'Boda' }));
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('copies the WebService.fetchJson error texts', async () => {
    const answers: Array<() => Promise<Response>> = [
      async () => json(401, { ok: false, error: 'unauthorized' }),
      async () => json(500, { ok: false }),
      async () => new Response('<html>', { status: 200 }),
      async () => Promise.reject(new TypeError('Failed to fetch'))
    ];
    const results = [];
    for (const answer of answers) results.push(await failure(client(vi.fn(answer)).postJson('/upload', {})));
    expect(results).toEqual([
      { userMessage: 'La clave de la página web no coincide.', action: 'Revisa la clave API en "Página web".', kind: 'auth' },
      { userMessage: 'La página web rechazó la solicitud.', action: 'Reintenta más tarde.', kind: 'rejected' },
      { userMessage: 'La página web rechazó la solicitud.', action: 'Reintenta más tarde.', kind: 'rejected' },
      {
        userMessage: 'No se pudo conectar con la página web.',
        action: 'Revisa tu internet; la subida quedará pendiente y puedes reintentarla.',
        kind: 'network'
      }
    ]);
  });

  it('aborts a request that takes longer than the timeout', async () => {
    const hanging: FetchMock = vi.fn(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        })
    );
    expect(await failure(client(hanging, { timeoutMs: 15 }).postJson('/event', {}))).toMatchObject({ kind: 'network' });
  });

  it('the timeout also covers a response whose body never finishes', async () => {
    // Real fetch errors the body stream when its signal aborts; this stand-in does the same.
    const stalledBody: FetchMock = vi.fn(async (_url, init) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          init?.signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')));
        }
      });
      return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
    });
    expect(await failure(client(stalledBody, { timeoutMs: 15 }).postJson('/event', {}))).toMatchObject({
      userMessage: 'No se pudo conectar con la página web.',
      kind: 'network'
    });
  });

  it('without a key nothing is sent: an auth failure that waits for the key, logged once (WEB_NO_KEY)', async () => {
    const fetchMock: FetchMock = vi.fn(async () => json(200, { ok: true }));
    const noKey = client(fetchMock, { config: () => ({ siteUrl: SITE, apiKey: '' }) });
    const err = await noKey.postJson('/event', {}).catch((e: { code: string; userMessage: string }) => e);
    expect(err).toMatchObject({ code: WEB_NO_KEY, userMessage: 'Falta la clave de la página web.' });
    expect(failureKind(err)).toBe('auth');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fails fast offline with the queue message, without calling fetch', async () => {
    const fetchMock: FetchMock = vi.fn(async () => json(200, { ok: true }));
    const result = await failure(client(fetchMock, { isOnline: () => false }).postJson('/upload', {}));
    expect(result).toMatchObject({ userMessage: QUEUED_OFFLINE_MESSAGE, kind: 'offline' });
    expect(QUEUED_OFFLINE_MESSAGE).toBe('Sin internet: la foto quedó en cola y se subirá sola.');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reads navigator.onLine by default', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    const fetchMock: FetchMock = vi.fn(async () => json(200, { ok: true }));
    const offline = new FolioClient({ config: () => CONFIG, fetch: fetchMock as unknown as typeof fetch });
    expect(await failure(offline.postJson('/event', {}))).toMatchObject({ kind: 'offline' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses to publish without a site URL', async () => {
    const unconfigured = new FolioClient({ config: () => ({ siteUrl: '', apiKey: 'x' }), fetch: vi.fn(), isOnline: () => true });
    expect(await failure(unconfigured.postJson('/event', {}))).toMatchObject({ userMessage: 'La página web no está configurada.' });
  });
});

describe('FolioClient.testConnection (side-effect-free probe)', () => {
  const probe = async (answer: () => Promise<Response>, over: Partial<FolioClientDeps> = {}) => {
    const fetchMock: FetchMock = vi.fn(answer);
    const status = await client(fetchMock, over).testConnection();
    return { status, fetchMock };
  };

  it('POSTs {} to /api/register-media and reads 401 / 400', async () => {
    const wrongKey = await probe(async () => json(401, { ok: false, error: 'unauthorized' }));
    // Only a valid key is green: a wrong one is reachable:false so the badge turns red.
    expect(wrongKey.status).toEqual({ configured: true, reachable: false, siteUrl: SITE, message: 'La clave de la página web no coincide.' });
    const [url, init] = wrongKey.fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/register-media');
    expect(init).toMatchObject({ method: 'POST', body: '{}' });
    expect((init.headers as Record<string, string>)['x-api-key']).toBe(CONFIG.apiKey);

    const valid = await probe(async () => json(400, { ok: false, error: 'eventFolio and url required' }));
    expect(valid.status).toEqual({ configured: true, reachable: true, siteUrl: SITE, message: 'Conectada (clave válida).' });
  });

  it('reports network errors, offline devices, other statuses and a missing URL', async () => {
    const down = await probe(async () => Promise.reject(new TypeError('Failed to fetch')));
    expect(down.status).toEqual({ configured: true, reachable: false, siteUrl: SITE, message: 'Sin conexión con la página.' });
    const offline = await probe(async () => json(400, {}), { isOnline: () => false });
    expect(offline.status.message).toBe('Sin conexión con la página.');
    expect(offline.fetchMock).not.toHaveBeenCalled();
    const proxyError = await probe(async () => json(502, {}));
    expect(proxyError.status).toMatchObject({ reachable: false, message: 'La página respondió 502.' });
    const none = await new FolioClient({ config: () => ({ siteUrl: '', apiKey: '' }), fetch: vi.fn() }).testConnection();
    expect(none).toEqual({ configured: false, reachable: false, siteUrl: '', message: 'Sin configurar.' });
    const noKey = await probe(async () => json(400, {}), { config: () => ({ siteUrl: SITE, apiKey: '' }) });
    expect(noKey.status).toEqual({ configured: true, reachable: false, siteUrl: SITE, message: 'Falta la clave de la página web.' });
    expect(noKey.fetchMock).not.toHaveBeenCalled();
  });

  it('rejectsKey probes the key without side effects (401 only)', async () => {
    expect(await client(vi.fn(async () => json(401, {}))).rejectsKey()).toBe(true);
    expect(await client(vi.fn(async () => json(400, {}))).rejectsKey()).toBe(false);
    expect(await client(vi.fn(async () => json(502, {}))).rejectsKey()).toBe(false);
    expect(await client(vi.fn(async () => Promise.reject(new TypeError('Failed to fetch')))).rejectsKey()).toBe(false);
    const fetchMock: FetchMock = vi.fn(async () => json(400, {}));
    expect(await client(fetchMock, { config: () => ({ siteUrl: SITE, apiKey: '' }) }).rejectsKey()).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
