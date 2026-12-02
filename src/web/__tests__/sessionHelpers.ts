import { randomUUID } from 'node:crypto';
import type { PhotoBoothApi } from '@shared/types/api';
import type { EventInput } from '@shared/types/events';
import { createWebApi } from '../api/createWebApi';
import { createWebContext, type WebContext } from '../context';
import { openWebDb } from '../db/schema';
import { makePng } from './templateHelpers';

/** An event that can start sessions (templateId set; the desktop never checks it exists). */
export const SESSION_EVENT: EventInput = {
  name: 'XV Ana',
  eventType: 'xv',
  eventDate: null,
  clientReference: null,
  templateId: 'tpl-1',
  defaultPhotoCount: 3,
  defaultCopies: 2,
  qrEnabled: false,
  qrLink: null,
  enablePhotos: true,
  enableVideos: false,
  webUploadEnabled: false,
  videoTemplateId: null
};

type AnyResult<T> = { ok: true; data: T } | { ok: false; error: { userMessage: string } };

export function unwrap<T>(result: AnyResult<T>): T {
  if (!result.ok) throw new Error(result.error.userMessage);
  return result.data;
}

/** A tiny JPEG-looking payload, different per `seed` so a retake is visible. */
export function fakeJpeg(seed = 1): ArrayBuffer {
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, seed, seed + 1, seed + 2]).buffer;
}

/** A PNG header the web reads dimensions from (print retry). */
export function fakePng(width: number, height: number): ArrayBuffer {
  return makePng(width, height).buffer;
}

export interface WebHarness {
  ctx: WebContext;
  api: PhotoBoothApi;
  eventId: string;
}

/** Isolated database + API with one active event ready to start sessions. */
export async function webHarness(event: EventInput = SESSION_EVENT): Promise<WebHarness> {
  const ctx = await createWebContext(await openWebDb(`sessions-${randomUUID()}`));
  const api = createWebApi(() => Promise.resolve(ctx));
  const eventId = unwrap(await api.events.create(event)).id;
  return { ctx, api, eventId };
}

/** Starts a session and saves every photo; returns the session id. */
export async function captureAll(api: PhotoBoothApi, eventId: string): Promise<string> {
  const started = unwrap(await api.sessions.start(eventId));
  for (let i = 0; i < started.photoCount; i += 1) {
    unwrap(await api.sessions.savePhoto(started.session.id, i, fakeJpeg(i), 640, 480));
  }
  return started.session.id;
}

/** Composition payload (png/jpg/thumb) with distinct bytes. */
export function composition(seed = 1): [ArrayBuffer, ArrayBuffer, ArrayBuffer] {
  return [fakePng(1200 + seed, 1800), fakeJpeg(10 + seed), fakeJpeg(20 + seed)];
}

/** Every stored file path under `prefix/`. */
export async function pathsUnder(ctx: WebContext, prefix: string): Promise<string[]> {
  const keys = await ctx.db.getAllKeys('files');
  return keys.filter((key) => key.startsWith(`${prefix}/`)).sort();
}
