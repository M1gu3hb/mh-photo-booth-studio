import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { EventRecord } from '@shared/types/entities';
import type { EventInput } from '@shared/types/events';
import { createWebContext, type WebContext } from '../context';
import { openWebDb } from '../db/schema';
import { getBlob } from '../files/fileStore';

const INPUT: EventInput = {
  name: 'XV Ana',
  eventType: 'xv',
  eventDate: '2026-12-05',
  clientReference: null,
  templateId: null,
  defaultPhotoCount: 3,
  defaultCopies: 1,
  qrEnabled: false,
  qrLink: null,
  enablePhotos: true,
  enableVideos: false,
  webUploadEnabled: true,
  videoTemplateId: null
};

async function storedJson(ctx: WebContext, id: string): Promise<EventRecord | null> {
  const blob = await getBlob(ctx.db, `events/event_${id}/event.json`);
  return blob ? (JSON.parse(await blob.text()) as EventRecord) : null;
}

describe('WebEventsService.update (read-merge-write in one transaction)', () => {
  let ctx: WebContext;

  beforeEach(async () => {
    ctx = await createWebContext(await openWebDb(`events-${randomUUID()}`));
  });

  afterEach(() => {
    ctx.kv.close();
    ctx.db.close();
  });

  it('a concurrent archive is never undone by an edit', async () => {
    const event = await ctx.events.create(INPUT);
    const [, archived] = await Promise.all([
      ctx.events.update(event.id, { ...INPUT, name: 'XV Ana (editado)' }),
      ctx.events.archive(event.id)
    ]);
    expect(archived.status).toBe('archived');
    const row = await ctx.events.repo.get(event.id);
    expect(row).toMatchObject({ status: 'archived', name: 'XV Ana (editado)' });
    expect(await ctx.events.list()).toEqual([]);
  });

  it('keeps a folio written while the edit was in flight (fields outside EventInput)', async () => {
    const event = await ctx.events.create(INPUT);
    await Promise.all([
      ctx.events.repo.update(event.id, { webEventFolio: 'EVT-1234' }),
      ctx.events.update(event.id, { ...INPUT, defaultCopies: 2 })
    ]);
    expect(await ctx.events.repo.get(event.id)).toMatchObject({ webEventFolio: 'EVT-1234', defaultCopies: 2 });

    await Promise.all([
      ctx.events.update(event.id, { ...INPUT, defaultCopies: 3 }),
      ctx.events.repo.update(event.id, { webEventFolio: 'EVT-5678' })
    ]);
    const row = await ctx.events.repo.get(event.id);
    expect(row).toMatchObject({ webEventFolio: 'EVT-5678', defaultCopies: 3, createdAt: event.createdAt });
  });

  it('rewrites event.json with the merged record in the same commit', async () => {
    const event = await ctx.events.create(INPUT);
    const updated = await ctx.events.update(event.id, { ...INPUT, name: 'XV Ana y Luis' });
    expect(await storedJson(ctx, event.id)).toEqual(updated);
  });

  it('a missing event writes nothing and keeps the desktop message', async () => {
    await expect(ctx.events.update('no-existe', INPUT)).rejects.toMatchObject({
      code: 'INVALID_EVENT',
      userMessage: 'El evento ya no existe.'
    });
    expect(await ctx.events.repo.get('no-existe')).toBeNull();
    expect(await storedJson(ctx, 'no-existe')).toBeNull();
  });
});
