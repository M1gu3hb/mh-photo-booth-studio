import type { SessionOutputRecord, WebMediaType, WebUploadRecord } from '@shared/types/entities';

/**
 * A 'pending' row younger than this may still be uploading (in this or a
 * just-crashed run), so "Reintentar pendientes" leaves it alone. Longer than
 * the 60 s request timeout plus the event-folio request.
 */
export const STALE_PENDING_MS = 3 * 60_000;

/** Registry key of one media item ('photo:<sessionId>' | 'video:<videoId>'). */
export function mediaKey(mediaType: WebMediaType, mediaId: string): string {
  return `${mediaType}:${mediaId}`;
}

/** One media item "Reintentar pendientes" should act on. */
export interface RetryCandidate {
  key: string;
  mediaType: WebMediaType;
  mediaId: string;
  /** Newest retryable row: reused (pending → done/failed) instead of re-created. */
  reuseRowId: string;
  /** Older retryable rows of the same media, superseded by the retry. */
  dropRowIds: string[];
  /** A newer local version (Repetir foto) must replace an older published one. */
  force: boolean;
  /** Already published after these failures: only clean the stale rows, no upload. */
  alreadyPublished: boolean;
}

export interface RetrySelectionOptions {
  nowMs: number;
  staleMs: number;
  /** Media keys being uploaded right now in this process — never touched. */
  inFlight: ReadonlySet<string>;
}

function stamp(row: WebUploadRecord): number {
  const parsed = Date.parse(row.updatedAt || row.createdAt);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function mediaIdOf(row: WebUploadRecord): string | null {
  return row.mediaType === 'video' ? row.videoId : row.sessionId;
}

function newest(rows: WebUploadRecord[]): WebUploadRecord | undefined {
  return [...rows].sort((a, b) => stamp(b) - stamp(a) || b.createdAt.localeCompare(a.createdAt))[0];
}

/**
 * Picks what a retry may re-send (MAIN-04 / GAP4-07): 'failed' rows, and
 * 'pending' rows older than `staleMs`, of media NOT uploading right now. A
 * media with a fresh 'pending' row is skipped entirely (it may still finish).
 * Oldest media first. Pure — the DB rows come in, decisions come out.
 */
export function selectRetryCandidates(
  rows: WebUploadRecord[],
  options: RetrySelectionOptions
): RetryCandidate[] {
  const groups = new Map<string, WebUploadRecord[]>();
  for (const row of rows) {
    const id = mediaIdOf(row);
    if (!id) continue; // cannot be re-sent without its session/video
    const key = mediaKey(row.mediaType, id);
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }

  const candidates: { candidate: RetryCandidate; oldest: number }[] = [];
  for (const [key, group] of groups) {
    if (options.inFlight.has(key)) continue;
    const isFresh = (r: WebUploadRecord) =>
      r.status === 'pending' && options.nowMs - stamp(r) < options.staleMs;
    if (group.some(isFresh)) continue;

    const retryable = group.filter((r) => r.status === 'failed' || r.status === 'pending');
    const latestRetry = newest(retryable);
    if (!latestRetry) continue;
    const latestDone = newest(group.filter((r) => r.status === 'done'));
    const force = Boolean(latestDone && stamp(latestRetry) > stamp(latestDone));
    const first = group[0];
    if (!first) continue;
    const mediaId = mediaIdOf(first) ?? '';

    candidates.push({
      oldest: Math.min(...retryable.map(stamp)),
      candidate: {
        key,
        mediaType: first.mediaType,
        mediaId,
        reuseRowId: latestRetry.id,
        dropRowIds: retryable.filter((r) => r.id !== latestRetry.id).map((r) => r.id),
        force,
        alreadyPublished: Boolean(latestDone) && !force
      }
    });
  }
  return candidates.sort((a, b) => a.oldest - b.oldest).map((c) => c.candidate);
}

/** File + MIME a session publishes to the web. */
export interface PublishFile {
  relativePath: string;
  contentType: string;
}

/**
 * GAP4-03: publish final.jpg (~0.4 MB) instead of final.png (~2.9 MB) — the
 * same composed image, ~7× less data per guest. Falls back to the session's
 * final PNG when the JPG row/file is missing (older sessions).
 */
export function pickPublishFile(
  finalOutputPath: string | null,
  outputs: SessionOutputRecord[],
  exists: (relativePath: string) => boolean
): PublishFile | null {
  const jpg = outputs.find(
    (o) => o.outputType !== 'thumbnail' && (o.format ?? '').toLowerCase() === 'jpg'
  );
  if (jpg && exists(jpg.filePath)) {
    return { relativePath: jpg.filePath, contentType: 'image/jpeg' };
  }
  if (!finalOutputPath) return null;
  const isJpeg = /\.jpe?g$/i.test(finalOutputPath);
  return { relativePath: finalOutputPath, contentType: isJpeg ? 'image/jpeg' : 'image/png' };
}
