import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DiagnosticsReport } from '@shared/types/diagnostics';
import { createWebContext, type WebContext } from '../context';
import { openWebDb } from '../db/schema';
import { clearRingLog, logError } from '../logging/ringLog';
import { runWebDiagnostics, type WebProbes } from '../diagnostics/webDiagnostics';
import { pendingUploadCount } from '../web/pendingUploads';

/**
 * diagnostics.run for the browser (final spec §5): the DiagnosticsReport shape with
 * the web checks — persistent storage, free space > 2 GB, camera permission,
 * connection, offline mode ready, website configured, pending uploads.
 */

const GB = 1024 ** 3;

function probes(overrides: Partial<WebProbes> = {}): WebProbes {
  return {
    estimate: async () => ({ usage: 1 * GB, quota: 10 * GB }),
    persisted: async () => true,
    cameraPermission: async () => 'granted',
    screenPermission: async () => 'granted',
    videoInputs: async () => [{ deviceId: 'cam-1', label: 'Logitech C920' }],
    online: () => true,
    offlineReady: async () => true,
    ...overrides
  };
}

const check = (report: DiagnosticsReport, key: string) => report.checks.find((c) => c.key === key);

describe('web diagnostics', () => {
  let ctx: WebContext;

  beforeEach(async () => {
    clearRingLog();
    ctx = await createWebContext(await openWebDb(`diag-${randomUUID()}`));
  });

  afterEach(() => {
    ctx.db.close();
  });

  it('fills the DiagnosticsReport shape for a healthy installed app', async () => {
    const report = await runWebDiagnostics(ctx, probes());
    expect(report).toMatchObject({
      version: '0.0.0-web-test',
      environment: 'production',
      dataRoot: 'Navegador (almacenamiento de la app)',
      diskFreeBytes: 9 * GB,
      diskTotalBytes: 10 * GB,
      counts: { events: 0, templates: 0, sessions: 0 },
      printers: ['Impresora predeterminada de Windows (Chrome)'],
      recentErrors: []
    });
    expect(report.checks.map((c) => c.key)).toEqual([
      'build',
      'persist',
      'space',
      'offline',
      'online',
      'camera',
      'screens',
      'printer',
      'event',
      'web',
      'uploads'
    ]);
    for (const key of ['build', 'persist', 'space', 'offline', 'online', 'screens']) expect(check(report, key)?.status, key).toBe('ok');
    expect(check(report, 'build')?.detail).toContain('test');
  });

  it('warns when storage is not persistent, space is under 2 GB, offline mode is not ready or the device is offline', async () => {
    const report = await runWebDiagnostics(
      ctx,
      probes({
        persisted: async () => false,
        estimate: async () => ({ usage: 9 * GB, quota: 10.5 * GB }),
        offlineReady: async () => false,
        online: () => false
      })
    );
    expect(check(report, 'persist')).toMatchObject({ status: 'warn', detail: 'El almacenamiento no es persistente: instala la app y exporta el evento' });
    expect(check(report, 'space')?.status).toBe('warn');
    expect(check(report, 'offline')?.status).toBe('warn');
    expect(check(report, 'online')?.status).toBe('warn');
  });

  it('reports the camera permission and the configured camera label', async () => {
    ctx.settings.setCameraConfig({ ...ctx.settings.getCameraConfig(), kind: 'webcam', deviceId: 'cam-1', label: null });
    const granted = await runWebDiagnostics(ctx, probes());
    expect(check(granted, 'camera')?.status).toBe('ok');
    expect(granted.cameraLabel).toBe('Logitech C920');
    const denied = await runWebDiagnostics(ctx, probes({ cameraPermission: async () => 'denied' }));
    expect(check(denied, 'camera')?.status).toBe('error');
    const mock = await runWebDiagnostics(
      (ctx.settings.setCameraConfig({ ...ctx.settings.getCameraConfig(), kind: 'mock' }), ctx),
      probes()
    );
    expect(check(mock, 'camera')?.status).toBe('warn');
    expect(mock.cameraLabel).toBe('Simulada');
  });

  it('tells the operator to grant the second-screen permission during setup, not in front of the guests', async () => {
    const pending = await runWebDiagnostics(ctx, probes({ screenPermission: async () => 'prompt' }));
    expect(check(pending, 'screens')).toMatchObject({ status: 'warn' });
    expect(check(pending, 'screens')?.detail).toContain('Modo evento antes del evento');
    const denied = await runWebDiagnostics(ctx, probes({ screenPermission: async () => 'denied' }));
    expect(check(denied, 'screens')?.detail).toContain('Administrar ventanas');
    const unsupported = await runWebDiagnostics(ctx, probes({ screenPermission: async () => null }));
    expect(check(unsupported, 'screens')?.status).toBe('warn');
  });

  it('website check: configured only with a key, never showing the key', async () => {
    const noKey = await runWebDiagnostics(ctx, probes());
    expect(check(noKey, 'web')?.status).toBe('warn');
    await ctx.web.setConfig({ apiKey: 'clave-super-secreta-123' });
    const configured = await runWebDiagnostics(ctx, probes());
    expect(check(configured, 'web')?.status).toBe('ok');
    expect(JSON.stringify(configured)).not.toContain('clave-super-secreta-123');
  });

  it('counts pending uploads once per media, ignoring published ones', async () => {
    const base = { eventId: 'e1', mediaType: 'photo' as const, videoId: null, folio: null, pageUrl: null, mediaUrl: null, errorMessage: null };
    const rows = [
      { ...base, id: 'u1', sessionId: 's1', status: 'failed' as const, createdAt: '2026-12-05T18:00:00.000Z', updatedAt: '2026-12-05T18:00:00.000Z' },
      { ...base, id: 'u2', sessionId: 's1', status: 'pending' as const, createdAt: '2026-12-05T18:05:00.000Z', updatedAt: '2026-12-05T18:05:00.000Z' },
      { ...base, id: 'u3', sessionId: 's2', status: 'done' as const, createdAt: '2026-12-05T18:01:00.000Z', updatedAt: '2026-12-05T18:01:00.000Z' },
      { ...base, id: 'u4', sessionId: 's3', status: 'failed' as const, createdAt: '2026-12-05T18:02:00.000Z', updatedAt: '2026-12-05T18:02:00.000Z' },
      { ...base, id: 'u5', sessionId: 's3', status: 'done' as const, createdAt: '2026-12-05T18:03:00.000Z', updatedAt: '2026-12-05T18:03:00.000Z' }
    ];
    for (const row of rows) await ctx.db.put('webUploads', row);
    expect(await pendingUploadCount(ctx.db)).toBe(1);
    const report = await runWebDiagnostics(ctx, probes());
    expect(check(report, 'uploads')).toMatchObject({ status: 'warn', detail: '1 pendiente(s): se suben solas al haber internet.' });
  });

  it('lists the latest errors, newest first, as code and Spanish message only', async () => {
    logError({ code: 'A', message: 'interno', userMessage: 'Primero', action: '', severity: 'low', module: 'print', timestamp: '2026-12-05T18:00:00.000Z' });
    logError({ code: 'B', message: 'interno', userMessage: 'Segundo', action: '', severity: 'low', module: 'camera', timestamp: '2026-12-05T18:01:00.000Z' });
    const report = await runWebDiagnostics(ctx, probes());
    expect(report.recentErrors).toEqual(['2026-12-05T18:01:00.000Z [camera] B: Segundo', '2026-12-05T18:00:00.000Z [print] A: Primero']);
  });

  it('survives probes that fail (a browser without the APIs)', async () => {
    const report = await runWebDiagnostics(ctx, {
      estimate: async () => null,
      persisted: async () => null,
      cameraPermission: async () => null,
      screenPermission: async () => null,
      videoInputs: async () => [],
      online: () => true,
      offlineReady: async () => false
    });
    expect(report.diskFreeBytes).toBe(0);
    expect(check(report, 'persist')?.status).toBe('warn');
    expect(check(report, 'camera')?.status).toBe('warn');
  });
});
