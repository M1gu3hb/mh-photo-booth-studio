import { mediaKey, STALE_PENDING_MS } from '@main/services/web/uploadQueue';
import { AppError } from '@shared/errors/appError';
import type { WebMediaType, WebUploadRecord } from '@shared/types/entities';
import { byField, Repo } from '../db/repo';
import type { WebDb, WebUploadWebRecord } from '../db/schema';
import { failureKind } from './folioClient';

/**
 * The web_uploads queue in IndexedDB. Besides the desktop columns, web rows carry
 * `attempts` and `nextAttemptAt` (final spec §4):
 * - 'pending' + nextAttemptAt in the future: an upload holds it (a lease, so another
 *   window or a crashed tab never double-sends; it expires after STALE_PENDING_MS).
 * - 'pending' + nextAttemptAt now/past: queued because the device was offline.
 * - 'failed' + a time: retried by the loop from then (backoff 1, 2, 5, 10 min).
 * - 'failed' + null: a wrong key (401); waits for a config change or a manual retry.
 */

/** Backoff after the 1st, 2nd, 3rd and later failures. */
export const BACKOFF_MINUTES: readonly number[] = [1, 2, 5, 10];

export function backoffMs(attempts: number): number {
  const step = BACKOFF_MINUTES[Math.min(Math.max(attempts, 1), BACKOFF_MINUTES.length) - 1] as number;
  return step * 60_000;
}

/** Media a queue row belongs to. */
export interface MediaRef {
  eventId: string;
  sessionId: string | null;
  videoId: string | null;
  mediaType: WebMediaType;
}

export const mediaIdOf = (row: Pick<WebUploadRecord, 'mediaType' | 'sessionId' | 'videoId'>): string | null =>
  row.mediaType === 'video' ? row.videoId : row.sessionId;

export const rowKey = (row: Pick<WebUploadRecord, 'mediaType' | 'sessionId' | 'videoId'>): string | null => {
  const id = mediaIdOf(row);
  return id ? mediaKey(row.mediaType, id) : null;
};

const timeOf = (iso: string | null | undefined): number | null => {
  if (iso === null || iso === undefined) return null;
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? null : parsed;
};

/** A 'pending' row an upload is holding right now. */
export function isLeased(row: WebUploadWebRecord, nowMs: number): boolean {
  const at = timeOf(row.nextAttemptAt);
  return row.status === 'pending' && at !== null && at > nowMs;
}

/** Whether the automatic loop may retry this row now. */
export function isDue(row: WebUploadWebRecord, nowMs: number): boolean {
  if (row.status === 'pending') return !isLeased(row, nowMs);
  if (row.status !== 'failed') return false;
  if (row.nextAttemptAt === null) return false; // 401: waits for the operator
  const at = timeOf(row.nextAttemptAt);
  return at === null || at <= nowMs;
}

/** The record the renderer gets: attempts and nextAttemptAt never leave storage. */
export function publicUpload(row: WebUploadWebRecord): WebUploadRecord {
  const { attempts: _attempts, nextAttemptAt: _next, ...upload } = row;
  return upload;
}

export class UploadRows {
  readonly repo: Repo<'webUploads'>;
  private readonly db: WebDb;
  private readonly now: () => number;

  constructor(db: WebDb, now: () => number) {
    this.db = db;
    this.now = now;
    this.repo = new Repo(db, 'webUploads', { module: 'app', notFoundMessage: 'La publicación ya no existe.' });
  }

  private iso(offsetMs = 0): string {
    return new Date(this.now() + offsetMs).toISOString();
  }

  private async forMedia(media: MediaRef): Promise<WebUploadWebRecord[]> {
    const id = mediaIdOf(media);
    if (!id) return [];
    return this.db.getAllFromIndex('webUploads', media.mediaType === 'video' ? 'videoId' : 'sessionId', id);
  }

  /** Newest 'done' row of the media (one folio per media: a later publish reuses it). */
  async latestDone(media: MediaRef): Promise<WebUploadWebRecord | null> {
    const done = (await this.forMedia(media)).filter((row) => row.status === 'done' && row.mediaType === media.mediaType);
    return done.sort(byField('createdAt', 'desc'))[0] ?? null;
  }

  /** The row of this attempt, leased: the retried row when it still exists, else a new one. */
  async open(media: MediaRef, reuseRowId: string | null): Promise<WebUploadWebRecord> {
    const lease = { status: 'pending' as const, errorMessage: null, nextAttemptAt: this.iso(STALE_PENDING_MS) };
    const reused = reuseRowId ? await this.patch(reuseRowId, lease) : null;
    if (reused) return reused;
    return this.repo.create({
      eventId: media.eventId,
      sessionId: media.sessionId,
      videoId: media.videoId,
      mediaType: media.mediaType,
      folio: null,
      pageUrl: null,
      mediaUrl: null,
      ...lease,
      attempts: 0
    });
  }

  /** Read-merge-write if the row still exists (it may have been removed meanwhile). */
  async patch(id: string, patch: Partial<WebUploadWebRecord>): Promise<WebUploadWebRecord | null> {
    try {
      return await this.repo.update(id, patch);
    } catch (err) {
      if (err instanceof AppError && err.code === 'NOT_FOUND') return null;
      throw err;
    }
  }

  markDone(id: string, result: { folio: string; pageUrl: string; mediaUrl: string }): Promise<unknown> {
    return this.patch(id, { ...result, status: 'done', errorMessage: null, nextAttemptAt: null });
  }

  /** Offline: the row stays 'pending' and is due as soon as the network is back. */
  markQueued(id: string, message: string): Promise<unknown> {
    return this.patch(id, { status: 'pending', errorMessage: message, nextAttemptAt: this.iso() });
  }

  /** 'failed' with the Spanish reason; a 401 waits for the operator, the rest back off. */
  async markFailed(id: string, err: unknown, message: string): Promise<void> {
    const row = await this.repo.get(id);
    if (!row) return;
    const attempts = (row.attempts ?? 0) + 1;
    const nextAttemptAt = failureKind(err) === 'auth' ? null : this.iso(backoffMs(attempts));
    await this.patch(id, { status: 'failed', errorMessage: message, attempts, nextAttemptAt });
  }

  /** After a forced re-publish (Repetir foto): older 'done' rows of the media describe the old copy. */
  async dropSupersededDone(media: MediaRef, keepId: string): Promise<void> {
    for (const row of await this.forMedia(media)) {
      if (row.status === 'done' && row.id !== keepId && row.mediaType === media.mediaType) await this.repo.delete(row.id);
    }
  }

  /** The event's rows, newest first (WebService.listUploads). */
  listForEvent(eventId: string): Promise<WebUploadWebRecord[]> {
    return this.repo.listByIndex('eventId', eventId, byField('createdAt', 'desc'));
  }

  /** A new key or site URL: rows waiting on a 401 become due again. Returns how many. */
  async wakeAuthWaiting(): Promise<number> {
    const failed = await this.db.getAllFromIndex('webUploads', 'status', 'failed');
    const waiting = failed.filter((row) => row.nextAttemptAt === null);
    for (const row of waiting) await this.patch(row.id, { nextAttemptAt: this.iso() });
    return waiting.length;
  }
}
