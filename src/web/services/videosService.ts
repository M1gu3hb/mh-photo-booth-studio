import { AppError } from '@shared/errors/appError';
import type { VideoRecord, VideoTemplateRecord } from '@shared/types/entities';
import type { VideoTemplateInput } from '@shared/types/videoTemplates';
import { MAX_UPLOAD_BYTES } from '../config';
import { byField, Repo, type CreateInput } from '../db/repo';
import type { WebDb } from '../db/schema';
import { assertDataPath, deleteFileInTx, getObjectUrl, putInTx, queued, writeTx } from '../files/fileStore';
import { extOf } from './templateRecords';

/** Largest video the browser imports into its storage: the publish limit, so every imported clip can be published. */
export const MAX_VIDEO_IMPORT_BYTES = MAX_UPLOAD_BYTES;

/** Picker filter: the desktop dialog's MP4, WEBM and MOV, by MIME type and by extension. */
export const VIDEO_IMPORT_ACCEPT = 'video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov';

const IMPORT_EXTENSIONS: readonly string[] = ['.mp4', '.webm', '.mov'];

/** videoError of src/main/services/videos/VideoService.ts. */
function videoError(userMessage: string, action: string): AppError {
  return new AppError({ code: 'VIDEO_ERROR', message: userMessage, userMessage, action, severity: 'medium', module: 'camera' });
}

/** vtError of src/main/services/videos/VideoTemplateService.ts. */
function vtError(userMessage: string, action: string): AppError {
  return new AppError({ code: 'VIDEO_TEMPLATE_ERROR', message: userMessage, userMessage, action, severity: 'medium', module: 'template' });
}

/** MIME type by extension, as VideoService.getDataUrl picks it. */
const videoMime = (ext: string): string => {
  const lower = ext.toLowerCase();
  return lower === '.mp4' ? 'video/mp4' : lower === '.mov' ? 'video/quicktime' : 'video/webm';
};

/**
 * Port of VideoService over IndexedDB (Fase 17 videos per event). Clips are Blobs at
 * the desktop path events/event_<e>/videos/video_<id>.<ext>; the row and its file
 * are written (and deleted) in one strict transaction.
 */
export class WebVideosService {
  private readonly db: WebDb;
  private readonly repo: Repo<'videos'>;

  constructor(db: WebDb) {
    this.db = db;
    this.repo = new Repo(db, 'videos', { module: 'camera', notFoundMessage: 'El video ya no existe.' });
  }

  private videoDir(eventId: string): string {
    return `events/event_${eventId}/videos`;
  }

  private async requireEvent(eventId: string): Promise<void> {
    if ((await this.db.getKey('events', eventId)) === undefined) {
      throw videoError('El evento ya no existe.', 'Actualiza la lista.');
    }
  }

  /** A clip recorded by the renderer's MediaRecorder (VideoService.saveRecorded). */
  async saveRecorded(eventId: string, bytes: ArrayBuffer, extension: string, durationMs: number | null): Promise<VideoRecord> {
    await this.requireEvent(eventId);
    if (bytes.byteLength === 0) throw videoError('La grabación quedó vacía.', 'Reintenta la grabación.');
    const ext = extension.startsWith('.') ? extension : `.${extension}`;
    const blob = new Blob([bytes], { type: videoMime(ext) });
    return this.store(eventId, ext, blob, { source: 'recorded', durationMs, sizeBytes: bytes.byteLength });
  }

  /** A picked MP4/WEBM/MOV file (VideoService.importFromPath, plus the 500 MB browser ceiling). */
  async importFile(eventId: string, file: File): Promise<VideoRecord> {
    await this.requireEvent(eventId);
    const ext = extOf(file.name);
    if (!IMPORT_EXTENSIONS.includes(ext)) throw videoError('Formato no soportado.', 'Usa MP4, WEBM o MOV.');
    if (file.size > MAX_VIDEO_IMPORT_BYTES) {
      throw videoError('El video es demasiado grande (máx. 500 MB).', 'Usa un clip más corto o con menos calidad.');
    }
    const blob = new Blob([file], { type: videoMime(ext) });
    return this.store(eventId, ext, blob, { source: 'imported', durationMs: null, sizeBytes: file.size });
  }

  private async store(
    eventId: string,
    ext: string,
    blob: Blob,
    fields: Pick<CreateInput<'videos'>, 'source' | 'durationMs' | 'sizeBytes'>
  ): Promise<VideoRecord> {
    const id = crypto.randomUUID();
    const record = this.repo.newRecord({ id, eventId, filePath: `${this.videoDir(eventId)}/video_${id}${ext}`, ...fields });
    // Checked before the transaction opens, so an unsafe extension can never leave a row without its file.
    assertDataPath(record.filePath);
    const tx = writeTx(this.db, ['videos', 'files']);
    putInTx(tx, record.filePath, blob);
    queued(tx.objectStore('videos').put(record));
    await tx.done;
    return record;
  }

  /** The event's clips, newest first (ORDER BY created_at DESC). */
  list(eventId: string): Promise<VideoRecord[]> {
    return this.repo.listByIndex('eventId', eventId, byField('createdAt', 'desc'));
  }

  /** In-app playback: a cached object URL (the desktop answers a base64 data URL). */
  async getPlaybackUrl(videoId: string): Promise<string> {
    const video = await this.repo.get(videoId);
    if (!video) throw videoError('El video ya no existe.', 'Actualiza la lista.');
    const url = await getObjectUrl(this.db, video.filePath);
    if (!url) throw videoError('No se encontró el archivo del video.', 'Vuelve a grabar o importar el video.');
    return url;
  }

  /** Removes the row and its file; a missing id is not an error (as on desktop). */
  async delete(videoId: string): Promise<void> {
    const video = await this.repo.get(videoId);
    if (!video) return;
    const tx = writeTx(this.db, ['videos', 'files']);
    deleteFileInTx(tx, video.filePath);
    queued(tx.objectStore('videos').delete(videoId));
    await tx.done;
  }
}

const DEFAULT_TEMPLATE_NAME = 'Plantilla de video';

/** Port of VideoTemplateService (overlay designs stored as JSON config, universal like photo templates). */
export class WebVideoTemplatesService {
  private readonly db: WebDb;
  private readonly repo: Repo<'videoTemplates'>;

  constructor(db: WebDb) {
    this.db = db;
    this.repo = new Repo(db, 'videoTemplates', { module: 'template' });
  }

  private static fields(input: VideoTemplateInput): { name: string; configJson: string } {
    return {
      name: input.name.trim().slice(0, 90) || DEFAULT_TEMPLATE_NAME,
      configJson: JSON.stringify(input.config ?? { items: [] })
    };
  }

  /** ORDER BY updated_at DESC. */
  list(): Promise<VideoTemplateRecord[]> {
    return this.repo.list(byField('updatedAt', 'desc'));
  }

  async get(id: string): Promise<VideoTemplateRecord> {
    const record = await this.repo.get(id);
    if (!record) throw vtError('La plantilla de video ya no existe.', 'Actualiza la lista.');
    return record;
  }

  create(input: VideoTemplateInput): Promise<VideoTemplateRecord> {
    return this.repo.create(WebVideoTemplatesService.fields(input));
  }

  async save(id: string, input: VideoTemplateInput): Promise<VideoTemplateRecord> {
    await this.get(id);
    return this.repo.update(id, WebVideoTemplatesService.fields(input));
  }

  /**
   * Deletes the template and clears it from the events that used it, in one
   * transaction. Like the desktop UPDATE, the events keep their updatedAt.
   */
  async delete(id: string): Promise<void> {
    const tx = writeTx(this.db, ['events', 'videoTemplates']);
    // Observed now so an early failure (which aborts the tx) is never an unhandled rejection.
    tx.done.catch(() => undefined);
    const events = tx.objectStore('events');
    for (const event of await events.getAll()) {
      if (event.videoTemplateId === id) queued(events.put({ ...event, videoTemplateId: null }));
    }
    queued(tx.objectStore('videoTemplates').delete(id));
    await tx.done;
  }
}
