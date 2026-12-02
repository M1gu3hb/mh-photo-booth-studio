import QRCode from 'qrcode';
import { mediaKey, pickPublishFile } from '@main/services/web/uploadQueue';
import { SETTING_KEYS } from '@shared/constants/settings';
import { AppError } from '@shared/errors/appError';
import type { EventFolioResult, WebConfig, WebConnectionStatus, WebPublishResult } from '@shared/types/web';
import { MAX_UPLOAD_BYTES, PREDICTIVE_QR, SIMPLE_UPLOAD_LIMIT } from '../config';
import type { KvSettings } from '../db/kvSettings';
import { Repo } from '../db/repo';
import type { WebDb, WebUploadWebRecord } from '../db/schema';
import { getBlob } from '../files/fileStore';
import { FolioClient, failureKind, offlineError, webError } from './folioClient';
import { folioPageUrl, mediaFolio } from './mediaFolio';
import { uploadDirect, uploadSimple, type BlobUpload, type PublishFile, type UploadTarget } from './mediaUpload';
import { requestQueueRun } from './queueSignal';
import { publicUpload, UploadRows, type MediaRef } from './uploadRows';

/**
 * Port of WebService (publishing to the folio website) over IndexedDB, queue-first:
 * the web_uploads row is written BEFORE anything touches the network (the desktop
 * creates it after the event folio, so an offline publish leaves nothing to retry).
 */

export interface UploadQueueDeps {
  fetch?: typeof fetch;
  isOnline?: () => boolean;
  /** Loads @vercel/blob/client only when a file is too big for /api/upload. */
  loadBlobClient?: () => Promise<{ upload: BlobUpload }>;
  qr?: (url: string) => Promise<string>;
  now?: () => number;
  predictiveQr?: boolean;
  timeoutMs?: number;
  /** Web Locks, so two windows of the profile never create two folios for one event; null = this window only. */
  locks?: Pick<LockManager, 'request'> | null;
}

/** Lock held while one window looks up or creates an event's folio. */
export const folioLockName = (eventId: string): string => `pbs-event-folio:${eventId}`;

type FolioLockRequest = (name: string, callback: () => Promise<EventFolioResult>) => Promise<EventFolioResult>;

function defaultLocks(): Pick<LockManager, 'request'> | null {
  return typeof navigator !== 'undefined' && navigator.locks ? navigator.locks : null;
}

interface EventApiResponse {
  ok: boolean;
  eventFolio?: string;
}

export interface PublishOptions {
  /** Upload even if this media was already published (a newer local version). */
  force: boolean;
  /** Retry: reuse this queue row instead of adding one. */
  reuseRowId: string | null;
}

const ignore = (): void => undefined;
const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
const VIDEO_TYPES: Record<string, string> = { mp4: 'video/mp4', mov: 'video/quicktime' };

/** QR of a page URL exactly as WebService.qrDataUrl renders it. */
const qrOf = (url: string): Promise<string> => QRCode.toDataURL(url, { width: 480, margin: 1, errorCorrectionLevel: 'M' });

export class WebUploadQueue {
  readonly client: FolioClient;
  readonly rows: UploadRows;
  private readonly db: WebDb;
  private readonly kv: KvSettings;
  private readonly events: Repo<'events'>;
  private readonly loadBlobClient: () => Promise<{ upload: BlobUpload }>;
  private readonly qr: (url: string) => Promise<string>;
  private readonly predictiveQr: boolean;
  private readonly locks: Pick<LockManager, 'request'> | null;
  /** Media key → running upload (MAIN-04): a repeat publish reuses it. */
  private readonly inFlight = new Map<string, { eventId: string; promise: Promise<WebPublishResult> }>();
  /** Running event-folio lookup/creation per event (one POST /api/event at a time). */
  private readonly folioRuns = new Map<string, Promise<EventFolioResult>>();
  /** Failures whose row publish() already updated (the retry run must not overwrite them). */
  private readonly recorded = new WeakSet<object>();

  constructor(db: WebDb, kv: KvSettings, deps: UploadQueueDeps = {}) {
    this.db = db;
    this.kv = kv;
    const now = deps.now ?? Date.now;
    this.client = new FolioClient({ config: () => this.getConfig(), fetch: deps.fetch, isOnline: deps.isOnline, timeoutMs: deps.timeoutMs });
    this.rows = new UploadRows(db, now);
    this.events = new Repo(db, 'events', { module: 'app', notFoundMessage: 'El evento ya no existe.' });
    this.loadBlobClient = deps.loadBlobClient ?? (() => import('@vercel/blob/client'));
    this.qr = deps.qr ?? qrOf;
    this.predictiveQr = deps.predictiveQr ?? PREDICTIVE_QR;
    this.locks = deps.locks === undefined ? defaultLocks() : deps.locks;
  }

  getConfig(): WebConfig {
    return {
      siteUrl: (this.kv.get(SETTING_KEYS.webSiteUrl) ?? '').trim(),
      apiKey: (this.kv.get(SETTING_KEYS.webApiKey) ?? '').trim()
    };
  }

  /** WebService.setConfig; a changed key or URL wakes the rows waiting on a 401. */
  async setConfig(config: Partial<WebConfig>): Promise<WebConfig> {
    const before = this.getConfig();
    if (typeof config.siteUrl === 'string') {
      const url = config.siteUrl.trim().replace(/\/+$/, '');
      if (url && !/^https?:\/\//.test(url)) throw webError('La URL de la página no es válida.', 'Usa una URL con https://');
      this.kv.set(SETTING_KEYS.webSiteUrl, url);
    }
    if (typeof config.apiKey === 'string') this.kv.set(SETTING_KEYS.webApiKey, config.apiKey.trim());
    const after = this.getConfig();
    if (after.siteUrl !== before.siteUrl || after.apiKey !== before.apiKey) {
      await this.rows.wakeAuthWaiting();
      requestQueueRun();
    }
    return after;
  }

  /** Both the site URL and the key are set: uploads can succeed. */
  isReady(): boolean {
    const { siteUrl, apiKey } = this.getConfig();
    return siteUrl.length > 0 && apiKey.length > 0;
  }

  testConnection(): Promise<WebConnectionStatus> {
    return this.client.testConnection();
  }

  private async folioResult(eventFolio: string): Promise<EventFolioResult> {
    const pageUrl = folioPageUrl(this.getConfig().siteUrl, eventFolio);
    return { eventFolio, pageUrl, qrDataUrl: await this.qr(pageUrl) };
  }

  /**
   * Creates (once) the event's master folio. Concurrent calls in this window share
   * one promise; other windows wait on the event's Web Lock and then read the folio
   * the first one stored, so the event never gets two folios.
   */
  ensureEventFolio(eventId: string): Promise<EventFolioResult> {
    const running = this.folioRuns.get(eventId);
    if (running) return running;
    const work = (): Promise<EventFolioResult> => this.loadOrCreateEventFolio(eventId);
    const locked = this.locks ? (this.locks.request as FolioLockRequest)(folioLockName(eventId), work) : work();
    const run = locked.finally(() => this.folioRuns.delete(eventId));
    this.folioRuns.set(eventId, run);
    return run;
  }

  private async loadOrCreateEventFolio(eventId: string): Promise<EventFolioResult> {
    const event = await this.events.get(eventId);
    if (!event) throw webError('El evento ya no existe.', 'Actualiza la lista.');
    if (event.webEventFolio) return this.folioResult(event.webEventFolio);
    const body = await this.client.postJson<EventApiResponse>('/event', { name: event.name });
    if (!body.ok || !body.eventFolio) throw webError('La página no pudo crear el evento.', 'Reintenta más tarde.');
    await this.events.update(eventId, { webEventFolio: body.eventFolio });
    return this.folioResult(body.eventFolio);
  }

  publishSessionFinal(sessionId: string, force = false): Promise<WebPublishResult> {
    return this.publishSession(sessionId, { force, reuseRowId: null });
  }

  publishVideo(videoId: string): Promise<WebPublishResult> {
    return this.publishVideoItem(videoId, { force: false, reuseRowId: null });
  }

  async publishSession(sessionId: string, options: PublishOptions): Promise<WebPublishResult> {
    const session = await this.db.get('sessions', sessionId);
    const finalPath = session?.finalOutputPath;
    if (!session || !finalPath) throw webError('La sesión no tiene imagen final.', 'Completa la sesión primero.');
    const media: MediaRef = { eventId: session.eventId, sessionId, videoId: null, mediaType: 'photo' };
    return this.track(mediaKey('photo', sessionId), session.eventId, options.force, async () =>
      // Picked when the upload really starts, so a newer composition is the one sent. JPG first (GAP4-03).
      this.publish(media, await this.sessionFile(sessionId, finalPath), options)
    );
  }

  async publishVideoItem(videoId: string, options: PublishOptions): Promise<WebPublishResult> {
    const video = await this.db.get('videos', videoId);
    if (!video) throw webError('El video ya no existe.', 'Actualiza la lista.');
    const media: MediaRef = { eventId: video.eventId, sessionId: null, videoId, mediaType: 'video' };
    return this.track(mediaKey('video', videoId), video.eventId, options.force, async () => {
      const blob = await getBlob(this.db, video.filePath);
      if (!blob) throw webError('No se encontró el archivo a subir.', 'Vuelve a grabar o importar el video.');
      if (blob.size > MAX_UPLOAD_BYTES) {
        throw webError('El video es demasiado grande para subirlo (máx ~500 MB).', 'Graba clips más cortos o reduce la calidad.');
      }
      const ext = video.filePath.split('.').pop()?.toLowerCase() ?? 'webm';
      const file = { blob, name: baseName(video.filePath), contentType: VIDEO_TYPES[ext] ?? 'video/webm' };
      return this.publish(media, file, options);
    });
  }

  private async sessionFile(sessionId: string, finalPath: string): Promise<PublishFile> {
    const outputs = await this.db.getAllFromIndex('sessionOutputs', 'sessionId', sessionId);
    const present = new Set<string>();
    for (const output of outputs) if ((await this.db.getKey('files', output.filePath)) !== undefined) present.add(output.filePath);
    const picked = pickPublishFile(finalPath, outputs, (path) => present.has(path));
    const blob = picked ? await getBlob(this.db, picked.relativePath) : null;
    if (!picked || !blob) throw webError('No se encontró el archivo a subir.', 'Vuelve a componer la sesión.');
    return { blob, name: baseName(picked.relativePath), contentType: picked.contentType };
  }

  /** WebService.track: one upload per media at a time; a forced one waits, then uploads again. */
  private track(key: string, eventId: string, force: boolean, run: () => Promise<WebPublishResult>): Promise<WebPublishResult> {
    const running = this.inFlight.get(key);
    if (running && !force) return running.promise;
    const promise = running ? running.promise.then(ignore, ignore).then(run) : run();
    const entry = { eventId, promise };
    this.inFlight.set(key, entry);
    const release = (): void => {
      if (this.inFlight.get(key) === entry) this.inFlight.delete(key);
    };
    promise.then(release, release);
    return promise;
  }

  inFlightKeys(): Set<string> {
    return new Set(this.inFlight.keys());
  }

  inFlightCount(eventId: string): number {
    return [...this.inFlight.values()].filter((entry) => entry.eventId === eventId).length;
  }

  /** Whether publish() already wrote this failure into its row. */
  isRecorded(err: unknown): boolean {
    return typeof err === 'object' && err !== null && this.recorded.has(err);
  }

  private async result(uploadId: string, folio: string, pageUrl: string, mediaUrl: string): Promise<WebPublishResult> {
    return { uploadId, folio, pageUrl, mediaUrl, qrDataUrl: await this.qr(pageUrl) };
  }

  private async publish(media: MediaRef, file: PublishFile, options: PublishOptions): Promise<WebPublishResult> {
    if (!options.force) {
      const prior = await this.rows.latestDone(media);
      if (prior?.folio && prior.pageUrl && prior.mediaUrl) return this.result(prior.id, prior.folio, prior.pageUrl, prior.mediaUrl);
    }
    // Queue-first: the row exists before the event folio or the upload is attempted.
    const row = await this.rows.open(media, options.reuseRowId);
    try {
      const { eventFolio } = await this.ensureEventFolio(media.eventId);
      const target: UploadTarget = { eventFolio, mediaType: media.mediaType, clientRef: media.sessionId ?? media.videoId ?? '' };
      const body =
        file.blob.size > SIMPLE_UPLOAD_LIMIT
          ? await uploadDirect(this.client, this.loadBlobClient, this.getConfig().apiKey, target, file)
          : await uploadSimple(this.client, target, file);
      if (!body.ok || !body.folio || !body.url) throw webError('La página rechazó la subida.', 'Reintenta desde "Página web".');
      // Always the configured public host, whatever `page` the API echoes.
      const pageUrl = folioPageUrl(this.getConfig().siteUrl, body.folio);
      await this.rows.markDone(row.id, { folio: body.folio, pageUrl, mediaUrl: body.url });
      if (options.force) await this.rows.dropSupersededDone(media, row.id);
      return this.result(row.id, body.folio, pageUrl, body.url);
    } catch (err) {
      return this.recordFailure(err, media, row);
    }
  }

  /** Offline → the row stays pending (due when the network returns); else 'failed' with a backoff. */
  private async recordFailure(err: unknown, media: MediaRef, row: WebUploadWebRecord): Promise<WebPublishResult> {
    const raised =
      err instanceof AppError ? err : webError('Falló la subida.', 'Reintenta más tarde.', err instanceof Error ? err.name : 'error');
    const offline = failureKind(raised) === 'offline';
    // The client's offline text talks about a photo: a queued video row (and its toast) says "el video".
    const error = offline && media.mediaType === 'video' ? offlineError('video') : raised;
    this.recorded.add(error);
    if (offline) {
      await this.rows.markQueued(row.id, error.userMessage);
      const predicted = this.predictiveQr ? await this.predict(media, row.id) : null;
      if (predicted) return predicted;
      throw error;
    }
    await this.rows.markFailed(row.id, error, error.userMessage);
    throw error;
  }

  /** PREDICTIVE_QR: the deterministic media folio and its QR while the row is still queued. */
  private async predict(media: MediaRef, uploadId: string): Promise<WebPublishResult | null> {
    const event = await this.events.get(media.eventId);
    if (!event?.webEventFolio) return null;
    const folio = mediaFolio(event.webEventFolio, media.sessionId ?? media.videoId ?? '');
    return this.result(uploadId, folio, folioPageUrl(this.getConfig().siteUrl, folio), '');
  }

  /** The event's queue, newest first, without the web-only fields. */
  async listUploads(eventId: string) {
    return (await this.rows.listForEvent(eventId)).map(publicUpload);
  }
}
