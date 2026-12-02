import type { WebDb, WebUploadWebRecord } from '../db/schema';
import { rowKey } from './uploadRows';

/**
 * Media still waiting to reach the folio website, across every event: one per photo
 * or video whose newest upload row is not 'done' (older failed rows of a media that
 * was published later do not count). Feeds the status pill and Diagnóstico.
 */
export async function pendingUploadCount(db: WebDb): Promise<number> {
  const newest = new Map<string, WebUploadWebRecord>();
  for (const row of await db.getAll('webUploads')) {
    const key = rowKey(row);
    if (!key) continue;
    const kept = newest.get(key);
    if (!kept || row.createdAt > kept.createdAt || (row.createdAt === kept.createdAt && row.updatedAt > kept.updatedAt)) {
      newest.set(key, row);
    }
  }
  return [...newest.values()].filter((row) => row.status !== 'done').length;
}
