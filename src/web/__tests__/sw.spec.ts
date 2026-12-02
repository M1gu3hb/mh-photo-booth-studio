import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The service worker (src/web/pwa/sw.ts, final spec §10) run against a fake
 * worker global: precache on install, old pbs-* caches dropped on activate,
 * navigations answered by the cached shell, hashed assets cache-first, and /api
 * plus every cross-origin request left completely alone.
 */

const ORIGIN = 'https://booth.test';
const FILES = ['/index.html', '/assets/index-AbCd1234.js', '/manifest.webmanifest'];
/**
 * Loaded by a non-literal specifier: sw.ts is type-checked with the WebWorker lib
 * (tsconfig.pwa-sw.json); a literal import would pull it into this DOM-typed project.
 */
const SW_MODULE = '../pwa/sw';

type Listener = (event: unknown) => void;
type RequestLike = { url: string; method?: string; mode?: string; cache?: string; headers?: Headers | Record<string, string> };

const originOf = (input: string | RequestLike): string | null => {
  if (typeof input === 'string' || !input.headers) return null;
  return input.headers instanceof Headers ? input.headers.get('origin') : (input.headers.origin ?? null);
};

const keyOf = (input: string | RequestLike): string => new URL(typeof input === 'string' ? input : input.url, ORIGIN).href;

/** Like the Cache API, honours 'Vary: Origin' unless the match asks to ignore Vary. */
class FakeCache {
  readonly entries = new Map<string, { response: Response; origin: string | null }>();
  async match(input: string | RequestLike, options?: { ignoreVary?: boolean }): Promise<Response | undefined> {
    const entry = this.entries.get(keyOf(input));
    if (!entry) return undefined;
    const varies = /origin/i.test(entry.response.headers.get('vary') ?? '');
    if (varies && !options?.ignoreVary && entry.origin !== originOf(input)) return undefined;
    return entry.response.clone();
  }
  async put(input: string | RequestLike, response: Response): Promise<void> {
    this.entries.set(keyOf(input), { response, origin: originOf(input) });
  }
  readonly cacheModes: Array<string | undefined> = [];
  async addAll(requests: Array<string | RequestLike>): Promise<void> {
    for (const request of requests) {
      this.cacheModes.push(typeof request === 'string' ? undefined : request.cache);
      this.entries.set(keyOf(request), { response: await network(keyOf(request)), origin: originOf(request) });
    }
  }
}

const stores = new Map<string, FakeCache>();
const fakeCaches = {
  open: async (name: string) => {
    if (!stores.has(name)) stores.set(name, new FakeCache());
    return stores.get(name) as FakeCache;
  },
  keys: async () => [...stores.keys()],
  delete: async (name: string) => stores.delete(name),
  has: async (name: string) => stores.has(name)
};

let networkCalls: string[] = [];
async function network(url: string): Promise<Response> {
  networkCalls.push(url);
  // vite preview answers every file with 'Vary: Origin'.
  return new Response(`net:${new URL(url).pathname}`, { status: 200, headers: { vary: 'Origin' } });
}

const listeners = new Map<string, Listener>();
const fakeSelf = {
  __PBS_PRECACHE__: { buildId: 'b2', files: FILES },
  location: { origin: ORIGIN },
  addEventListener: (type: string, listener: Listener) => listeners.set(type, listener),
  skipWaiting: vi.fn(async () => undefined),
  clients: { claim: vi.fn(async () => undefined) }
};

/** Dispatches an extendable event and waits for everything it asked to wait for. */
async function extendable(type: string, extra: Record<string, unknown> = {}): Promise<void> {
  const waits: Array<Promise<unknown>> = [];
  listeners.get(type)?.({ ...extra, waitUntil: (p: Promise<unknown>) => waits.push(p) });
  await Promise.all(waits);
}

/** Dispatches a fetch; resolves with the body served by the worker, or null when it did not respond. */
async function fetchEvent(request: RequestLike): Promise<string | null> {
  let responded: Promise<Response> | null = null;
  listeners.get('fetch')?.({
    request: { method: 'GET', mode: 'cors', ...request },
    respondWith: (p: Promise<Response>) => {
      responded = p;
    },
    waitUntil: () => undefined
  });
  return responded ? (await responded as Response).text() : null;
}

describe('service worker', () => {
  beforeEach(async () => {
    vi.resetModules();
    stores.clear();
    listeners.clear();
    networkCalls = [];
    vi.stubGlobal('self', fakeSelf);
    vi.stubGlobal('caches', fakeCaches);
    vi.stubGlobal('fetch', vi.fn((input: string | RequestLike) => network(keyOf(input))));
    await import(/* @vite-ignore */ SW_MODULE);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('precaches every listed file into pbs-<BUILD_ID> on install, bypassing the HTTP cache', async () => {
    await extendable('install');
    expect([...stores.keys()]).toEqual(['pbs-b2']);
    expect([...(stores.get('pbs-b2') as FakeCache).entries.keys()].sort()).toEqual(FILES.map((f) => ORIGIN + f).sort());
    expect((stores.get('pbs-b2') as FakeCache).cacheModes).toEqual(FILES.map(() => 'reload'));
    expect(fakeSelf.skipWaiting).not.toHaveBeenCalled();
  });

  it('on activate deletes the other pbs-* caches only, then claims the clients', async () => {
    await fakeCaches.open('pbs-old');
    await fakeCaches.open('other-app');
    await extendable('install');
    await extendable('activate');
    expect([...stores.keys()].sort()).toEqual(['other-app', 'pbs-b2']);
    expect(fakeSelf.clients.claim).toHaveBeenCalledTimes(1);
  });

  it('skips waiting only when the page asks', async () => {
    listeners.get('message')?.({ data: 'something-else' });
    expect(fakeSelf.skipWaiting).not.toHaveBeenCalled();
    listeners.get('message')?.({ data: 'SKIP_WAITING' });
    expect(fakeSelf.skipWaiting).toHaveBeenCalledTimes(1);
  });

  it('answers every same-origin navigation with the cached shell, even offline', async () => {
    await extendable('install');
    networkCalls = [];
    expect(await fetchEvent({ url: `${ORIGIN}/`, mode: 'navigate' })).toBe('net:/index.html');
    expect(await fetchEvent({ url: `${ORIGIN}/evento?x=1#/publico`, mode: 'navigate' })).toBe('net:/index.html');
    expect(networkCalls).toEqual([]);
  });

  it('serves hashed assets cache-first and caches a miss', async () => {
    await extendable('install');
    networkCalls = [];
    expect(await fetchEvent({ url: `${ORIGIN}/assets/index-AbCd1234.js` })).toBe('net:/assets/index-AbCd1234.js');
    expect(networkCalls).toEqual([]);
    expect(await fetchEvent({ url: `${ORIGIN}/assets/late-QwErTy12.js` })).toBe('net:/assets/late-QwErTy12.js');
    expect(networkCalls).toEqual([`${ORIGIN}/assets/late-QwErTy12.js`]);
    expect((stores.get('pbs-b2') as FakeCache).entries.has(`${ORIGIN}/assets/late-QwErTy12.js`)).toBe(true);
  });

  it('serves precached files to CORS requests that carry an Origin header (the server sends Vary: Origin)', async () => {
    await extendable('install');
    networkCalls = [];
    const cors = { origin: ORIGIN };
    expect(await fetchEvent({ url: `${ORIGIN}/assets/index-AbCd1234.js`, headers: cors })).toBe('net:/assets/index-AbCd1234.js');
    expect(await fetchEvent({ url: `${ORIGIN}/manifest.webmanifest`, headers: cors })).toBe('net:/manifest.webmanifest');
    expect(await fetchEvent({ url: `${ORIGIN}/`, mode: 'navigate', headers: cors })).toBe('net:/index.html');
    expect(networkCalls).toEqual([]);
  });

  it('never touches /api/* or cross-origin requests (no respondWith, nothing cached)', async () => {
    await extendable('install');
    const before = (stores.get('pbs-b2') as FakeCache).entries.size;
    expect(await fetchEvent({ url: `${ORIGIN}/api/register-media` })).toBeNull();
    expect(await fetchEvent({ url: `${ORIGIN}/api/media/NOPE`, mode: 'navigate' })).toBeNull();
    expect(await fetchEvent({ url: 'https://vercel.com/api/blob/?pathname=x' })).toBeNull();
    expect(await fetchEvent({ url: `${ORIGIN}/assets/x-12345678.js`, method: 'POST' })).toBeNull();
    expect((stores.get('pbs-b2') as FakeCache).entries.size).toBe(before);
  });
});
