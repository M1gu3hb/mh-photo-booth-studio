import { DEFAULT_BRANDING } from '@shared/constants/branding';
import type { DbStatus, PhotoBoothApi } from '@shared/types/api';
import type { AppInfo } from '@shared/types/app';
import type { AppSettings, UpdatableSettings } from '@shared/types/settings';
import { DATA_ROOT_LABEL } from '../config';
import { DB_VERSION } from '../db/schema';
import type { ContextProvider, WebContext } from '../context';
import { asCameraConfig, validateSettingsUpdate } from '../services/settingsRules';
import { call, callAfter } from './call';
import { notYetMethod } from './notYet';
import { run } from './run';

/** app, settings, storage, db, license and camera namespaces (final spec §5). */

function chromeVersion(): string {
  const brand = navigator.userAgentData?.brands.find((b) => /Chrom|Edge/.test(b.brand));
  return brand?.version ?? /(?:Chrome|CriOS)\/([\d.]+)/.exec(navigator.userAgent)?.[1] ?? 'unknown';
}

function platform(): AppInfo['platform'] {
  const source = `${navigator.userAgentData?.platform ?? ''} ${navigator.userAgent}`;
  if (/Windows/i.test(source)) return 'win32';
  if (/Android/i.test(source)) return 'android';
  if (/Mac/i.test(source)) return 'darwin';
  return 'linux';
}

export function appInfo(): AppInfo {
  return {
    productName: DEFAULT_BRANDING.productName,
    version: __PBS_APP_VERSION__,
    electronVersion: 'web',
    chromeVersion: chromeVersion(),
    nodeVersion: 'n/a',
    platform: platform(),
    environment: 'production'
  };
}

const isFullscreen = (): boolean => typeof document !== 'undefined' && document.fullscreenElement !== null;

/**
 * Enters or leaves fullscreen and resolves with the resulting state; never rejects.
 * Must be started synchronously from the click (user activation). Already
 * fullscreen → true without calling the API. Without activation the browser
 * refuses and the result is simply false (S5 adds the next-gesture retry).
 */
export function applyFullscreen(enabled: boolean): Promise<boolean> {
  if (typeof document === 'undefined') return Promise.resolve(false);
  try {
    if (enabled) {
      if (isFullscreen()) return Promise.resolve(true);
      return document.documentElement.requestFullscreen().then(isFullscreen, isFullscreen);
    }
    if (!isFullscreen()) return Promise.resolve(false);
    return document.exitFullscreen().then(isFullscreen, isFullscreen);
  } catch {
    return Promise.resolve(isFullscreen());
  }
}

function assembleSettings(ctx: WebContext): AppSettings {
  return { dataRoot: DATA_ROOT_LABEL, ...ctx.settings.getValues() };
}

export function appApi(provide: ContextProvider): PhotoBoothApi['app'] {
  return {
    getInfo: () => call(provide, 'app', () => appInfo()),
    setFullscreen: (enabled) => callAfter(applyFullscreen(enabled === true), provide, 'app', (isOn) => isOn)
  };
}

export function settingsApi(provide: ContextProvider): PhotoBoothApi['settings'] {
  return {
    get: () => call(provide, 'settings', assembleSettings),
    update: (raw) => {
      let partial: UpdatableSettings;
      try {
        partial = validateSettingsUpdate(raw);
      } catch (err) {
        return run('settings', () => {
          throw err;
        });
      }
      // Fullscreen applies immediately, as on desktop; started inside the toggle's click.
      const applied =
        partial.fullscreenDefault === undefined ? Promise.resolve(false) : applyFullscreen(partial.fullscreenDefault);
      return callAfter(applied, provide, 'settings', (_isOn, ctx) => {
        ctx.settings.update(partial);
        return assembleSettings(ctx);
      });
    }
  };
}

export function storageApi(provide: ContextProvider): PhotoBoothApi['storage'] {
  return {
    getDataRoot: () => call(provide, 'storage', () => DATA_ROOT_LABEL),
    // The browser keeps everything in the app's own storage; there is no folder to choose.
    pickDataRoot: notYetMethod('storage', 'pickDataRoot'),
    setDataRoot: notYetMethod('storage', 'setDataRoot')
  };
}

export function dbApi(provide: ContextProvider): PhotoBoothApi['db'] {
  return {
    status: () =>
      call(
        provide,
        'database',
        async (ctx): Promise<DbStatus> => ({
          schemaVersion: DB_VERSION,
          dataRoot: DATA_ROOT_LABEL,
          posePackCount: await ctx.db.count('posePacks')
        })
      )
  };
}

export function licenseApi(provide: ContextProvider): PhotoBoothApi['license'] {
  return { status: () => call(provide, 'app', (ctx) => ctx.settings.getLicense()) };
}

export function cameraApi(provide: ContextProvider): PhotoBoothApi['camera'] {
  return {
    getConfig: () => call(provide, 'camera', (ctx) => ctx.settings.getCameraConfig()),
    setConfig: (raw) =>
      call(provide, 'camera', (ctx) => {
        const config = asCameraConfig(raw);
        ctx.settings.setCameraConfig(config);
        return config;
      })
  };
}
