import { SETTING_KEYS } from '@shared/constants/settings';
import { SettingsService } from '@main/services/settings/SettingsService';
import type { SettingsRepository } from '@main/services/database/repositories';
import { FOLIO_SITE_URL } from './config';
import { KvSettings } from './db/kvSettings';
import { dbReady, type WebDb } from './db/schema';
import { seedPosePacks } from './db/seed';
import { attachLogStore } from './logging/logStore';
import { WebEventsService } from './services/eventsService';
import { WebPrintService } from './print/printService';
import { WebPrintTemplatesService } from './services/printTemplatesService';
import { WebQrService } from './services/qrService';
import { WebSessionsService } from './services/sessionsService';
import { WebTemplatesService } from './services/templatesService';
import { WebVideosService, WebVideoTemplatesService } from './services/videosService';
import { WebRetryRunner } from './web/retryRun';
import { WebUploadQueue, type UploadQueueDeps } from './web/uploadQueue';

/** Browser twin of the desktop AppContext (src/main/context.ts). */
export interface WebContext {
  db: WebDb;
  kv: KvSettings;
  settings: SettingsService;
  events: WebEventsService;
  templates: WebTemplatesService;
  qr: WebQrService;
  sessions: WebSessionsService;
  print: WebPrintService;
  printTemplates: WebPrintTemplatesService;
  videos: WebVideosService;
  videoTemplates: WebVideoTemplatesService;
  /** Folio website publishing (the desktop WebService) and its queue. */
  web: WebUploadQueue;
  webRetry: WebRetryRunner;
}

/** The publishing pair over one database; specs pass fake fetch/blob/clock deps. */
export function webPublishing(db: WebDb, kv: KvSettings, deps: UploadQueueDeps = {}): Pick<WebContext, 'web' | 'webRetry'> {
  const web = new WebUploadQueue(db, kv, deps);
  return { web, webRetry: new WebRetryRunner(web, db, deps.now) };
}

export type ContextProvider = () => Promise<WebContext>;

/**
 * Boot over an open database, in the order of src/main/bootstrap.ts: seed pose
 * packs → settings defaults → license. Then the web-only prefill of the public
 * folio site URL (never the API key, which only the operator types).
 */
export async function createWebContext(db: WebDb): Promise<WebContext> {
  const kv = await KvSettings.load(db);
  await seedPosePacks(db);
  // KvSettings has the exact method surface SettingsService uses (get/getAll/set,
  // synchronous, string values). SettingsRepository is a class with a private
  // SQLite handle, so it is not structurally assignable; this cast is the
  // documented adapter that lets the REAL desktop SettingsService run unchanged.
  // `satisfies` keeps the three signatures type-checked; kvSettings.spec checks that
  // every this.repo.<method> SettingsService calls exists on KvSettings.
  const settings = new SettingsService(
    (kv satisfies Pick<SettingsRepository, 'get' | 'getAll' | 'set'>) as unknown as SettingsRepository
  );
  settings.ensureDefaults();
  settings.ensureLicense();
  if (!kv.get(SETTING_KEYS.webSiteUrl)) kv.set(SETTING_KEYS.webSiteUrl, FOLIO_SITE_URL);
  await kv.flush();
  return {
    db,
    kv,
    settings,
    events: new WebEventsService(db, kv),
    templates: new WebTemplatesService(db),
    qr: new WebQrService(db),
    sessions: new WebSessionsService(db),
    print: new WebPrintService(db, settings),
    printTemplates: new WebPrintTemplatesService(db),
    videos: new WebVideosService(db),
    videoTemplates: new WebVideoTemplatesService(db),
    ...webPublishing(db, kv)
  };
}

let built: { from: Promise<WebDb>; context: Promise<WebContext> } | null = null;

/**
 * The app-wide context, built once per database connection. If the connection is
 * replaced (closed by another window, reopened), the context is rebuilt with it.
 */
export function webContext(): Promise<WebContext> {
  const connection = dbReady();
  if (!built || built.from !== connection) {
    // The replaced context's settings stop listening to other windows.
    built?.context.then(
      (old) => old.kv.close(),
      () => undefined
    );
    const context = connection.then(async (db) => {
      const ctx = await createWebContext(db);
      void attachLogStore(db).catch(() => undefined);
      return ctx;
    });
    built = { from: connection, context };
    context.catch(() => {
      if (built?.context === context) built = null;
    });
  }
  return built.context;
}
