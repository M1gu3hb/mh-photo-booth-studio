import type { SessionPhotoRecord, SessionRecord } from '@shared/types/entities';
import type { SessionStartResult } from '@shared/types/session';
import { byField, orderedIds, Repo } from '../db/repo';
import type { WebDb, WebSessionRecord } from '../db/schema';
import {
  getDataUrl,
  getObjectUrl,
  listPrefix,
  putInTx,
  queued,
  removePrefixInTx,
  writeTx,
  type WriteTx
} from '../files/fileStore';
import {
  newOutput,
  newPhoto,
  newSession,
  originalsDir,
  outputsDir,
  photoFileName,
  publicSession,
  sessionError,
  sessionFileError,
  sessionGone,
  type CompositionFiles
} from './sessionRecords';
import type { SessionExportParts } from '../zip/sessionZip';

/** Aborts a transaction that read something invalid, waiting until it is really over. */
async function abortTx(tx: { abort(): void; done: Promise<void> }): Promise<void> {
  tx.abort();
  await tx.done.catch(() => undefined);
}

const validIndex = (photoIndex: number, photoCount: number): boolean =>
  Number.isInteger(photoIndex) && photoIndex >= 0 && photoIndex < photoCount;

/**
 * Port of SessionService over IndexedDB. Every write builds its Blobs first and
 * then puts files and rows in ONE strict transaction (resolving on tx.done), so a
 * saved photo or composition is either fully there or not at all — the browser
 * twin of "save before print".
 */
export class WebSessionsService {
  private readonly db: WebDb;
  readonly repo: Repo<'sessions'>;

  constructor(db: WebDb) {
    this.db = db;
    this.repo = new Repo(db, 'sessions', { module: 'storage', notFoundMessage: 'La sesión ya no existe.' });
  }

  async start(eventId: string): Promise<SessionStartResult> {
    const event = await this.db.get('events', eventId);
    if (!event) throw sessionError('EVENT_NOT_FOUND', 'El evento ya no existe.', 'Selecciona otro evento.');
    if (!event.templateId) {
      throw sessionError(
        'SESSION_NO_TEMPLATE',
        'El evento no tiene una plantilla asignada.',
        'Asigna una plantilla al evento antes de iniciar la sesión.'
      );
    }
    const poses = await this.posesFor(event.eventType);
    const session = newSession({ eventId, templateId: event.templateId, photoCount: event.defaultPhotoCount });
    await this.db.put('sessions', session);
    return { session: publicSession(session), poses, photoCount: event.defaultPhotoCount };
  }

  /** Pose pack of the event type (default pack first on ties), else the default pack. */
  private async posesFor(eventType: string): Promise<string[]> {
    const typed = await this.db.getAllFromIndex('posePacks', 'eventType', eventType);
    const pack =
      typed.sort(byField('isDefault', 'desc'))[0] ??
      (await this.db.getAll('posePacks')).find((candidate) => candidate.isDefault === 1);
    if (!pack) return [];
    const poses = await this.db.getAllFromIndex('poses', 'posePackId', pack.id);
    return poses
      .filter((pose) => pose.isActive === 1)
      .sort(byField('displayOrder', 'asc'))
      .map((pose) => pose.text);
  }

  /** Upsert by photo index (a retake replaces the row and the file). */
  async savePhoto(
    sessionId: string,
    photoIndex: number,
    bytes: Uint8Array,
    widthPx: number | null,
    heightPx: number | null
  ): Promise<SessionPhotoRecord> {
    const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' });
    const tx = writeTx(this.db, ['files', 'sessions', 'sessionPhotos']);
    const session = await tx.objectStore('sessions').get(sessionId);
    if (!session || !validIndex(photoIndex, session.photoCount)) {
      await abortTx(tx);
      throw session ? sessionError('CAPTURE_FAILED', 'Índice de foto inválido.', 'Reintenta la foto.') : sessionGone();
    }
    const originalPath = `${originalsDir(session.eventId, sessionId)}/${photoFileName(photoIndex)}`;
    putInTx(tx, originalPath, blob);
    const photos = tx.objectStore('sessionPhotos');
    for (const row of await photos.index('sessionId').getAll(sessionId)) {
      if (row.photoIndex === photoIndex) queued(photos.delete(row.id));
    }
    queued(tx.objectStore('sessions').put(this.repo.merge(session, { status: 'in_progress' })));
    const photo = newPhoto({ sessionId, photoIndex, originalPath, widthPx, heightPx });
    queued(photos.put(photo));
    await tx.done;
    return photo;
  }

  async complete(sessionId: string): Promise<SessionRecord> {
    const session = await this.repo.get(sessionId);
    if (!session) throw sessionGone();
    const photos = await this.db.countFromIndex('sessionPhotos', 'sessionId', sessionId);
    if (photos < session.photoCount) {
      throw sessionError('SESSION_INCOMPLETE', 'Faltan fotos por capturar.', 'Captura todas las fotos antes de finalizar.');
    }
    return publicSession(await this.repo.update(sessionId, { status: 'completed' }));
  }

  /**
   * Saves final.png, final.jpg and thumbnail.jpg BEFORE any print or publish and
   * replaces the session's outputs, exactly as SessionService.saveComposition does.
   */
  async saveComposition(sessionId: string, files: CompositionFiles): Promise<SessionRecord> {
    const tx = writeTx(this.db, ['files', 'sessions', 'sessionOutputs', 'events']);
    const session = await tx.objectStore('sessions').get(sessionId);
    if (!session) {
      await abortTx(tx);
      throw sessionGone('template');
    }
    // Read in the same transaction: whether the renderer will publish this final (web upload ON).
    const publishOnWeb = (await tx.objectStore('events').get(session.eventId))?.webUploadEnabled === 1;
    const dir = outputsDir(session.eventId, sessionId);
    const pngRel = `${dir}/final.png`;
    const jpgRel = `${dir}/final.jpg`;
    const thumbRel = `${dir}/thumbnail.jpg`;
    putInTx(tx, pngRel, files.png);
    putInTx(tx, jpgRel, files.jpg);
    putInTx(tx, thumbRel, files.thumb);

    const outputs = tx.objectStore('sessionOutputs');
    for (const key of await outputs.index('sessionId').getAllKeys(sessionId)) queued(outputs.delete(key));
    const [pngId, jpgId, thumbId] = orderedIds(3) as [string, string, string];
    const size = { widthPx: files.widthPx, heightPx: files.heightPx };
    const kind = { sessionId, outputType: files.outputType };
    queued(outputs.put(newOutput({ id: pngId, ...kind, filePath: pngRel, ...size, format: 'png' })));
    queued(outputs.put(newOutput({ id: jpgId, ...kind, filePath: jpgRel, ...size, format: 'jpg' })));
    queued(
      outputs.put(
        newOutput({ id: thumbId, sessionId, outputType: 'thumbnail', filePath: thumbRel, widthPx: null, heightPx: null, format: 'jpg' })
      )
    );
    const updated = this.repo.merge(session, { status: 'completed', finalOutputPath: pngRel, thumbnailPath: thumbRel, publishOnWeb });
    queued(tx.objectStore('sessions').put(updated));
    await tx.done;
    return publicSession(updated);
  }

  /** Repetir sesión: rows and every file under the originals AND outputs folders, in one transaction. */
  async discard(sessionId: string): Promise<void> {
    const tx = writeTx(this.db, ['files', 'sessions', 'sessionPhotos', 'sessionOutputs']);
    const session = await tx.objectStore('sessions').get(sessionId);
    if (session) await this.queueDiscard(tx, session);
    await tx.done;
  }

  private async queueDiscard(
    tx: WriteTx<'files' | 'sessions' | 'sessionPhotos' | 'sessionOutputs'>,
    session: WebSessionRecord
  ): Promise<void> {
    for (const name of ['sessionPhotos', 'sessionOutputs'] as const) {
      const store = tx.objectStore(name);
      for (const key of await store.index('sessionId').getAllKeys(session.id)) queued(store.delete(key));
    }
    queued(tx.objectStore('sessions').delete(session.id));
    await removePrefixInTx(tx, originalsDir(session.eventId, session.id));
    await removePrefixInTx(tx, outputsDir(session.eventId, session.id));
  }

  async listPhotos(sessionId: string): Promise<SessionPhotoRecord[]> {
    const photos = await this.db.getAllFromIndex('sessionPhotos', 'sessionId', sessionId);
    return photos.sort(byField('photoIndex', 'asc'));
  }

  /** Completed sessions with a final, newest first. */
  async listForEvent(eventId: string): Promise<SessionRecord[]> {
    const sessions = await this.db.getAllFromIndex('sessions', 'eventId', eventId);
    return sessions
      .filter((session) => session.status === 'completed' && session.finalOutputPath !== null)
      .sort(byField('createdAt', 'desc'))
      .map(publicSession);
  }

  private async fileUrl(path: string | null, read: (db: WebDb, path: string) => Promise<string | null>) {
    if (!path) throw sessionFileError(true);
    const url = await read(this.db, path);
    if (!url) throw sessionFileError(false);
    return url;
  }

  /** data:image/jpeg;base64,… like the desktop. */
  async getThumbnailDataUrl(sessionId: string): Promise<string> {
    const session = await this.repo.get(sessionId);
    return this.fileUrl(session?.thumbnailPath ?? null, getDataUrl);
  }

  /** Cached object URL of final.png (multi-MB: never a data URL). */
  async getFinalUrl(sessionId: string): Promise<string> {
    const session = await this.repo.get(sessionId);
    return this.fileUrl(session?.finalOutputPath ?? null, getObjectUrl);
  }

  /** The final's object URL, or null when the session or its final is missing (openFinal → false). */
  async findFinalUrl(sessionId: string): Promise<string | null> {
    const session = await this.repo.get(sessionId);
    return session?.finalOutputPath ? getObjectUrl(this.db, session.finalOutputPath) : null;
  }

  async archive(sessionId: string): Promise<SessionRecord> {
    return publicSession(await this.repo.update(sessionId, { status: 'archived' }));
  }

  /** Everything history.exportSession / openOriginals put in their zips. */
  async exportParts(sessionId: string): Promise<SessionExportParts> {
    const session = await this.repo.get(sessionId);
    if (!session) {
      throw sessionError('SESSION_NOT_FOUND', 'La sesión ya no existe.', 'Actualiza el historial.', 'storage');
    }
    const [photos, originals, outputs] = await Promise.all([
      this.listPhotos(sessionId),
      listPrefix(this.db, originalsDir(session.eventId, sessionId)),
      listPrefix(this.db, outputsDir(session.eventId, sessionId))
    ]);
    return { session: publicSession(session), photos, originals, outputs };
  }
}
