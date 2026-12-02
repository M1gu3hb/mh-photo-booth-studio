import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EventInput } from '@shared/types/events';
import { createWebContext, type WebContext } from '../context';
import { openWebDb } from '../db/schema';
import type * as fileStore from '../files/fileStore';
import { getBlob, writeTx } from '../files/fileStore';
import { clearRingLog, readRingLog } from '../logging/ringLog';

vi.mock('../files/fileStore', async (importOriginal) => {
  const actual = await importOriginal<typeof fileStore>();
  return { ...actual, writeTx: vi.fn(actual.writeTx) };
});

const INPUT: EventInput = {
  name: 'Boda',
  eventType: 'boda',
  eventDate: null,
  clientReference: null,
  templateId: null,
  defaultPhotoCount: 3,
  defaultCopies: 1,
  qrEnabled: true,
  qrLink: 'https://example.com/galeria',
  enablePhotos: true,
  enableVideos: false,
  webUploadEnabled: false,
  videoTemplateId: null
};

describe('WebQrService.ensureForEvent', () => {
  let ctx: WebContext;

  beforeEach(async () => {
    clearRingLog();
    ctx = await createWebContext(await openWebDb(`qr-${randomUUID()}`));
  });

  afterEach(() => {
    ctx.kv.close();
    ctx.db.close();
  });

  it('stores event_qr.png and the qr_links row', async () => {
    const event = await ctx.events.create(INPUT);
    const dataUrl = await ctx.qr.ensureForEvent(event.id);
    expect(dataUrl).toMatch(/^data:image\/png;base64,/);
    expect((await getBlob(ctx.db, `events/event_${event.id}/qr/event_qr.png`))?.type).toBe('image/png');
    expect(await ctx.db.getAllFromIndex('qrLinks', 'eventId', event.id)).toHaveLength(1);
  });

  it('still returns the QR for the print when storing it fails, and logs why', async () => {
    const event = await ctx.events.create(INPUT);
    vi.mocked(writeTx).mockImplementationOnce(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });
    const dataUrl = await ctx.qr.ensureForEvent(event.id);
    expect(dataUrl).toMatch(/^data:image\/png;base64,/);
    expect(readRingLog()).toEqual([
      expect.objectContaining({ code: 'STORAGE_FULL', userMessage: 'El almacenamiento del navegador está lleno.' })
    ]);
    expect(await getBlob(ctx.db, `events/event_${event.id}/qr/event_qr.png`)).toBeNull();
    expect(await ctx.db.getAllFromIndex('qrLinks', 'eventId', event.id)).toEqual([]);
  });
});
