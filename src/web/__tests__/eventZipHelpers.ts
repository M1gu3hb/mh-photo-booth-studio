import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Repositories } from '../../main/services/database/repositories';
import { memorySink } from '../zip/zipWriter';
import { planEventExport, writeEventZip } from '../zip/eventZip';
import type { WebDb } from '../db/schema';

/** A desktop event with `sessionCount` completed sessions (3 photos + png/jpg/thumb each) and real files. */
export function desktopEvent(repos: Repositories, dataRoot: string, sessionCount: number, webEventFolio: string | null) {
  const event = repos.events.create({
    name: 'Boda Demo',
    eventType: 'boda',
    eventDate: '2026-12-05',
    clientReference: null,
    templateId: 'tpl-desktop',
    defaultPhotoCount: 3,
    defaultCopies: 1,
    qrEnabled: 1,
    qrLink: 'https://example.test/galeria',
    status: 'active',
    enablePhotos: 1,
    enableVideos: 0,
    webUploadEnabled: 1,
    webEventFolio,
    videoTemplateId: null
  });
  const eventDir = join(dataRoot, 'events', `event_${event.id}`);
  mkdirSync(join(eventDir, 'qr'), { recursive: true });
  writeFileSync(join(eventDir, 'event.json'), JSON.stringify(event, null, 2));
  writeFileSync(join(eventDir, 'qr', 'event_qr.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]));
  const sessionIds: string[] = [];
  for (let s = 0; s < sessionCount; s += 1) {
    const session = repos.sessions.create({
      eventId: event.id,
      templateId: 'tpl-desktop',
      photoCount: 3,
      status: 'completed',
      finalOutputPath: null,
      thumbnailPath: null,
      notes: null
    });
    const out = `events/event_${event.id}/outputs/session_${session.id}`;
    const orig = `events/event_${event.id}/originals/session_${session.id}`;
    repos.sessions.update(session.id, { finalOutputPath: `${out}/final.png`, thumbnailPath: `${out}/thumbnail.jpg` });
    mkdirSync(join(dataRoot, orig), { recursive: true });
    mkdirSync(join(dataRoot, out), { recursive: true });
    for (let p = 0; p < 3; p += 1) {
      const rel = `${orig}/photo_0${p + 1}.jpg`;
      repos.sessionPhotos.create({ sessionId: session.id, photoIndex: p, originalPath: rel, processedPath: null, widthPx: 800, heightPx: 600 });
      writeFileSync(join(dataRoot, rel), Buffer.from([0xff, 0xd8, s, p, 9]));
    }
    for (const [file, format] of [['final.png', 'png'], ['final.jpg', 'jpg']] as const) {
      repos.sessionOutputs.create({ sessionId: session.id, outputType: 'strip', filePath: `${out}/${file}`, widthPx: 1200, heightPx: 1800, format });
      writeFileSync(join(dataRoot, out, file), Buffer.from([format === 'png' ? 0x89 : 0xff, s, 7]));
    }
    repos.sessionOutputs.create({ sessionId: session.id, outputType: 'thumbnail', filePath: `${out}/thumbnail.jpg`, widthPx: null, heightPx: null, format: 'jpg' });
    writeFileSync(join(dataRoot, out, 'thumbnail.jpg'), Buffer.from([0xff, 0xd8, s]));
    sessionIds.push(session.id);
  }
  return { event, sessionIds };
}

/** Desktop row counts of an event. */
export function desktopCounts(repos: Repositories, eventId: string) {
  const sessions = repos.sessions.list({ where: 'event_id = ?', params: [eventId] });
  const ids = sessions.map((s) => s.id);
  const count = (rows: Array<{ sessionId: string }>) => rows.filter((row) => ids.includes(row.sessionId)).length;
  return {
    sessions: sessions.length,
    photos: count(repos.sessionPhotos.list()),
    outputs: count(repos.sessionOutputs.list())
  };
}

/** Web row counts of an event. */
export async function webCounts(db: WebDb, eventId: string) {
  const sessions = await db.getAllFromIndex('sessions', 'eventId', eventId);
  let photos = 0;
  let outputs = 0;
  for (const session of sessions) {
    photos += await db.countFromIndex('sessionPhotos', 'sessionId', session.id);
    outputs += await db.countFromIndex('sessionOutputs', 'sessionId', session.id);
  }
  return { sessions: sessions.length, photos, outputs };
}

/** A web export of `eventId` as zip bytes (the streamed writer into memory). */
export async function webExportBytes(db: WebDb, eventId: string): Promise<Uint8Array> {
  const sink = memorySink();
  await writeEventZip(await planEventExport(db, eventId), sink);
  return new Uint8Array(await sink.blob().arrayBuffer());
}

/** Patches the uncompressed size of `name` in the central directory (a fake huge entry). */
/** A copy of `zip` with one 32-bit field of `name`'s central header replaced (offset from the header start). */
export function patchCentralField(zip: Uint8Array, name: string, offset: number, value: number): Uint8Array {
  const copy = zip.slice();
  const data = new DataView(copy.buffer);
  const encoded = new TextEncoder().encode(name);
  for (let at = 0; at + 46 < copy.length; at += 1) {
    if (data.getUint32(at, true) !== 0x02014b50) continue;
    const length = data.getUint16(at + 28, true);
    const candidate = copy.subarray(at + 46, at + 46 + length);
    if (length === encoded.length && candidate.every((byte, i) => byte === encoded[i])) {
      data.setUint32(at + offset, value >>> 0, true);
      return copy;
    }
  }
  throw new Error(`entry ${name} not found`);
}

export function patchCentralSize(zip: Uint8Array, name: string, size: number): Uint8Array {
  return patchCentralField(zip, name, 24, size);
}
