import { readFileSync, existsSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import QRCode from 'qrcode';
import { AppError } from '@shared/errors/appError';
import { SETTING_KEYS } from '@shared/constants/settings';
import type {
  WebConfig,
  WebConnectionStatus,
  WebPublishResult,
  WebRetryResult,
  WebUploadActivity,
  EventFolioResult
} from '@shared/types/web';
import type { WebUploadRecord } from '@shared/types/entities';
import type { Repositories, WebUploadCreate } from '../database/repositories';
import type { StorageService } from '../storage/StorageService';
import { logError } from '../logging/logger';
import {
  STALE_PENDING_MS,
  mediaKey,
  pickPublishFile,
  selectRetryCandidates,
  type RetryCandidate
} from './uploadQueue';

const FETCH_TIMEOUT_MS = 60_000;
/** Files above this bypass the API and upload DIRECT to Blob (Vercel caps requests at ~4.5 MB). */
const SIMPLE_UPLOAD_LIMIT = 3_500_000;
/** AppError.message prefixes that mean "could not reach the site" (not a rejected upload). */
const FETCH_FAILED = 'web fetch failed';
const DIRECT_UPLOAD_FAILED = 'direct upload failed';

/** True when the error is a connection failure (offline, DNS, timeout…). */
function isConnectionFailure(err: unknown): boolean {
  return (
    err instanceof AppError &&
    (err.message.startsWith(FETCH_FAILED) || err.message.startsWith(DIRECT_UPLOAD_FAILED))
  );
}

/** How one retried media item ended. */
type RetryOutcome = 'published' | 'failed' | 'offline';

interface UploadApiResponse {
  ok: boolean;
  folio?: string;
  page?: string;
  url?: string;
  error?: string;
}

interface EventApiResponse {
  ok: boolean;
  eventFolio?: string;
  page?: string;
  error?: string;
}

interface PublishInput {
  eventId: string;
  sessionId: string | null;
  videoId: string | null;
  mediaType: 'photo' | 'video';
  absPath: string;
  contentType: string;
}

interface PublishOptions {
  /** Upload even if this media was already published (a newer local version). */
  force: boolean;
  /** Retry: reuse this queue row (pending → done/failed) instead of adding one. */
  reuseRowId: string | null;
}

/** An upload running right now in this process (one per media item). */
interface InFlightUpload {
  eventId: string;
  promise: Promise<WebPublishResult>;
}

const ignore = (): void => undefined;

function webError(userMessage: string, action: string, message = userMessage): AppError {
  return new AppError({
    code: 'WEB_UPLOAD_FAILED',
    message,
    userMessage,
    action,
    severity: 'medium',
    module: 'app'
  });
}

/**
 * Bridge to the mh-photo-booth-web gallery (Fase 17). Creates the event's
 * master folio, publishes photo finals / videos (folio + page + QR per media),
 * and keeps an offline-tolerant queue in `web_uploads` (pending → done/failed,
 * retryable). Config (site URL + API key) lives in settings — never in code.
 */
export class WebService {
  private readonly repos: Repositories;
  private readonly storage: StorageService;
  /**
   * In-flight registry (MAIN-04): media key → running upload. A second publish
   * of the same media reuses it, and "Reintentar pendientes" never touches it.
   */
  private readonly inFlight = new Map<string, InFlightUpload>();
  /** Running "Reintentar pendientes" per event (a second click gets the same run). */
  private readonly retryRuns = new Map<string, Promise<WebRetryResult>>();
  /** Running event-folio lookup/creation per event (one POST /api/event at a time). */
  private readonly folioRuns = new Map<string, Promise<EventFolioResult>>();

  constructor(repos: Repositories, storage: StorageService) {
    this.repos = repos;
    this.storage = storage;
  }

  getConfig(): WebConfig {
    return {
      siteUrl: (this.repos.settings.get(SETTING_KEYS.webSiteUrl) ?? '').trim(),
      apiKey: (this.repos.settings.get(SETTING_KEYS.webApiKey) ?? '').trim()
    };
  }

  setConfig(config: Partial<WebConfig>): WebConfig {
    if (config.siteUrl !== undefined) {
      const url = config.siteUrl.trim().replace(/\/+$/, '');
      if (url && !/^https?:\/\//.test(url)) {
        throw webError('La URL de la página no es válida.', 'Usa una URL con https://');
      }
      this.repos.settings.set(SETTING_KEYS.webSiteUrl, url);
    }
    if (config.apiKey !== undefined) {
      this.repos.settings.set(SETTING_KEYS.webApiKey, config.apiKey.trim());
    }
    return this.getConfig();
  }

  isConfigured(): boolean {
    return this.getConfig().siteUrl.length > 0;
  }

  private async fetchJson<T>(path: string, init: RequestInit): Promise<T> {
    const { siteUrl, apiKey } = this.getConfig();
    if (!siteUrl) {
      throw webError(
        'La página web no está configurada.',
        'Configura la URL y la clave en la sección "Página web".'
      );
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(`${siteUrl}${path}`, {
        ...init,
        headers: { ...(init.headers ?? {}), 'x-api-key': apiKey },
        signal: controller.signal
      });
      const body = (await res.json().catch(() => null)) as T | null;
      if (!res.ok || !body) {
        throw webError(
          res.status === 401
            ? 'La clave de la página web no coincide.'
            : 'La página web rechazó la solicitud.',
          res.status === 401 ? 'Revisa la clave API en "Página web".' : 'Reintenta más tarde.',
          `web api ${path} -> ${res.status}`
        );
      }
      return body;
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw webError(
        'No se pudo conectar con la página web.',
        'Revisa tu internet; la subida quedará pendiente y puedes reintentarla.',
        `${FETCH_FAILED}: ${String(err)}`
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async testConnection(): Promise<WebConnectionStatus> {
    const { siteUrl } = this.getConfig();
    if (!siteUrl) {
      return { configured: false, reachable: false, siteUrl: '', message: 'Sin configurar.' };
    }
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10_000);
      const res = await fetch(siteUrl, { method: 'GET', signal: controller.signal });
      clearTimeout(timer);
      return {
        configured: true,
        reachable: res.ok,
        siteUrl,
        message: res.ok ? 'Conectada.' : `La página respondió ${res.status}.`
      };
    } catch {
      return { configured: true, reachable: false, siteUrl, message: 'Sin conexión con la página.' };
    }
  }

  async qrDataUrl(url: string): Promise<string> {
    return QRCode.toDataURL(url, { width: 480, margin: 1, errorCorrectionLevel: 'M' });
  }

  /**
   * Creates (once) the event's master web folio; stores it on the event.
   * Concurrent calls (prewarm, a photo and a video publishing at once, "Crear
   * folio") share one request, so the event never gets two web folios.
   */
  ensureEventFolio(eventId: string): Promise<EventFolioResult> {
    const running = this.folioRuns.get(eventId);
    if (running) return running;
    const run = this.loadOrCreateEventFolio(eventId).finally(() => {
      this.folioRuns.delete(eventId);
    });
    this.folioRuns.set(eventId, run);
    return run;
  }

  private async loadOrCreateEventFolio(eventId: string): Promise<EventFolioResult> {
    const event = this.repos.events.getById(eventId);
    if (!event) throw webError('El evento ya no existe.', 'Actualiza la lista.');
    const { siteUrl } = this.getConfig();

    if (event.webEventFolio) {
      const pageUrl = `${siteUrl}/f/${event.webEventFolio}`;
      return { eventFolio: event.webEventFolio, pageUrl, qrDataUrl: await this.qrDataUrl(pageUrl) };
    }

    const body = await this.fetchJson<EventApiResponse>('/api/event', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: event.name })
    });
    if (!body.ok || !body.eventFolio) {
      throw webError('La página no pudo crear el evento.', 'Reintenta más tarde.');
    }
    this.repos.events.update(eventId, { webEventFolio: body.eventFolio });
    const pageUrl = body.page ?? `${siteUrl}/f/${body.eventFolio}`;
    return { eventFolio: body.eventFolio, pageUrl, qrDataUrl: await this.qrDataUrl(pageUrl) };
  }

  /**
   * Publishes a session's final image; returns folio + page + QR. `force`
   * uploads again even if it was published before (Repetir foto): the web
   * derives the folio from the session id, so the SAME folio/QR points at the
   * new photo — but the web overwrites that folio's record, which its CDN may
   * keep serving for a few minutes (the operator is told so).
   */
  publishSessionFinal(sessionId: string, force = false): Promise<WebPublishResult> {
    return this.publishSession(sessionId, { force, reuseRowId: null });
  }

  /** Publishes a recorded/imported video; returns folio + page + QR. */
  publishVideo(videoId: string): Promise<WebPublishResult> {
    return this.publishVideoItem(videoId, { force: false, reuseRowId: null });
  }

  private async publishSession(sessionId: string, options: PublishOptions): Promise<WebPublishResult> {
    const session = this.repos.sessions.getById(sessionId);
    if (!session?.finalOutputPath) {
      throw webError('La sesión no tiene imagen final.', 'Completa la sesión primero.');
    }
    const finalOutputPath = session.finalOutputPath;
    return this.track(mediaKey('photo', sessionId), session.eventId, options.force, async () => {
      // Picked when the upload really starts, so a re-composition (Repetir foto)
      // that waited for an older upload sends the newest final. JPG first (GAP4-03).
      const outputs = this.repos.sessionOutputs.list({ where: 'session_id = ?', params: [sessionId] });
      const file = pickPublishFile(finalOutputPath, outputs, (rel) =>
        existsSync(this.storage.toAbsolute(rel))
      );
      if (!file) throw webError('La sesión no tiene imagen final.', 'Completa la sesión primero.');
      return this.publish(
        {
          eventId: session.eventId,
          sessionId,
          videoId: null,
          mediaType: 'photo',
          absPath: this.storage.toAbsolute(file.relativePath),
          contentType: file.contentType
        },
        options
      );
    });
  }

  private async publishVideoItem(videoId: string, options: PublishOptions): Promise<WebPublishResult> {
    const video = this.repos.videos.getById(videoId);
    if (!video) throw webError('El video ya no existe.', 'Actualiza la lista.');
    return this.track(mediaKey('video', videoId), video.eventId, options.force, async () => {
      const abs = this.storage.toAbsolute(video.filePath);
      const ext = abs.split('.').pop()?.toLowerCase() ?? 'webm';
      const contentType = ext === 'mp4' ? 'video/mp4' : ext === 'mov' ? 'video/quicktime' : 'video/webm';
      this.assertUploadable(abs);
      return this.publish(
        { eventId: video.eventId, sessionId: null, videoId, mediaType: 'video', absPath: abs, contentType },
        options
      );
    });
  }

  /**
   * Runs `run` as THE upload of one media item. A plain repeat call while it is
   * running gets the same promise (no duplicate upload, no second queue row); a
   * forced call (newer local version) waits for it and then uploads again.
   */
  private track(
    key: string,
    eventId: string,
    force: boolean,
    run: () => Promise<WebPublishResult>
  ): Promise<WebPublishResult> {
    const running = this.inFlight.get(key);
    if (running && !force) return running.promise;
    const promise = running ? running.promise.then(ignore, ignore).then(run) : run();
    const entry: InFlightUpload = { eventId, promise };
    this.inFlight.set(key, entry);
    const release = (): void => {
      if (this.inFlight.get(key) === entry) this.inFlight.delete(key);
    };
    promise.then(release, release);
    return promise;
  }

  /** Uploads running right now for an event, and whether a retry is running. */
  uploadActivity(eventId: string): WebUploadActivity {
    let inFlight = 0;
    for (const entry of this.inFlight.values()) {
      if (entry.eventId === eventId) inFlight += 1;
    }
    return { inFlight, retrying: this.retryRuns.has(eventId) };
  }

  private async publish(input: PublishInput, options: PublishOptions): Promise<WebPublishResult> {
    if (!existsSync(input.absPath)) {
      throw webError('No se encontró el archivo a subir.', 'Verifica la carpeta de datos.');
    }
    // Reuse a previous successful upload (idempotent: one folio per media).
    const prior = options.force
      ? undefined
      : this.repos.webUploads.list({
          where:
            input.mediaType === 'photo'
              ? "session_id = ? AND status = 'done'"
              : "video_id = ? AND status = 'done'",
          params: [input.mediaType === 'photo' ? input.sessionId : input.videoId],
          orderBy: 'created_at DESC',
          limit: 1
        })[0];
    if (prior?.folio && prior.pageUrl && prior.mediaUrl) {
      return {
        uploadId: prior.id,
        folio: prior.folio,
        pageUrl: prior.pageUrl,
        mediaUrl: prior.mediaUrl,
        qrDataUrl: await this.qrDataUrl(prior.pageUrl)
      };
    }

    const { eventFolio } = await this.ensureEventFolio(input.eventId);
    const upload = this.openUploadRow(input, options.reuseRowId);

    try {
      const bytes = readFileSync(input.absPath);
      // Vercel caps each request body at ~4.5 MB, so large files (videos, big
      // finals) upload directly to Blob with a client token instead.
      const clientRef = input.sessionId ?? input.videoId ?? '';
      const body =
        bytes.length > SIMPLE_UPLOAD_LIMIT
          ? await this.uploadDirect(eventFolio, input, bytes, clientRef)
          : await this.uploadSimple(eventFolio, input, bytes, clientRef);
      if (!body.ok || !body.folio || !body.page || !body.url) {
        throw webError('La página rechazó la subida.', 'Reintenta desde "Página web".');
      }
      this.patchUploadRow(upload.id, {
        folio: body.folio,
        pageUrl: body.page,
        mediaUrl: body.url,
        status: 'done',
        errorMessage: null
      });
      if (options.force) this.dropSupersededDoneRows(input, upload.id);
      return {
        uploadId: upload.id,
        folio: body.folio,
        pageUrl: body.page,
        mediaUrl: body.url,
        qrDataUrl: await this.qrDataUrl(body.page)
      };
    } catch (err) {
      const appErr =
        err instanceof AppError ? err : webError('Falló la subida.', 'Reintenta más tarde.');
      this.patchUploadRow(upload.id, { status: 'failed', errorMessage: appErr.userMessage });
      logError(appErr);
      throw appErr;
    }
  }

  /** Queue row for this attempt: the retried row when it still exists, else a new one. */
  private openUploadRow(input: PublishInput, reuseRowId: string | null): WebUploadRecord {
    const reused = reuseRowId ? this.repos.webUploads.getById(reuseRowId) : null;
    if (reused) {
      return this.repos.webUploads.update(reused.id, { status: 'pending', errorMessage: null });
    }
    return this.repos.webUploads.create({
      eventId: input.eventId,
      sessionId: input.sessionId,
      videoId: input.videoId,
      mediaType: input.mediaType,
      folio: null,
      pageUrl: null,
      mediaUrl: null,
      status: 'pending',
      errorMessage: null
    });
  }

  /**
   * A forced re-publish (Repetir foto) replaced this media on the web under the
   * same folio: its older 'done' rows describe the old copy, so they go — the
   * list then shows each photo once.
   */
  private dropSupersededDoneRows(input: PublishInput, keepId: string): void {
    const older = this.repos.webUploads.list({
      where:
        input.mediaType === 'photo'
          ? "session_id = ? AND status = 'done' AND id != ?"
          : "video_id = ? AND status = 'done' AND id != ?",
      params: [input.mediaType === 'photo' ? input.sessionId : input.videoId, keepId]
    });
    for (const row of older) this.repos.webUploads.delete(row.id);
  }

  /**
   * Updates a queue row only if it still exists, so a row removed meanwhile can
   * never turn a finished upload into "row not found" (MAIN-04) nor hide the
   * real upload error.
   */
  private patchUploadRow(id: string, patch: Partial<WebUploadCreate>): void {
    if (!this.repos.webUploads.getById(id)) return;
    this.repos.webUploads.update(id, patch);
  }

  private async uploadSimple(
    eventFolio: string,
    input: { mediaType: 'photo' | 'video'; absPath: string; contentType: string },
    bytes: Buffer,
    clientRef: string
  ): Promise<UploadApiResponse> {
    const form = new FormData();
    form.append('eventFolio', eventFolio);
    form.append('type', input.mediaType);
    form.append('name', basename(input.absPath));
    form.append('clientRef', clientRef);
    form.append(
      'file',
      new Blob([new Uint8Array(bytes)], { type: input.contentType }),
      basename(input.absPath)
    );
    return this.fetchJson<UploadApiResponse>('/api/upload', { method: 'POST', body: form });
  }

  /**
   * Direct-to-Blob upload for large media (videos, big finals). The web issues
   * a short-lived client token (/api/blob-token, key validated) and the file
   * goes straight to Vercel Blob — no 4.5 MB serverless limit. The media is
   * then registered (/api/register-media) to obtain its folio.
   */
  private async uploadDirect(
    eventFolio: string,
    input: { mediaType: 'photo' | 'video'; absPath: string; contentType: string },
    bytes: Buffer,
    clientRef: string
  ): Promise<UploadApiResponse> {
    const { siteUrl, apiKey } = this.getConfig();
    const name = basename(input.absPath);
    const ext = name.split('.').pop()?.toLowerCase() ?? (input.mediaType === 'video' ? 'webm' : 'png');
    const rand = Math.random().toString(36).slice(2, 8);
    const pathname = `media/${eventFolio}/${Date.now()}-${rand}.${ext}`;

    let blobUrl: string;
    let blobPathname: string;
    try {
      const { upload } = await import('@vercel/blob/client');
      const result = await upload(pathname, new Blob([new Uint8Array(bytes)], { type: input.contentType }), {
        access: 'public',
        handleUploadUrl: `${siteUrl}/api/blob-token`,
        clientPayload: JSON.stringify({ apiKey }),
        multipart: bytes.length > 8_000_000,
        contentType: input.contentType
      });
      blobUrl = result.url;
      blobPathname = result.pathname;
    } catch (err) {
      throw webError(
        'No se pudo subir el archivo grande.',
        'Revisa tu internet y reintenta desde "Página web".',
        `${DIRECT_UPLOAD_FAILED}: ${String(err)}`
      );
    }

    return this.fetchJson<UploadApiResponse>('/api/register-media', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        eventFolio,
        type: input.mediaType,
        name,
        url: blobUrl,
        key: blobPathname,
        clientRef
      })
    });
  }

  listUploads(eventId: string): WebUploadRecord[] {
    return this.repos.webUploads.list({
      where: 'event_id = ?',
      params: [eventId],
      orderBy: 'created_at DESC'
    });
  }

  /**
   * "Reintentar pendientes": re-sends the event's failed uploads and the
   * 'pending' ones that are stale (older than STALE_PENDING_MS) — never media
   * uploading right now (MAIN-04). A second call while it runs returns the
   * running retry instead of starting another one.
   */
  retryPending(eventId: string): Promise<WebRetryResult> {
    const running = this.retryRuns.get(eventId);
    if (running) return running;
    const run = this.runRetry(eventId).finally(() => {
      this.retryRuns.delete(eventId);
    });
    this.retryRuns.set(eventId, run);
    return run;
  }

  /**
   * Re-sends the candidates one by one. Stale rows that need no upload are
   * cleared first; after the first connection failure the rest are left for a
   * later click instead of waiting N × 60 s on a dead network.
   */
  private async runRetry(eventId: string): Promise<WebRetryResult> {
    const rows = this.repos.webUploads.list({ where: 'event_id = ?', params: [eventId] });
    const candidates = selectRetryCandidates(rows, {
      nowMs: Date.now(),
      staleMs: STALE_PENDING_MS,
      inFlight: new Set(this.inFlight.keys())
    });
    let retried = 0;
    let succeeded = 0;
    let cleaned = 0;
    let skippedOffline = 0;
    let offline = false;
    let busy = this.uploadActivity(eventId).inFlight;
    for (const candidate of candidates) {
      // A guest upload of this media may have started while we were busy.
      if (this.inFlight.has(candidate.key)) {
        busy += 1;
        continue;
      }
      if (this.clearWithoutUpload(candidate)) {
        cleaned += 1;
        continue;
      }
      if (offline) {
        skippedOffline += 1;
        continue;
      }
      retried += 1;
      const outcome = await this.retryOne(candidate);
      if (outcome === 'published') succeeded += 1;
      else if (outcome === 'offline') offline = true;
    }
    return { retried, succeeded, inFlight: busy, cleaned, skippedOffline };
  }

  /**
   * Clears a candidate's rows when no upload can or should happen: a later
   * upload already published it, or its session/video no longer exists (e.g.
   * "Repetir sesión" after a failed upload — web_uploads has no FK to sessions).
   * True when it handled the candidate.
   */
  private clearWithoutUpload(candidate: RetryCandidate): boolean {
    const mediaGone =
      candidate.mediaType === 'photo'
        ? !this.repos.sessions.getById(candidate.mediaId)
        : !this.repos.videos.getById(candidate.mediaId);
    if (!candidate.alreadyPublished && !mediaGone) return false;
    for (const id of [candidate.reuseRowId, ...candidate.dropRowIds]) {
      this.repos.webUploads.delete(id);
    }
    return true;
  }

  /** Re-sends one media item, reusing its newest queue row. */
  private async retryOne(candidate: RetryCandidate): Promise<RetryOutcome> {
    for (const id of candidate.dropRowIds) this.repos.webUploads.delete(id);
    const options: PublishOptions = { force: candidate.force, reuseRowId: candidate.reuseRowId };
    try {
      if (candidate.mediaType === 'photo') await this.publishSession(candidate.mediaId, options);
      else await this.publishVideoItem(candidate.mediaId, options);
      return 'published';
    } catch (err) {
      // Failed before reaching the row (no internet for the event folio, missing
      // file…): record why, so the row does not stay "pending" forever.
      const row = this.repos.webUploads.getById(candidate.reuseRowId);
      if (row && row.status !== 'done') {
        const message = err instanceof AppError ? err.userMessage : 'Falló la subida.';
        this.patchUploadRow(row.id, { status: 'failed', errorMessage: message });
      }
      return isConnectionFailure(err) ? 'offline' : 'failed';
    }
  }

  /** File size guard so huge videos do not hang the booth (Vercel limit ~50MB). */
  assertUploadable(absPath: string): void {
    const size = statSync(absPath).size;
    const MAX = 500 * 1024 * 1024;
    if (size > MAX) {
      throw webError(
        'El video es demasiado grande para subirlo (máx ~500 MB).',
        'Graba clips más cortos o reduce la calidad.'
      );
    }
  }
}
