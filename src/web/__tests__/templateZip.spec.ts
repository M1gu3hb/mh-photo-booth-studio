import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toAppError } from '@shared/errors/appError';
import { openNodeSqlite } from '../../../test/helpers/nodeSqlite';
import { runMigrations } from '../../main/services/database/migrate';
import { createRepositories } from '../../main/services/database/repositories';
import type { Db } from '../../main/services/database/types';
import { StorageService } from '../../main/services/storage/StorageService';
import { TemplateService } from '../../main/services/templates/TemplateService';
import { createWebContext, type WebContext } from '../context';
import { openWebDb } from '../db/schema';
import { getBlob } from '../files/fileStore';
import { clearRingLog, readRingLog } from '../logging/ringLog';
import {
  buildTemplateZip,
  exportFileName,
  importTemplateZip,
  importTemplateZips,
  MAX_ZIP_BYTES,
  parseTemplateZip,
  unzipTemplate
} from '../zip/templateZip';
import { makePng, SLOTS, slotView } from './templateHelpers';

describe('template zip interop (desktop TemplateService <-> web)', () => {
  let dir: string;
  let sqlite: Db;
  let desktop: TemplateService;
  let web: WebContext;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'pbs-tplzip-'));
    sqlite = openNodeSqlite();
    runMigrations(sqlite);
    const storage = new StorageService(dir);
    storage.ensureStructure();
    desktop = new TemplateService(createRepositories(sqlite), storage, sqlite);
    web = await createWebContext(await openWebDb(`tplzip-${randomUUID()}`));
  });

  afterEach(() => {
    web.db.close();
    sqlite.close();
    rmSync(dir, { recursive: true, force: true });
  });

  async function desktopTemplate(): Promise<string> {
    const src = join(dir, 'Marco Boda.png');
    writeFileSync(src, makePng(1200, 1800));
    const created = await desktop.createFromImage(src);
    await desktop.save(created.id, { name: 'Marco Boda', formatLabel: '4x6', slots: SLOTS });
    return created.id;
  }

  async function webTemplate(): Promise<string> {
    const created = await web.templates.createFromFile(new Blob([makePng(1200, 1800)]), 'Marco Web.png');
    await web.templates.save(created.id, { name: 'Marco Web', formatLabel: '2x6', slots: SLOTS });
    return created.id;
  }

  const desktopImportMessage = async (zip: Uint8Array): Promise<string> => {
    const path = join(dir, `${randomUUID()}.zip`);
    writeFileSync(path, zip);
    return desktop.importTemplate(path).then(
      () => 'ok',
      (err: unknown) => toAppError(err).userMessage
    );
  };
  const webImportMessage = (zip: Uint8Array): Promise<string> =>
    importTemplateZip(web.templates, zip).then(
      () => 'ok',
      (err: unknown) => toAppError(err).userMessage
    );

  it('a zip from the real desktop exportTemplate imports into the web with identical slots and keeps its id', async () => {
    const id = await desktopTemplate();
    const zipPath = join(dir, 'template_export_Marco_Boda.zip');
    await desktop.exportTemplate(id, zipPath);

    const imported = await importTemplateZip(web.templates, new Uint8Array(readFileSync(zipPath)));
    expect(imported.id).toBe(id);
    const original = desktop.getWithSlots(id);
    const copy = await web.templates.getWithSlots(id);
    expect(slotView(copy.slots)).toEqual(slotView(original.slots));
    expect(copy.template).toMatchObject({
      name: 'Marco Boda',
      widthPx: 1200,
      heightPx: 1800,
      formatLabel: '4x6',
      type: 'image_slots',
      baseImagePath: `templates/template_${id}/template.png`,
      isArchived: 0
    });
    const image = await getBlob(web.db, `templates/template_${id}/template.png`);
    expect([...new Uint8Array(await (image as Blob).arrayBuffer())]).toEqual([...makePng(1200, 1800)]);
    // template.json has the desktop format; slot ids are new on import (as on desktop).
    const withoutSlotIds = (text: string) => {
      const parsed = JSON.parse(text) as { slots: Array<{ id?: string }> };
      return { ...parsed, slots: parsed.slots.map(({ id: _id, ...rest }) => rest) };
    };
    const webJson = (await (await getBlob(web.db, `templates/template_${id}/template.json`))?.text()) as string;
    const desktopJson = readFileSync(join(dir, 'templates', `template_${id}`, 'template.json'), 'utf8');
    expect(withoutSlotIds(webJson)).toEqual(withoutSlotIds(desktopJson));
    expect(Object.keys(JSON.parse(webJson))).toEqual(Object.keys(JSON.parse(desktopJson)));
  });

  it('a web export imports through the desktop TemplateService.importTemplate', async () => {
    const id = await webTemplate();
    const zip = buildTemplateZip(await web.templates.exportParts(id));
    const zipPath = join(dir, exportFileName('Marco Web'));
    writeFileSync(zipPath, zip);

    const imported = await desktop.importTemplate(zipPath);
    const original = await web.templates.getWithSlots(id);
    const copy = desktop.getWithSlots(imported.id);
    expect(slotView(copy.slots)).toEqual(slotView(original.slots));
    expect(copy.template).toMatchObject({ name: 'Marco Web', widthPx: 1200, heightPx: 1800, formatLabel: '2x6' });
    const desktopImage = readFileSync(join(dir, copy.template.baseImagePath as string));
    expect([...desktopImage]).toEqual([...makePng(1200, 1800)]);
  });

  it('a second import of the same zip gets a new id (the json id is taken)', async () => {
    const id = await webTemplate();
    const zip = buildTemplateZip(await web.templates.exportParts(id));
    const again = await importTemplateZip(web.templates, zip);
    expect(again.id).not.toBe(id);
    expect(slotView((await web.templates.getWithSlots(again.id)).slots)).toEqual(
      slotView((await web.templates.getWithSlots(id)).slots)
    );
  });

  it('invalid zips fail with the desktop messages', async () => {
    const json = strToU8(JSON.stringify({ name: 'X', slots: [] }));
    const png = makePng(10, 10);
    const cases: Uint8Array[] = [
      zipSync({ 'template.png': png }),
      zipSync({ 'template.json': json }),
      zipSync({ 'template.json': json, 'template.gif': png }),
      zipSync({ 'template.json': json, 'template.png': makePng(0, 0) })
    ];
    for (const zip of cases) {
      expect(await webImportMessage(zip)).toBe(await desktopImportMessage(zip));
    }
    expect(await webImportMessage(cases[0])).toBe('El archivo no es una plantilla válida.');
    expect(await webImportMessage(cases[3])).toBe('La plantilla importada no tiene dimensiones.');
  });

  it('corrupt zips, broken json and unreadable images get friendly messages (desktop says "inesperado")', async () => {
    const garbageImage = zipSync({ 'template.json': strToU8('{"slots":[]}'), 'template.png': new Uint8Array([1, 2, 3]) });
    expect(await desktopImportMessage(garbageImage)).toBe('Ocurrió un error inesperado.');
    expect(await webImportMessage(garbageImage)).toBe('La plantilla importada no tiene dimensiones.');
    expect(await webImportMessage(new Uint8Array([1, 2, 3, 4]))).toBe('El archivo no es una plantilla válida.');
    const brokenJson = zipSync({ 'template.json': strToU8('{nope'), 'template.png': makePng(5, 5) });
    expect(await webImportMessage(brokenJson)).toBe('El archivo no es una plantilla válida.');
  });

  it('falls back to the image header size and ignores a path-unsafe id', () => {
    const zip = zipSync({
      'template.json': strToU8(JSON.stringify({ id: '../../events/x', slots: [{ key: 'a', fit: 'weird' }] })),
      'template.JPG': makePng(640, 480)
    });
    const parsed = parseTemplateZip(zip);
    expect(parsed).toMatchObject({ id: null, widthPx: 640, heightPx: 480, ext: '.jpg', name: 'Plantilla importada' });
    expect(parsed.slots[0]).toMatchObject({ slotType: 'photo', slotKey: 'a', fitMode: 'cover', x: 0 });
  });

  it('multi-select import keeps the valid zips; a partial failure is ok (the list reloads) and logged', async () => {
    clearRingLog();
    const id = await webTemplate();
    const good = new Blob([buildTemplateZip(await web.templates.exportParts(id))]);
    const bad = new Blob([new Uint8Array([0, 1, 2])]);
    expect((await importTemplateZips(web.templates, [good]))?.name).toBe('Marco Web');
    await expect(importTemplateZips(web.templates, [bad, bad])).rejects.toMatchObject({
      userMessage: 'El archivo no es una plantilla válida.'
    });
    expect((await importTemplateZips(web.templates, [good, bad, good]))?.name).toBe('Marco Web');
    expect(readRingLog()).toEqual([
      expect.objectContaining({
        code: 'TEMPLATE_IMPORT_PARTIAL',
        module: 'template',
        userMessage: 'Se importaron 2 de 3 plantillas. El archivo no es una plantilla válida.'
      })
    ]);
    expect((await web.templates.list()).length).toBe(1 + 1 + 2);
  });

  it('rejects an oversized file before reading it into memory', async () => {
    const arrayBuffer = vi.fn(() => Promise.resolve(new ArrayBuffer(0)));
    const huge = { size: MAX_ZIP_BYTES + 1, arrayBuffer } as unknown as Blob;
    await expect(importTemplateZips(web.templates, [huge])).rejects.toMatchObject({
      userMessage: 'El archivo no es una plantilla válida.'
    });
    expect(arrayBuffer).not.toHaveBeenCalled();
  });

  it('inflates only the first template.json and the first image', () => {
    const entries: Record<string, Uint8Array> = {};
    for (let i = 0; i < 10; i += 1) {
      entries[`copia${i}/template.json`] = strToU8(JSON.stringify({ name: `Copia ${i}`, slots: [] }));
      entries[`copia${i}/template.png`] = makePng(20 + i, 30 + i);
    }
    const zip = zipSync(entries);
    expect(Object.keys(unzipTemplate(zip))).toEqual(['copia0/template.json', 'copia0/template.png']);
    expect(parseTemplateZip(zip)).toMatchObject({ name: 'Copia 0' });
  });

  it('names the export like the desktop save dialog', () => {
    expect(exportFileName('Boda Pérez 4x6')).toBe('template_export_Boda_P_rez_4x6.zip');
    expect(exportFileName('***')).toBe('template_export__.zip');
    expect(exportFileName('')).toBe('template_export_plantilla.zip');
  });
});
