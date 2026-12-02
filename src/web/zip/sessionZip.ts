import { strToU8, zipSync, type Zippable } from 'fflate';
import type { SessionPhotoRecord, SessionRecord } from '@shared/types/entities';
import type { FileRecord } from '../db/schema';

/**
 * History zips in the desktop layout (SessionService.exportSession):
 * originals/photo_NN.jpg, outputs/final.png|final.jpg|thumbnail.jpg and
 * session.json = JSON.stringify({ session, photos }, null, 2).
 * Images are stored (already compressed), the json deflated. A session is a few
 * MB, so it is zipped in memory (the streamed writer is for whole events).
 */
export interface SessionExportParts {
  session: SessionRecord;
  photos: SessionPhotoRecord[];
  originals: FileRecord[];
  outputs: FileRecord[];
}

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

async function addFolder(entries: Zippable, files: readonly FileRecord[], folder: string): Promise<void> {
  for (const file of files) {
    const bytes = new Uint8Array(await file.blob.arrayBuffer());
    entries[`${folder}${baseName(file.path)}`] = [bytes, { level: 0 }];
  }
}

const zipBlob = (entries: Zippable): Blob => new Blob([zipSync(entries)], { type: 'application/zip' });

/** session_export_<id8>.zip, the desktop's suggested name. */
export const sessionExportName = (sessionId: string): string => `session_export_${sessionId.slice(0, 8)}.zip`;

/** originales_<id8>.zip: the browser stand-in for "Abrir originales" (a folder on the desktop). */
export const originalsZipName = (sessionId: string): string => `originales_${sessionId.slice(0, 8)}.zip`;

export async function buildSessionZip(parts: SessionExportParts): Promise<Blob> {
  const entries: Zippable = {};
  await addFolder(entries, parts.originals, 'originals/');
  await addFolder(entries, parts.outputs, 'outputs/');
  entries['session.json'] = strToU8(JSON.stringify({ session: parts.session, photos: parts.photos }, null, 2));
  return zipBlob(entries);
}

export async function buildOriginalsZip(parts: SessionExportParts): Promise<Blob> {
  const entries: Zippable = {};
  await addFolder(entries, parts.originals, '');
  return zipBlob(entries);
}
