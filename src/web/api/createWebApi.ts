import type { PhotoBoothApi } from '@shared/types/api';
import { webContext, type ContextProvider } from '../context';
import { backupApi } from './backup';
import { appApi, cameraApi, dbApi, licenseApi, settingsApi, storageApi } from './core';
import { diagnosticsApi } from './diagnostics';
import { displayApi, liveApi, remoteApi } from './display';
import { eventsApi } from './events';
import { brandingApi } from './media';
import { notYet } from './notYet';
import { printApi } from './print';
import { printTemplatesApi } from './printTemplates';
import { historyApi, qrApi, sessionsApi } from './sessions';
import { templatesApi } from './templates';
import { webApi } from './web';

export { NOT_YET } from './notYet';

/**
 * Builds the browser implementation of window.photoBooth. `satisfies` makes
 * typecheck:pwa fail as soon as src/shared/types/api.ts gains a namespace (or an
 * implemented namespace gains a method) that the web build does not provide.
 * `provide` is the IndexedDB-backed context; specs pass an isolated one.
 */
export function createWebApi(provide: ContextProvider = webContext): PhotoBoothApi {
  return {
    app: appApi(provide),
    settings: settingsApi(provide),
    storage: storageApi(provide),
    db: dbApi(provide),
    events: eventsApi(provide),
    templates: templatesApi(provide),
    printTemplates: printTemplatesApi(provide),
    sessions: sessionsApi(provide),
    camera: cameraApi(provide),
    qr: qrApi(provide),
    print: printApi(provide),
    history: historyApi(provide),
    diagnostics: diagnosticsApi(provide),
    branding: brandingApi(provide),
    license: licenseApi(provide),
    backup: backupApi(provide),
    web: webApi(provide),
    videos: notYet('videos'),
    videoTemplates: notYet('videoTemplates'),
    display: displayApi(),
    live: liveApi(),
    remote: remoteApi()
  } satisfies PhotoBoothApi;
}
