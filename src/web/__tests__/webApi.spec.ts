import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SETTING_KEYS } from '@shared/constants/settings';
import type { PhotoBoothApi } from '@shared/types/api';
import type { EventInput } from '@shared/types/events';
import { createWebApi } from '../api/createWebApi';
import { DATA_ROOT_LABEL, FOLIO_SITE_URL } from '../config';
import { createWebContext, type WebContext } from '../context';
import { dbReady, openWebDb } from '../db/schema';
import { getBlob, putFile } from '../files/fileStore';

const EVENT: EventInput = {
  name: 'Boda Ana y Luis',
  eventType: 'boda',
  eventDate: null,
  clientReference: null,
  templateId: null,
  defaultPhotoCount: 3,
  defaultCopies: 1,
  qrEnabled: true,
  qrLink: 'https://example.com/galeria',
  enablePhotos: true,
  enableVideos: false,
  webUploadEnabled: false,
  videoTemplateId: null
};

function unwrap<T>(result: { ok: true; data: T } | { ok: false; error: { userMessage: string } }): T {
  if (!result.ok) throw new Error(result.error.userMessage);
  return result.data;
}

describe('web API: app, settings, storage, db, license, camera, branding, qr', () => {
  let ctx: WebContext;
  let api: PhotoBoothApi;

  beforeEach(async () => {
    ctx = await createWebContext(await openWebDb(`api-${randomUUID()}`));
    api = createWebApi(() => Promise.resolve(ctx));
  });

  afterEach(() => ctx.db.close());

  it('boots like bootstrap.ts: defaults, license, seed, and the public site URL (never an API key)', async () => {
    expect(unwrap(await api.settings.get())).toEqual({
      dataRoot: DATA_ROOT_LABEL,
      soundEnabled: true,
      fullscreenDefault: false,
      defaultCountdownSeconds: 3,
      language: 'es'
    });
    expect(unwrap(await api.license.status())).toMatchObject({
      installationName: 'Jardines Club Hípico',
      edition: 'standard',
      blocking: false
    });
    expect(unwrap(await api.db.status())).toEqual({ schemaVersion: 1, dataRoot: DATA_ROOT_LABEL, posePackCount: 7 });
    expect(ctx.kv.get(SETTING_KEYS.webSiteUrl)).toBe(FOLIO_SITE_URL);
    expect(ctx.kv.get(SETTING_KEYS.webApiKey)).toBeNull();
  });

  it('keeps an operator-set site URL and the license date across a reload', async () => {
    ctx.kv.set(SETTING_KEYS.webSiteUrl, 'https://otra.example.com');
    const activatedAt = unwrap(await api.license.status()).activatedAt;
    const name = ctx.db.name;
    ctx.db.close();
    ctx = await createWebContext(await openWebDb(name));
    expect(ctx.kv.get(SETTING_KEYS.webSiteUrl)).toBe('https://otra.example.com');
    expect(ctx.settings.getLicense().activatedAt).toBe(activatedAt);
    expect(await ctx.db.count('posePacks')).toBe(7);
  });

  it('settings.update validates with the desktop messages and persists', async () => {
    for (const bad of [null, { soundEnabled: 'si' }, { fullscreenDefault: 1 }, { defaultCountdownSeconds: 4 }]) {
      const result = await api.settings.update(bad as never);
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.error).toMatchObject({
        code: 'INVALID_SETTINGS',
        userMessage: 'No se pudo guardar la configuración.',
        action: 'Revisa los valores e intenta de nuevo.',
        module: 'settings'
      });
    }
    const updated = unwrap(await api.settings.update({ soundEnabled: false, defaultCountdownSeconds: 5 }));
    expect(updated).toMatchObject({ soundEnabled: false, defaultCountdownSeconds: 5 });
    expect((await ctx.db.get('settings', SETTING_KEYS.defaultCountdownSeconds))?.value).toBe('5');
  });

  it('storage shows the browser label; choosing a folder is desktop-only', async () => {
    expect(unwrap(await api.storage.getDataRoot())).toBe('Navegador (almacenamiento de la app)');
    for (const result of [await api.storage.pickDataRoot(), await api.storage.setDataRoot('D:/x')]) {
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('NO_DISPONIBLE_WEB');
    }
  });

  it('app.getInfo describes the web build; setFullscreen without a DOM is false', async () => {
    expect(unwrap(await api.app.getInfo())).toMatchObject({
      productName: 'MH Photo Booth Studio',
      version: '0.0.0-web-test',
      electronVersion: 'web',
      nodeVersion: 'n/a',
      environment: 'production'
    });
    expect(unwrap(await api.app.setFullscreen(true))).toBe(false);
  });

  it('camera config is coerced like sessions.handlers and persists', async () => {
    expect(unwrap(await api.camera.getConfig())).toEqual({ kind: 'webcam', deviceId: null, label: null });
    const saved = unwrap(await api.camera.setConfig({ kind: 'mock', deviceId: '', label: 'Cam' } as never));
    expect(saved).toEqual({ kind: 'mock', deviceId: null, label: 'Cam' });
    expect(unwrap(await api.camera.getConfig())).toEqual(saved);
  });

  it('branding set/clear and getLogo as a data URL', async () => {
    expect(unwrap(await api.branding.set({ venueName: '  Jardines  ', productName: 5 } as never))).toMatchObject({
      venueName: 'Jardines',
      productName: 'MH Photo Booth Studio'
    });
    expect(unwrap(await api.branding.getLogo())).toBeNull();
    await putFile(ctx.db, 'branding/logo.png', new Blob([new Uint8Array([0x89, 0x50])], { type: 'image/png' }));
    ctx.settings.setBranding({ logoPath: 'branding/logo.png' });
    expect(unwrap(await api.branding.getLogo())).toBe('data:image/png;base64,iVA=');
    expect(unwrap(await api.branding.clearLogo()).logoPath).toBeNull();
    expect(unwrap(await api.branding.getLogo())).toBeNull();
  });

  it('qr.ensureForEvent stores event_qr.png and upserts one qr_links row', async () => {
    const event = unwrap(await api.events.create(EVENT));
    const first = unwrap(await api.qr.ensureForEvent(event.id));
    expect(first).toMatch(/^data:image\/png;base64,/);
    const second = unwrap(await api.qr.ensureForEvent(event.id));
    expect(second).toBe(first);

    const stored = await getBlob(ctx.db, `events/event_${event.id}/qr/event_qr.png`);
    expect(stored?.type).toBe('image/png');
    const links = await ctx.db.getAllFromIndex('qrLinks', 'eventId', event.id);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({
      url: EVENT.qrLink,
      label: EVENT.name,
      scope: 'event',
      qrImagePath: `events/event_${event.id}/qr/event_qr.png`
    });
  });

  it('qr: off → null, bad ids → the sessions.handlers message, validate → http(s) only', async () => {
    const event = unwrap(await api.events.create({ ...EVENT, qrEnabled: false }));
    expect(unwrap(await api.qr.ensureForEvent(event.id))).toBeNull();
    expect(unwrap(await api.qr.ensureForEvent('no-such-event'))).toBeNull();
    const bad = await api.qr.ensureForEvent('');
    expect(bad.ok || bad.error).toMatchObject({ userMessage: 'Falta un dato requerido.', module: 'camera' });
    expect(unwrap(await api.qr.validate('https://a.b'))).toBe(true);
    expect(unwrap(await api.qr.validate('ftp://a.b'))).toBe(false);
    expect(unwrap(await api.qr.validate(42 as never))).toBe(false);
  });

  it('a settings write that IndexedDB refuses surfaces as SETTINGS_WRITE_FAILED', async () => {
    ctx.db.close();
    const result = await api.settings.update({ soundEnabled: false });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('SETTINGS_WRITE_FAILED');
  });
});

describe('storage unavailable', () => {
  it('every method answers the STORAGE_UNAVAILABLE Result when IndexedDB cannot open', async () => {
    const original = globalThis.indexedDB;
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      value: {
        open: () => {
          throw new Error('blocked by policy');
        }
      }
    });
    try {
      await expect(dbReady()).rejects.toMatchObject({ code: 'STORAGE_UNAVAILABLE' });
      const api = createWebApi();
      for (const result of [await api.events.list(), await api.settings.get(), await api.templates.list()]) {
        expect(result.ok).toBe(false);
        if (result.ok) continue;
        expect(result.error).toMatchObject({
          code: 'STORAGE_UNAVAILABLE',
          userMessage: 'No se pudo abrir el almacenamiento del navegador.',
          action: 'Cierra otras ventanas de la app y recarga (F5).'
        });
      }
    } finally {
      Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: original });
    }
    // A failed open is not cached: the next call opens the real database.
    await expect(dbReady()).resolves.toBeTruthy();
  });
});
