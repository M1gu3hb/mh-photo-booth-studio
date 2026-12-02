import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWebContext, type WebContext } from '../context';
import { KvSettings } from '../db/kvSettings';
import { openWebDb, type WebDb } from '../db/schema';
import type { EventInput } from '@shared/types/events';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const ACTIVE = 'active_event_id';

const INPUT: EventInput = {
  name: 'Graduación',
  eventType: 'graduacion',
  eventDate: null,
  clientReference: null,
  templateId: null,
  defaultPhotoCount: 3,
  defaultCopies: 1,
  qrEnabled: false,
  qrLink: null,
  enablePhotos: true,
  enableVideos: false,
  webUploadEnabled: false,
  videoTemplateId: null
};

describe('KvSettings across windows (one database, one KvSettings per window)', () => {
  let db: WebDb;
  const opened: KvSettings[] = [];
  const open = async (): Promise<KvSettings> => {
    const kv = await KvSettings.load(db);
    opened.push(kv);
    return kv;
  };

  beforeEach(async () => {
    db = await openWebDb(`kv-${randomUUID()}`);
  });

  afterEach(() => {
    for (const kv of opened.splice(0)) kv.close();
    db.close();
  });

  it('a committed set in one window is seen by get() in the other', async () => {
    const operator = await open();
    const publicScreen = await open();
    operator.set(ACTIVE, 'event-2');
    operator.set('venue_name', 'Jardines');
    await operator.flush();
    await vi.waitFor(() => {
      expect(publicScreen.get(ACTIVE)).toBe('event-2');
      expect(publicScreen.getAll()).toMatchObject({ venue_name: 'Jardines' });
    });
  });

  it('does not cross into another database', async () => {
    const other = await openWebDb(`kv-other-${randomUUID()}`);
    const elsewhere = await KvSettings.load(other);
    const here = await open();
    here.set(ACTIVE, 'event-9');
    await here.flush();
    await new Promise((done) => setTimeout(done, 30));
    expect(elsewhere.get(ACTIVE)).toBeNull();
    elsewhere.close();
    other.close();
  });

  it('refresh() picks up writes it was never told about', async () => {
    const kv = await open();
    await db.put('settings', { key: ACTIVE, value: 'event-7', updatedAt: new Date().toISOString() });
    expect(kv.get(ACTIVE)).toBeNull();
    await kv.refresh();
    expect(kv.get(ACTIVE)).toBe('event-7');
  });

  it('refresh() never overwrites a newer local set with what it read', async () => {
    const kv = await open();
    await db.put('settings', { key: ACTIVE, value: 'stale', updatedAt: new Date().toISOString() });
    const refreshing = kv.refresh();
    kv.set(ACTIVE, 'fresh');
    await refreshing;
    await kv.flush();
    expect(kv.get(ACTIVE)).toBe('fresh');
    expect((await db.get('settings', ACTIVE))?.value).toBe('fresh');
  });

  it('the active event set in the operator window is the public window active event', async () => {
    const operator: WebContext = await createWebContext(db);
    const publicScreen: WebContext = await createWebContext(db);
    opened.push(operator.kv, publicScreen.kv);
    const created = await operator.events.create(INPUT);
    await operator.kv.flush();
    await vi.waitFor(async () => expect((await publicScreen.events.getActive())?.id).toBe(created.id));
  });
});

describe('KvSettings stands in for SettingsRepository', () => {
  it('has every repository method the desktop SettingsService calls', () => {
    const source = readFileSync(resolve(REPO, 'src/main/services/settings/SettingsService.ts'), 'utf8');
    const used = [...new Set([...source.matchAll(/this\.repo\.(\w+)/g)].map((match) => match[1]))];
    expect(used.length).toBeGreaterThan(0);
    for (const method of used) {
      expect(typeof (KvSettings.prototype as unknown as Record<string, unknown>)[method], method).toBe('function');
    }
  });
});
