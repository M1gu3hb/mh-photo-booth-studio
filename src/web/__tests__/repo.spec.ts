import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '@shared/errors/appError';
import type { EventRecord } from '@shared/types/entities';
import { byField, orderedIds, Repo } from '../db/repo';
import { openWebDb, type WebDb } from '../db/schema';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function eventInput(over: Partial<EventRecord> = {}): Omit<EventRecord, 'id' | 'createdAt' | 'updatedAt'> {
  return {
    name: 'XV Ana',
    eventType: 'xv',
    eventDate: null,
    clientReference: null,
    templateId: null,
    defaultPhotoCount: 3,
    defaultCopies: 1,
    qrEnabled: 0,
    qrLink: null,
    status: 'active',
    enablePhotos: 1,
    enableVideos: 0,
    webUploadEnabled: 0,
    webEventFolio: null,
    videoTemplateId: null,
    ...over
  };
}

describe('Repo (generic IndexedDB repository)', () => {
  let db: WebDb;
  let events: Repo<'events'>;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-05T15:00:00.000Z'));
    db = await openWebDb(`repo-${randomUUID()}`);
    events = new Repo(db, 'events', { module: 'event', notFoundMessage: 'El evento ya no existe.' });
  });

  afterEach(() => {
    db.close();
    vi.useRealTimers();
  });

  it('create mints a random UUID and equal ISO createdAt/updatedAt', async () => {
    const created = await events.create(eventInput());
    expect(created.id).toMatch(UUID);
    expect(created.createdAt).toBe('2026-12-05T15:00:00.000Z');
    expect(created.updatedAt).toBe(created.createdAt);
    expect(await events.get(created.id)).toEqual(created);
  });

  it('create keeps a given id and adds no field beyond the entity shape', async () => {
    const created = await events.create({ ...eventInput(), id: 'fixed-id' });
    expect(created.id).toBe('fixed-id');
    expect(Object.keys(created).sort()).toEqual(
      [...Object.keys(eventInput()), 'id', 'createdAt', 'updatedAt'].sort()
    );
  });

  it('stores without updatedAt or without timestamps follow the desktop tables', async () => {
    const photos = new Repo(db, 'sessionPhotos', { timestamps: 'created' });
    const photo = await photos.create({
      sessionId: 's1',
      photoIndex: 0,
      originalPath: 'events/event_e/originals/session_s1/photo_01.jpg',
      processedPath: null,
      widthPx: null,
      heightPx: null
    });
    expect(photo.createdAt).toBe('2026-12-05T15:00:00.000Z');
    expect('updatedAt' in photo).toBe(false);

    const slots = new Repo(db, 'printTemplateSlots', { timestamps: 'none' });
    const slot = await slots.create({ printTemplateId: 'p', x: 0, y: 0, width: 1, height: 1, rotation: 0, zIndex: 0 });
    expect('createdAt' in slot).toBe(false);
    expect('updatedAt' in slot).toBe(false);
  });

  it('get returns null and require throws a Spanish AppError when missing', async () => {
    expect(await events.get('nope')).toBeNull();
    const error = await events.require('nope').catch((err: unknown) => err);
    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ code: 'NOT_FOUND', userMessage: 'El evento ya no existe.', module: 'event' });
  });

  it('require falls back to a generic Spanish message', async () => {
    const generic = new Repo(db, 'templates');
    await expect(generic.require('x')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      userMessage: 'No se encontró el registro.',
      module: 'database'
    });
  });

  it('update merges the patch, keeps createdAt and bumps updatedAt', async () => {
    const created = await events.create(eventInput());
    vi.setSystemTime(new Date('2026-12-05T16:00:00.000Z'));
    const updated = await events.update(created.id, { name: 'Boda', status: 'archived' });
    expect(updated).toEqual({ ...created, name: 'Boda', status: 'archived', updatedAt: '2026-12-05T16:00:00.000Z' });
    expect(await events.get(created.id)).toEqual(updated);
  });

  it('update ignores undefined values like BaseRepository.stripUndefined', async () => {
    const created = await events.create(eventInput({ templateId: 't1' }));
    const updated = await events.update(created.id, { templateId: undefined, name: 'Otro' });
    expect(updated.templateId).toBe('t1');
    expect(updated.name).toBe('Otro');
  });

  it('update of a missing record throws the not-found AppError', async () => {
    await expect(events.update('nope', { name: 'x' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('delete removes the record', async () => {
    const created = await events.create(eventInput());
    await events.delete(created.id);
    expect(await events.get(created.id)).toBeNull();
  });

  it('listByIndex filters by key and orders with the comparator', async () => {
    const a = await events.create(eventInput({ name: 'A' }));
    vi.setSystemTime(new Date('2026-12-05T15:01:00.000Z'));
    const b = await events.create(eventInput({ name: 'B' }));
    await events.create(eventInput({ name: 'C', status: 'archived' }));
    const active = await events.listByIndex('status', 'active', byField('updatedAt', 'desc'));
    expect(active.map((e) => e.id)).toEqual([b.id, a.id]);
    const asc = await events.listByIndex('status', 'active', byField('updatedAt', 'asc'));
    expect(asc.map((e) => e.id)).toEqual([a.id, b.id]);
  });

  it('list returns every record, optionally sorted', async () => {
    await events.create(eventInput({ name: 'B' }));
    await events.create(eventInput({ name: 'A' }));
    expect((await events.list(byField('name', 'asc'))).map((e) => e.name)).toEqual(['A', 'B']);
  });

  it('count counts everything or one index key', async () => {
    await events.create(eventInput());
    await events.create(eventInput({ status: 'archived' }));
    expect(await events.count()).toBe(2);
    expect(await events.count('status', 'archived')).toBe(1);
  });

  it('newRecord builds the stored record synchronously for multi-store transactions', () => {
    const record = events.newRecord(eventInput());
    expect(record.id).toMatch(UUID);
    expect(record.createdAt).toBe('2026-12-05T15:00:00.000Z');
  });
});

describe('orderedIds', () => {
  it('returns random UUIDs already in ascending order, so key order equals insertion order', () => {
    const ids = orderedIds(50);
    expect(ids).toHaveLength(50);
    expect(new Set(ids).size).toBe(50);
    for (const id of ids) expect(id).toMatch(UUID);
    expect([...ids].sort()).toEqual(ids);
  });
});

describe('byField', () => {
  it('compares like SQLite BINARY collation (code units, not locale)', () => {
    const rows = [{ k: 'b' }, { k: 'B' }, { k: 'a' }];
    expect([...rows].sort(byField('k', 'asc')).map((r) => r.k)).toEqual(['B', 'a', 'b']);
  });

  it('is stable for ties', () => {
    const rows = [
      { k: 1, n: 'first' },
      { k: 1, n: 'second' },
      { k: 0, n: 'zero' }
    ];
    expect([...rows].sort(byField('k', 'asc')).map((r) => r.n)).toEqual(['zero', 'first', 'second']);
  });
});
