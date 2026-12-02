import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { toAppError } from '@shared/errors/appError';
import type { TemplateSavePayload } from '@shared/types/templates';
import { openNodeSqlite } from '../../../test/helpers/nodeSqlite';
import { runMigrations } from '../../main/services/database/migrate';
import { createRepositories } from '../../main/services/database/repositories';
import type { Db } from '../../main/services/database/types';
import { StorageService } from '../../main/services/storage/StorageService';
import { TemplateService } from '../../main/services/templates/TemplateService';
import { templatesApi } from '../api/templates';
import { createWebContext, type WebContext } from '../context';
import { openWebDb } from '../db/schema';
import { getBlob } from '../files/fileStore';
import { makePng, slot, SLOTS, slotView } from './templateHelpers';

const message = (promise: Promise<unknown>): Promise<string> =>
  promise.then(
    () => 'ok',
    (err: unknown) => {
      const payload = toAppError(err);
      return `${payload.code}|${payload.userMessage}|${payload.action}`;
    }
  );

const INVALID_PAYLOADS: Array<[string, TemplateSavePayload]> = [
  ['no name', { name: '  ', formatLabel: null, slots: SLOTS }],
  ['one photo slot', { name: 'T', formatLabel: null, slots: [slot({ slotKey: 'photo_1' })] }],
  ['duplicate keys', { name: 'T', formatLabel: null, slots: [slot({ slotKey: 'p' }), slot({ slotKey: 'p', y: 500 })] }],
  [
    'outside the canvas and zero size',
    { name: 'T', formatLabel: null, slots: [slot({ slotKey: 'a', x: 1000 }), slot({ slotKey: 'b', width: 0 })] }
  ],
  ['blank key', { name: 'T', formatLabel: null, slots: [slot({ slotKey: '' }), slot({ slotKey: 'b' })] }]
];

describe('templates: desktop TemplateService parity and web behaviour', () => {
  let dir: string;
  let sqlite: Db;
  let desktop: TemplateService;
  let web: WebContext;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'pbs-tpl-web-'));
    sqlite = openNodeSqlite();
    runMigrations(sqlite);
    const storage = new StorageService(dir);
    storage.ensureStructure();
    desktop = new TemplateService(createRepositories(sqlite), storage, sqlite);
    web = await createWebContext(await openWebDb(`tpl-${randomUUID()}`));
  });

  afterEach(() => {
    web.db.close();
    sqlite.close();
    rmSync(dir, { recursive: true, force: true });
  });

  async function both(fileName = 'Marco Boda.PNG', png = makePng(1200, 1800)) {
    const src = join(dir, fileName);
    writeFileSync(src, png);
    return {
      d: await desktop.createFromImage(src),
      w: await web.templates.createFromFile(new Blob([png]), fileName)
    };
  }

  it('creates the same draft from a picked image (name, size, path layout, no slots)', async () => {
    const { d, w } = await both();
    const { id: _d, baseImagePath: dPath, createdAt: _dc, updatedAt: _du, ...dRest } = d;
    const { id: _w, baseImagePath: wPath, createdAt: _wc, updatedAt: _wu, ...wRest } = w;
    expect(wRest).toEqual(dRest);
    expect(wRest).toMatchObject({ name: 'Marco Boda', widthPx: 1200, heightPx: 1800 });
    expect(wPath).toBe(`templates/template_${w.id}/template.png`);
    expect(dPath).toBe(`templates/template_${d.id}/template.png`);
    expect((await getBlob(web.db, wPath as string))?.type).toBe('image/png');
    expect((await web.templates.getWithSlots(w.id)).slots).toEqual([]);
    expect(await getBlob(web.db, `templates/template_${w.id}/template.json`)).toBeNull();
  });

  it('rejects unsupported formats and unreadable images with the desktop messages', async () => {
    writeFileSync(join(dir, 'logo.gif'), makePng(10, 10));
    expect(await message(web.templates.createFromFile(new Blob([makePng(10, 10)]), 'logo.gif'))).toBe(
      await message(desktop.createFromImage(join(dir, 'logo.gif')))
    );
    writeFileSync(join(dir, 'vacia.png'), makePng(0, 0));
    expect(await message(web.templates.createFromFile(new Blob([makePng(0, 0)]), 'vacia.png'))).toBe(
      await message(desktop.createFromImage(join(dir, 'vacia.png')))
    );
  });

  it('stores .jpeg as template.jpg like the desktop', async () => {
    const { d, w } = await both('foto.jpeg', makePng(100, 100));
    expect(d.baseImagePath?.endsWith('/template.jpg')).toBe(true);
    expect(w.baseImagePath?.endsWith('/template.jpg')).toBe(true);
  });

  it.each(INVALID_PAYLOADS)('validate and save report %s exactly like the desktop', async (_label, payload) => {
    const { d, w } = await both();
    expect(await web.templates.validate(w.id, payload)).toEqual(desktop.validate(d.id, payload));
    expect(await message(web.templates.save(w.id, payload))).toBe(await message(desktop.save(d.id, payload)));
  });

  it('missing templates fail like the desktop', async () => {
    const payload = { name: 'T', formatLabel: null, slots: SLOTS };
    expect(await web.templates.validate('nope', payload)).toEqual(desktop.validate('nope', payload));
    expect(await message(web.templates.save('nope', payload))).toBe(await message(desktop.save('nope', payload)));
    expect(await message(web.templates.delete('nope'))).toBe(await message(desktop.delete('nope')));
    expect(await message(web.templates.getWithSlots('nope'))).toBe(
      await message(Promise.resolve().then(() => desktop.getWithSlots('nope')))
    );
    expect(await message(web.templates.getImageUrl('nope'))).toBe(
      await message(Promise.resolve().then(() => desktop.getImageDataUrl('nope')))
    );
  });

  it('save stores the same slots in the same order and the same template.json', async () => {
    const { d, w } = await both();
    const payload = { name: ' Marco Boda ', formatLabel: '4x6', slots: SLOTS };
    const dSaved = await desktop.save(d.id, payload);
    const wSaved = await web.templates.save(w.id, payload);
    expect(slotView(wSaved.slots)).toEqual(slotView(dSaved.slots));
    expect(slotView((await web.templates.getWithSlots(w.id)).slots)).toEqual(slotView(dSaved.slots));
    expect(wSaved.template.name).toBe('Marco Boda');
    expect(wSaved.template.formatLabel).toBe('4x6');

    const normalize = (text: string, id: string, slotIds: string[]) =>
      slotIds.reduce((acc, slotId, i) => acc.split(slotId).join(`slot${i}`), text.split(id).join('ID'));
    const dJson = readFileSync(join(dir, 'templates', `template_${d.id}`, 'template.json'), 'utf8');
    const wJson = (await (await getBlob(web.db, `templates/template_${w.id}/template.json`))?.text()) as string;
    expect(normalize(wJson, w.id, wSaved.slots.map((s) => s.id))).toBe(
      normalize(dJson, d.id, dSaved.slots.map((s) => s.id))
    );
  });

  it('a second save replaces the slots', async () => {
    const { w } = await both();
    await web.templates.save(w.id, { name: 'T', formatLabel: null, slots: SLOTS });
    await web.templates.save(w.id, { name: 'T', formatLabel: null, slots: SLOTS.slice(0, 2) });
    expect((await web.templates.getWithSlots(w.id)).slots).toHaveLength(2);
    expect(await web.db.count('templateSlots')).toBe(2);
  });

  it('duplicate copies the image, the slots and names it "(copia)"', async () => {
    const { w } = await both();
    await web.templates.save(w.id, { name: 'Marco', formatLabel: null, slots: SLOTS });
    const copy = await web.templates.duplicate(w.id);
    expect(copy.name).toBe('Marco (copia)');
    expect(slotView((await web.templates.getWithSlots(copy.id)).slots)).toEqual(
      slotView((await web.templates.getWithSlots(w.id)).slots)
    );
    expect(await getBlob(web.db, `templates/template_${copy.id}/template.png`)).not.toBeNull();
  });

  it('delete unassigns events like the desktop (updatedAt untouched) and removes the files', async () => {
    const { w } = await both();
    await web.templates.save(w.id, { name: 'T', formatLabel: null, slots: SLOTS });
    const event = await web.events.create({
      name: 'Boda',
      eventType: 'boda',
      eventDate: null,
      clientReference: null,
      templateId: w.id,
      defaultPhotoCount: 3,
      defaultCopies: 1,
      qrEnabled: false,
      qrLink: null,
      enablePhotos: true,
      enableVideos: false,
      webUploadEnabled: false,
      videoTemplateId: null
    });
    expect(await web.templates.delete(w.id)).toEqual({ affectedEvents: 1 });
    const after = await web.db.get('events', event.id);
    expect(after).toEqual({ ...event, templateId: null });
    expect(await web.db.count('templateSlots')).toBe(0);
    expect(await getBlob(web.db, `templates/template_${w.id}/template.png`)).toBeNull();
    expect(await web.templates.list()).toEqual([]);
  });

  it('getImage returns a cached object URL', async () => {
    const { w } = await both();
    const url = await web.templates.getImageUrl(w.id);
    expect(url).toMatch(/^blob:/);
    expect(await web.templates.getImageUrl(w.id)).toBe(url);
  });

  it('the API checks ids and payloads like templates.handlers', async () => {
    const api = templatesApi(() => Promise.resolve(web));
    const missingId = await api.get('' as string);
    expect(missingId.ok || missingId.error.userMessage).toBe('Falta el identificador de la plantilla.');
    const { w } = await both();
    const garbage = await api.save(w.id, null as never);
    expect(garbage.ok || garbage.error.userMessage).toBe('La plantilla está incompleta.');
    const listed = await api.list();
    expect(listed.ok && listed.data.map((t) => t.id)).toEqual([w.id]);
  });
});
