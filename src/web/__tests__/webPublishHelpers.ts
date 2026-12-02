import { vi } from 'vitest';
import { mediaFolio as websiteMediaFolio } from '../../../website/lib/folio';
import { SETTING_KEYS } from '@shared/constants/settings';
import type { PhotoBoothApi } from '@shared/types/api';
import { createWebApi } from '../api/createWebApi';
import { webPublishing, type WebContext } from '../context';
import type { WebUploadWebRecord } from '../db/schema';
import { captureAll, composition, SESSION_EVENT, unwrap, webHarness } from './sessionHelpers';

/** A fake key: specs never see the real UPLOAD_API_KEY and never reach the live website. */
export const FAKE_KEY = 'fake-key-for-specs';
/** A host the fake API echoes in `page`, to prove the PWA ignores it. */
export const OTHER_HOST = 'https://otro-host.example.test';
export const EVENT_FOLIO = 'MH-7Q2K';

export interface FakeCall {
  path: string;
  init: RequestInit;
}

/**
 * In-memory stand-in for the folio website behind /api: same routes, statuses and
 * folio rule (website/lib/folio.ts). `answer[path]` overrides one route.
 */
export class FakeWebsite {
  readonly calls: FakeCall[] = [];
  readonly answer: Record<string, (() => Promise<Response>) | undefined> = {};
  onEvent: (() => Promise<void>) | null = null;

  readonly fetch = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const path = String(input);
    this.calls.push({ path, init });
    const override = this.answer[path];
    if (override) return override();
    if (path === '/api/event') {
      await this.onEvent?.();
      return json(200, { ok: true, eventFolio: EVENT_FOLIO, page: `${OTHER_HOST}/f/${EVENT_FOLIO}` });
    }
    const clientRef =
      path === '/api/upload'
        ? String((init.body as FormData).get('clientRef'))
        : (JSON.parse(String(init.body)) as { clientRef: string }).clientRef;
    const folio = websiteMediaFolio(EVENT_FOLIO, clientRef);
    return json(200, { ok: true, folio, eventFolio: EVENT_FOLIO, url: `https://blob.example.test/${folio}.jpg`, page: `${OTHER_HOST}/f/${folio}` });
  });

  paths(): string[] {
    return this.calls.map((call) => call.path);
  }
}

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

export interface PublishHarness {
  ctx: WebContext;
  api: PhotoBoothApi;
  eventId: string;
  site: FakeWebsite;
  setOnline(value: boolean): void;
  /** Moves the queue's clock forward (backoff and leases). */
  advance(ms: number): void;
  rows(): Promise<WebUploadWebRecord[]>;
  /** A completed browser session with a final (jpg of `jpgBytes` bytes). */
  completedSession(jpgBytes?: number): Promise<string>;
}

export async function publishHarness(webUploadEnabled = true): Promise<PublishHarness> {
  const base = await webHarness({ ...SESSION_EVENT, webUploadEnabled });
  base.ctx.kv.set(SETTING_KEYS.webApiKey, FAKE_KEY);
  await base.ctx.kv.flush();
  const site = new FakeWebsite();
  let online = true;
  // Real time plus an offset, never behind it: row timestamps (updatedAt) come from Date.
  let offsetMs = 0;
  const deps = {
    fetch: site.fetch as unknown as typeof fetch,
    isOnline: () => online,
    qr: async (url: string) => `qr:${url}`,
    now: () => Date.now() + offsetMs
  };
  const ctx: WebContext = { ...base.ctx, ...webPublishing(base.ctx.db, base.ctx.kv, deps) };
  const api = createWebApi(() => Promise.resolve(ctx));
  return {
    ctx,
    api,
    eventId: base.eventId,
    site,
    setOnline: (value) => {
      online = value;
    },
    advance: (ms) => {
      offsetMs += ms;
    },
    rows: () => ctx.db.getAll('webUploads'),
    completedSession: async (jpgBytes) => {
      const sessionId = await captureAll(api, base.eventId);
      const [png, jpg, thumb] = composition();
      const final = jpgBytes ? new Uint8Array(jpgBytes).buffer : jpg;
      unwrap(await api.sessions.saveComposition(sessionId, png, final, thumb, 1200, 1800, 'strip'));
      return sessionId;
    }
  };
}
