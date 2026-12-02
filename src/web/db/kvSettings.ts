import { AppError } from '@shared/errors/appError';
import type { SettingRecord } from '@shared/types/entities';
import { storageError } from '../files/fileStore';
import type { WebDb } from './schema';

function writeFailed(cause: unknown): AppError {
  return (
    storageError(cause) ??
    new AppError({
      code: 'SETTINGS_WRITE_FAILED',
      message: `Settings write failed: ${cause instanceof Error ? cause.message : String(cause)}`,
      userMessage: 'No se pudo guardar la configuración en el navegador.',
      action: 'Revisa el espacio libre del equipo y recarga la app (F5).',
      severity: 'high',
      module: 'settings'
    })
  );
}

/** One committed settings write, as announced to the other windows. */
interface SettingChange {
  key: string;
  value: string;
}

function isSettingChange(data: unknown): data is SettingChange {
  const change = data as Partial<SettingChange> | null;
  return typeof change === 'object' && change !== null && typeof change.key === 'string' && typeof change.value === 'string';
}

/**
 * Same-origin channel shared by every window of the app on this database (the
 * installed PWA, a browser tab, the #/publico popup). Null where BroadcastChannel
 * does not exist. In Node (specs) it is unref'd so it never keeps the process alive.
 */
function openChannel(dbName: string, onChange: (change: SettingChange) => void): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  const channel = new BroadcastChannel(`pbs-settings:${dbName}`);
  channel.onmessage = (message: MessageEvent<unknown>) => {
    if (isSettingChange(message.data)) onChange(message.data);
  };
  (channel as BroadcastChannel & { unref?: () => void }).unref?.();
  return channel;
}

/**
 * Synchronous key/value settings with the method surface of the desktop
 * SettingsRepository (get / getAll / set), so the real SettingsService runs on it
 * unchanged. Values live in a Map loaded once at boot; set() updates the Map at
 * once and writes through to the IndexedDB 'settings' store in order. Callers
 * await flush() after mutating calls (the API wrapper does it for every call) so a
 * failed write reaches the operator instead of being lost.
 *
 * Multi-window: on desktop the main process is the single source of truth; here
 * each window has its own Map. Every committed write is announced on a
 * BroadcastChannel and applied by the other windows, and a window that becomes
 * visible re-reads the store as a safety net. So the active event, branding and
 * the API key never go stale in a second window.
 */
export class KvSettings {
  private readonly db: WebDb;
  private readonly values: Map<string, string>;
  private readonly channel: BroadcastChannel | null;
  private writes: Promise<void> = Promise.resolve();
  private failure: unknown = null;
  /** Bumped by every local set and every applied remote change; refresh() uses it to never apply a stale read. */
  private revision = 0;
  private readonly onVisible = (): void => {
    if (document.visibilityState === 'visible') void this.refresh().catch(() => undefined);
  };

  private constructor(db: WebDb, values: Map<string, string>) {
    this.db = db;
    this.values = values;
    this.channel = openChannel(db.name, (change) => this.apply(change));
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this.onVisible);
  }

  static async load(db: WebDb): Promise<KvSettings> {
    const rows = await db.getAll('settings');
    return new KvSettings(db, new Map(rows.map((row) => [row.key, row.value])));
  }

  private apply({ key, value }: SettingChange): void {
    this.values.set(key, value);
    this.revision += 1;
  }

  /** Tells the other windows; never throws (a closed channel only means nobody listens). */
  private announce(change: SettingChange): void {
    try {
      this.channel?.postMessage(change);
    } catch {
      // Best effort: the other windows also re-read the store when they become visible.
    }
  }

  get(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  getAll(): Record<string, string> {
    return Object.fromEntries(this.values);
  }

  set(key: string, value: string): void {
    this.values.set(key, value);
    this.revision += 1;
    const record: SettingRecord = { key, value, updatedAt: new Date().toISOString() };
    this.writes = this.writes
      .then(() => this.db.put('settings', record))
      .then(
        // Announced only once committed, so other windows never see a value the store lacks.
        () => this.announce({ key, value }),
        (err: unknown) => {
          this.failure ??= err;
        }
      );
  }

  /** Resolves once every queued write is stored; rejects (once) if any of them failed. */
  async flush(): Promise<void> {
    await this.writes;
    if (this.failure !== null) {
      const cause = this.failure;
      this.failure = null;
      throw writeFailed(cause);
    }
  }

  /**
   * Re-reads the store (another window may have written while this one was hidden
   * or a message was missed). Skipped when anything changed during the read, since
   * that change is newer than what was read.
   */
  async refresh(): Promise<void> {
    const revision = this.revision;
    await this.writes;
    const rows = await this.db.getAll('settings');
    if (revision !== this.revision) return;
    for (const row of rows) this.values.set(row.key, row.value);
  }

  /** Stops listening to other windows (the connection was replaced or closed). */
  close(): void {
    this.channel?.close();
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.onVisible);
  }
}
