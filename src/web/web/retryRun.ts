import { selectRetryCandidates, type RetryCandidate } from '@main/services/web/uploadQueue';
import type { WebRetryResult, WebUploadActivity } from '@shared/types/web';
import type { WebDb, WebUploadWebRecord } from '../db/schema';
import { failureKind, isConnectionFailure } from './folioClient';
import type { PublishOptions, WebUploadQueue } from './uploadQueue';
import { isDue, isLeased, rowKey } from './uploadRows';

/**
 * "Reintentar pendientes" (manual, ignores the backoff) and the automatic drain of
 * the operator window's retry loop (honours it), on the desktop's pure selection
 * rules (selectRetryCandidates). A media held by an upload — in this window or
 * leased by another one — is never touched.
 */

type Outcome = 'published' | 'failed' | 'offline' | 'auth';

interface RunReport {
  result: WebRetryResult;
  /** The run stopped at a connection failure or a refused key: the next ones would fail the same way. */
  stopped: boolean;
}

/** Newest row first by updatedAt, as selectRetryCandidates orders them. */
const newestFirst = (a: WebUploadWebRecord, b: WebUploadWebRecord): number =>
  b.updatedAt.localeCompare(a.updatedAt) || b.createdAt.localeCompare(a.createdAt);

export class WebRetryRunner {
  private readonly queue: WebUploadQueue;
  private readonly db: WebDb;
  private readonly now: () => number;
  private readonly runs = new Map<string, Promise<RunReport>>();

  constructor(queue: WebUploadQueue, db: WebDb, now: () => number = Date.now) {
    this.queue = queue;
    this.db = db;
    this.now = now;
  }

  /** Uploads running right now for an event, and whether a retry runs (WebScreen polls it). */
  activity(eventId: string): WebUploadActivity {
    return { inFlight: this.queue.inFlightCount(eventId), retrying: this.runs.has(eventId) };
  }

  /** Manual "Reintentar pendientes": a click during a run waits for it, then runs once more. */
  async retryPending(eventId: string): Promise<WebRetryResult> {
    return (await this.runOnce(eventId, false)).result;
  }

  private runOnce(eventId: string, honorSchedule: boolean): Promise<RunReport> {
    const running = this.runs.get(eventId);
    const run = (running ? running.then(() => undefined, () => undefined) : Promise.resolve()).then(() =>
      this.runRetry(eventId, honorSchedule)
    );
    this.runs.set(eventId, run);
    const release = (): void => {
      if (this.runs.get(eventId) === run) this.runs.delete(eventId);
    };
    run.then(release, release);
    return run;
  }

  /** Media keys to leave alone: held by an upload (busy), or not due yet (automatic runs only). */
  private exclusions(rows: WebUploadWebRecord[], honorSchedule: boolean): { busy: Set<string>; waiting: Set<string> } {
    const nowMs = this.now();
    const busy = new Set<string>();
    const inFlight = this.queue.inFlightKeys();
    const newest = new Map<string, WebUploadWebRecord>();
    for (const row of [...rows].sort(newestFirst)) {
      const key = rowKey(row);
      if (!key) continue;
      if (inFlight.has(key) || isLeased(row, nowMs)) busy.add(key);
      if ((row.status === 'pending' || row.status === 'failed') && !newest.has(key)) newest.set(key, row);
    }
    const waiting = new Set<string>();
    if (honorSchedule) for (const [key, row] of newest) if (!isDue(row, nowMs)) waiting.add(key);
    return { busy, waiting };
  }

  private async runRetry(eventId: string, honorSchedule: boolean): Promise<RunReport> {
    const rows = await this.db.getAllFromIndex('webUploads', 'eventId', eventId);
    const { busy, waiting } = this.exclusions(rows, honorSchedule);
    const candidates = selectRetryCandidates(rows, {
      nowMs: this.now(),
      // Never "fresh" by age (not even after a clock change): the lease (busy) decides instead.
      staleMs: Number.NEGATIVE_INFINITY,
      inFlight: new Set([...busy, ...waiting])
    });
    const result: WebRetryResult = { retried: 0, succeeded: 0, inFlight: busy.size, cleaned: 0, skippedOffline: 0 };
    let offline = false;
    let keyRefused = false;
    for (const candidate of candidates) {
      if (this.queue.inFlightKeys().has(candidate.key)) {
        result.inFlight += 1;
      } else if (await this.clearWithoutUpload(candidate)) {
        result.cleaned += 1;
      } else if (offline) {
        result.skippedOffline += 1;
      } else if (!keyRefused) {
        // After a refused key the rest are left queued: they wait for the new key (wakeAuthWaiting).
        result.retried += 1;
        const outcome = await this.retryOne(candidate);
        if (outcome === 'published') result.succeeded += 1;
        else if (outcome === 'offline') offline = true;
        else if (outcome === 'auth') keyRefused = true;
      }
    }
    return { result, stopped: offline || keyRefused };
  }

  /** Already published later, or the session/video is gone (Repetir sesión): only clear the rows. */
  private async clearWithoutUpload(candidate: RetryCandidate): Promise<boolean> {
    const store = candidate.mediaType === 'photo' ? 'sessions' : 'videos';
    const gone = (await this.db.getKey(store, candidate.mediaId)) === undefined;
    if (!candidate.alreadyPublished && !gone) return false;
    for (const id of [candidate.reuseRowId, ...candidate.dropRowIds]) await this.queue.rows.repo.delete(id);
    return true;
  }

  private async retryOne(candidate: RetryCandidate): Promise<Outcome> {
    for (const id of candidate.dropRowIds) await this.queue.rows.repo.delete(id);
    const options: PublishOptions = { force: candidate.force, reuseRowId: candidate.reuseRowId };
    try {
      if (candidate.mediaType === 'photo') await this.queue.publishSession(candidate.mediaId, options);
      else await this.queue.publishVideoItem(candidate.mediaId, options);
      return 'published';
    } catch (err) {
      // Failed before its row was opened (missing file, …): record why, with a backoff.
      if (!this.queue.isRecorded(err)) {
        const message = typeof err === 'object' && err !== null && 'userMessage' in err ? String(err.userMessage) : 'Falló la subida.';
        await this.queue.rows.markFailed(candidate.reuseRowId, err, message);
      }
      if (isConnectionFailure(err)) return 'offline';
      return failureKind(err) === 'auth' ? 'auth' : 'failed';
    }
  }

  /**
   * Automatic drain (retry loop): due rows of every event, then completed browser
   * sessions of web-enabled events that never got a row. Stops at the first
   * connection failure or refused key; nothing runs while the device is offline or unconfigured.
   */
  async drainDue(): Promise<void> {
    if (!this.queue.isReady() || !this.queue.client.isOnline()) return;
    const open = [
      ...(await this.db.getAllFromIndex('webUploads', 'status', 'pending')),
      ...(await this.db.getAllFromIndex('webUploads', 'status', 'failed'))
    ];
    for (const eventId of new Set(open.map((row) => row.eventId))) {
      if ((await this.runOnce(eventId, true)).stopped) return;
    }
    await this.reconcile();
  }

  /**
   * Sessions completed IN THIS BROWSER (origin 'web') with a final and no upload row
   * yet, that were composed while their event had web upload ON (publishOnWeb): the
   * renderer meant to publish them. Photos taken with upload off (a rehearsal) are
   * never published by turning it on later; the operator can still publish one by hand.
   */
  async reconcile(): Promise<void> {
    const events = (await this.db.getAllFromIndex('events', 'status', 'active')).filter((e) => e.webUploadEnabled === 1);
    for (const event of events) {
      const rows = await this.db.getAllFromIndex('webUploads', 'eventId', event.id);
      const queued = new Set(rows.map((row) => row.sessionId));
      const sessions = (await this.db.getAllFromIndex('sessions', 'eventId', event.id))
        .filter((s) => s.origin === 'web' && s.publishOnWeb === true && s.status === 'completed' && s.finalOutputPath && !queued.has(s.id))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      for (const session of sessions) {
        try {
          await this.queue.publishSession(session.id, { force: false, reuseRowId: null });
        } catch (err) {
          // No network, or a wrong key: the rest would fail the same way; next tick (or the new key) resumes.
          if (isConnectionFailure(err) || failureKind(err) === 'auth') return;
        }
      }
    }
  }
}
