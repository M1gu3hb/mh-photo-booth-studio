import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import { strToU8, unzipSync, Unzip, UnzipInflate, zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openNodeSqlite } from '../../../test/helpers/nodeSqlite';
import { BackupService } from '../../main/services/backup/BackupService';
import { LATEST_SCHEMA_VERSION, runMigrations } from '../../main/services/database/migrate';
import { createRepositories, type Repositories } from '../../main/services/database/repositories';
import type { Db } from '../../main/services/database/types';
import { StorageService } from '../../main/services/storage/StorageService';
import { toAppError } from '@shared/errors/appError';
import type { WebContext } from '../context';
import { getBlob } from '../files/fileStore';
import { importEventZip, isSafeEntryName } from '../zip/eventImport';
import { EVENT_SCHEMA_VERSION } from '../zip/eventZip';
import { StreamingZip, memorySink } from '../zip/zipWriter';
import { readZipDirectory, readZipEntry } from '../zip/zipReader';
import { desktopCounts, desktopEvent, patchCentralField, patchCentralSize, webCounts, webExportBytes } from './eventZipHelpers';
import { captureAll, composition, SESSION_EVENT, unwrap, webHarness } from './sessionHelpers';

const message = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (err: unknown) => toAppError(err).userMessage
  );
const fileOf = (bytes: Uint8Array): File => new File([bytes as Uint8Array<ArrayBuffer>], 'evento.zip', { type: 'application/zip' });

describe('event zip interop (desktop BackupService <-> web)', () => {
  let dir: string;
  let sqlite: Db;
  let repos: Repositories;
  let desktop: BackupService;
  let web: WebContext;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'pbs-eventzip-'));
    sqlite = openNodeSqlite();
    runMigrations(sqlite);
    repos = createRepositories(sqlite);
    const storage = new StorageService(dir);
    storage.ensureStructure();
    desktop = new BackupService(repos, storage);
    ({ ctx: web } = await webHarness({ ...SESSION_EVENT, webUploadEnabled: true }));
  });

  afterEach(() => {
    web.db.close();
    sqlite.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('pins the manifest schemaVersion literal to the desktop LATEST_SCHEMA_VERSION', () => {
    expect(EVENT_SCHEMA_VERSION).toBe(LATEST_SCHEMA_VERSION);
  });

  it('a desktop export imports into the web with equal counts, the folio kept and origin "import"', async () => {
    const { event, sessionIds } = desktopEvent(repos, dir, 2, 'MH-7Q2K');
    const zipPath = join(dir, 'event_export.zip');
    desktop.exportEvent(event.id, zipPath);

    const imported = await importEventZip(web.db, fileOf(new Uint8Array(readFileSync(zipPath))));
    expect(imported).toMatchObject({ name: 'Boda Demo (importado)', webEventFolio: 'MH-7Q2K', templateId: null, status: 'active' });
    expect(await webCounts(web.db, imported.id)).toEqual(desktopCounts(repos, event.id));
    expect(await webCounts(web.db, imported.id)).toEqual({ sessions: 2, photos: 6, outputs: 6 });

    const sessions = await web.db.getAllFromIndex('sessions', 'eventId', imported.id);
    expect(sessions.every((s) => s.origin === 'import' && !sessionIds.includes(s.id))).toBe(true);
    for (const session of sessions) {
      expect(session.finalOutputPath).toBe(`events/event_${imported.id}/outputs/session_${session.id}/final.png`);
      expect(await getBlob(web.db, session.finalOutputPath as string)).not.toBeNull();
      const photos = await web.db.getAllFromIndex('sessionPhotos', 'sessionId', session.id);
      for (const photo of photos) {
        expect(photo.originalPath.startsWith(`events/event_${imported.id}/originals/session_${session.id}/`)).toBe(true);
        expect((await getBlob(web.db, photo.originalPath))?.size).toBe(5);
      }
    }
    const qr = await getBlob(web.db, `events/event_${imported.id}/qr/event_qr.png`);
    expect([...new Uint8Array(await (qr as Blob).arrayBuffer())]).toEqual([0x89, 0x50, 0x4e, 0x47, 1]);
  });

  it('keeps the templateId only when that template exists in the browser', async () => {
    const { event } = desktopEvent(repos, dir, 1, null);
    const zipPath = join(dir, 'event_export.zip');
    desktop.exportEvent(event.id, zipPath);
    const bytes = new Uint8Array(readFileSync(zipPath));
    await web.db.put('templates', { ...(await webTemplateRecord()), id: 'tpl-desktop' });
    expect((await importEventZip(web.db, fileOf(bytes))).templateId).toBe('tpl-desktop');
  });

  it('a web export imports through the desktop BackupService.importEvent with equal counts', async () => {
    const { ctx, api, eventId } = await webHarness({ ...SESSION_EVENT, webUploadEnabled: true });
    for (let i = 0; i < 3; i += 1) {
      const sessionId = await captureAll(api, eventId);
      unwrap(await api.sessions.saveComposition(sessionId, ...composition(i), 1200, 1800, 'strip'));
    }
    const zipPath = join(dir, 'web_export.zip');
    writeFileSync(zipPath, await webExportBytes(ctx.db, eventId));

    const imported = desktop.importEvent(zipPath);
    expect(desktopCounts(repos, imported.id)).toEqual(await webCounts(ctx.db, eventId));
    expect(desktopCounts(repos, imported.id)).toEqual({ sessions: 3, photos: 9, outputs: 9 });
    for (const session of repos.sessions.list({ where: 'event_id = ?', params: [imported.id] })) {
      expect(readFileSync(join(dir, session.finalOutputPath as string)).length).toBeGreaterThan(0);
    }
    const manifest = JSON.parse(new AdmZip(zipPath).readAsText('manifest.json')) as Record<string, unknown>;
    expect(Object.keys(manifest)).toEqual(['schemaVersion', 'exportedAt', 'event', 'sessions', 'photos', 'outputs']);
    expect(manifest.schemaVersion).toBe(LATEST_SCHEMA_VERSION);
    expect(Object.keys((manifest.sessions as object[])[0] ?? {})).not.toContain('origin');
    ctx.db.close();
  });

  it('round-trips web -> web, including stored media that contain PK signatures', async () => {
    const { ctx, api, eventId } = await webHarness();
    const sessionId = await captureAll(api, eventId);
    // final.jpg holds the data-descriptor and central-header signatures in its bytes.
    const tricky = new Uint8Array([0xff, 0xd8, 0x50, 0x4b, 0x07, 0x08, 1, 2, 0x50, 0x4b, 0x01, 0x02, 3, 0x50, 0x4b, 0x03, 0x04, 9]);
    const [png, , thumb] = composition();
    unwrap(await api.sessions.saveComposition(sessionId, png, tricky.buffer, thumb, 1200, 1800, 'strip'));
    const bytes = await webExportBytes(ctx.db, eventId);

    // fflate's streaming Unzip cuts that entry at the first signature; the central-directory reader does not.
    const streamed: Record<string, number> = {};
    const unzip = new Unzip((file) => {
      let size = 0;
      file.ondata = (_err, chunk, final) => {
        size += chunk.length;
        if (final) streamed[file.name] = size;
      };
      file.start();
    });
    unzip.register(UnzipInflate);
    unzip.push(bytes, true);
    const jpgName = Object.keys(streamed).find((name) => name.endsWith('final.jpg')) as string;
    expect(streamed[jpgName]).not.toBe(tricky.length);

    const imported = await importEventZip(web.db, fileOf(bytes));
    const [copy] = await web.db.getAllFromIndex('sessions', 'eventId', imported.id);
    const jpg = await getBlob(web.db, `events/event_${imported.id}/outputs/session_${copy?.id}/final.jpg`);
    expect([...new Uint8Array(await (jpg as Blob).arrayBuffer())]).toEqual([...tricky]);
    expect(await webCounts(web.db, imported.id)).toEqual(await webCounts(ctx.db, eventId));
    ctx.db.close();
  });

  it('rejects zip-slip names before extracting anything', async () => {
    const manifest = strToU8(JSON.stringify({ event: { id: 'e1', name: 'X' }, sessions: [], photos: [], outputs: [] }));
    for (const name of ['event/../../x', '/event/x', 'C:/x', 'event\\..\\x', 'event/./x']) {
      expect(isSafeEntryName(name), name).toBe(false);
      const zip = zipSync({ 'manifest.json': manifest, [name]: strToU8('mal') });
      expect(await message(importEventZip(web.db, fileOf(zip))), name).toBe('El archivo contiene rutas no permitidas y no se importó.');
    }
    expect(isSafeEntryName('event/originals/session_x/photo_01.jpg')).toBe(true);
    expect(await web.db.count('events')).toBe(1); // only the harness event
  });

  it('refuses non-event zips, garbage and entries over 600 MB with friendly messages', async () => {
    const notEvent = zipSync({ 'template.json': strToU8('{}') });
    expect(await message(importEventZip(web.db, fileOf(notEvent)))).toBe('El archivo no es un evento exportado.');
    expect(await message(importEventZip(web.db, fileOf(new Uint8Array([1, 2, 3]))))).toBe('El archivo no es un evento exportado.');
    const badJson = zipSync({ 'manifest.json': strToU8('{nope') });
    expect(await message(importEventZip(web.db, fileOf(badJson)))).toBe('El archivo no es un evento exportado.');
    const manifest = strToU8(JSON.stringify({ event: { id: 'e1', name: 'X' }, sessions: [], photos: [], outputs: [] }));
    const huge = patchCentralSize(zipSync({ 'manifest.json': manifest, 'event/videos/v.mp4': new Uint8Array(8) }, { level: 0 }), 'event/videos/v.mp4', 700 * 1024 * 1024);
    expect(await message(importEventZip(web.db, fileOf(huge)))).toBe('Un archivo dentro del evento es demasiado grande (máx. 600 MB).');
  });

  it('refuses a zip damaged after it was written (CRC-32), stored or deflated, before writing anything', async () => {
    const manifest = strToU8(JSON.stringify({ event: { id: 'e1', name: 'X' }, sessions: [], photos: [], outputs: [] }));
    const photo = new Uint8Array(4_000).map((_, i) => (i * 7) % 253);
    const stored = zipSync({ 'manifest.json': manifest, 'event/originals/s/photo_01.jpg': photo }, { level: 0 });
    const at = stored.findIndex((_, i) => photo.every((byte, j) => stored[i + j] === byte));
    const flipped = stored.slice();
    flipped[at + 1_000] = (flipped[at + 1_000] as number) ^ 0xff;
    const damaged = 'El archivo del evento está dañado y no se importó.';
    expect(await message(importEventZip(web.db, fileOf(flipped)))).toBe(damaged);

    const deflated = zipSync({ 'manifest.json': manifest, 'event/event.json': strToU8('{"a":1}'.repeat(500)) });
    expect(await message(importEventZip(web.db, fileOf(patchCentralField(deflated, 'event/event.json', 16, 0x1234))))).toBe(damaged);
    expect(await message(importEventZip(web.db, fileOf(stored)))).toBe('ok');
    expect(await web.db.count('events')).toBe(2); // the harness event + the intact import only
  });

  it('fails fast with STORAGE_FULL when the event does not fit in the browser storage', async () => {
    const manifest = strToU8(JSON.stringify({ event: { id: 'e1', name: 'X' }, sessions: [], photos: [], outputs: [] }));
    const zip = zipSync({ 'manifest.json': manifest, 'event/originals/s/photo_01.jpg': new Uint8Array(5_000) }, { level: 0 });
    const full = async () => ({ quota: 10_000, usage: 8_000 });
    const result = await importEventZip(web.db, fileOf(zip), full).catch((err: unknown) => toAppError(err));
    expect(result).toMatchObject({ code: 'STORAGE_FULL', userMessage: 'El almacenamiento del navegador está lleno.' });
    expect(await web.db.count('events')).toBe(1);
    expect(await message(importEventZip(web.db, fileOf(zip), async () => ({ quota: 1e9, usage: 0 })))).toBe('ok');
    expect(await message(importEventZip(web.db, fileOf(zip), async () => null))).toBe('ok');
  });

  it('the streaming writer stores media, deflates json and is readable by adm-zip, fflate and the reader', async () => {
    const sink = memorySink();
    const zip = new StreamingZip(sink);
    const media = new Blob([new Uint8Array(200_000).map((_, i) => i % 251)]);
    await zip.addText('manifest.json', JSON.stringify({ a: 'b'.repeat(1000) }));
    await zip.addBlob('event/originals/s/photo_01.jpg', media, { mtime: '2026-12-05T18:00:00.000Z' });
    await zip.finish();
    const bytes = new Uint8Array(await sink.blob().arrayBuffer());

    const entries = await readZipDirectory(sink.blob());
    expect(entries.map((e) => [e.name, e.method])).toEqual([['manifest.json', 8], ['event/originals/s/photo_01.jpg', 0]]);
    expect((await readZipEntry(sink.blob(), entries[1]!, 1e9)).size).toBe(200_000);
    expect(unzipSync(bytes)['event/originals/s/photo_01.jpg']?.length).toBe(200_000);
    const adm = new AdmZip(Buffer.from(bytes));
    expect(adm.readAsText('manifest.json')).toContain('bbbb');
    expect(adm.getEntry('event/originals/s/photo_01.jpg')?.getData().length).toBe(200_000);
  });
});

async function webTemplateRecord() {
  const now = new Date().toISOString();
  return {
    id: randomUUID(),
    name: 'Marco',
    widthPx: 1200,
    heightPx: 1800,
    formatLabel: '4x6',
    type: 'image_slots' as const,
    baseImagePath: null,
    isArchived: 0,
    createdAt: now,
    updatedAt: now
  };
}
