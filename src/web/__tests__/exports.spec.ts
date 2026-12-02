import { unzipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PhotoBoothApi } from '@shared/types/api';
import { backupApi, exportEvent, type ExportPickers } from '../api/backup';
import { diagnosticsApi } from '../api/diagnostics';
import { createWebApi } from '../api/createWebApi';
import type { WebContext } from '../context';
import { clearRingLog, logError } from '../logging/ringLog';
import type { DirectoryLike } from '../zip/folderExport';
import { captureAll, composition, unwrap, webHarness } from './sessionHelpers';

// A tiny zip limit so the folder path can be exercised without gigabytes of data.
vi.mock('../config', async (original) => ({ ...(await original<Record<string, unknown>>()), EXPORT_ZIP_MAX_BYTES: 2_000 }));

/** A FileSystemWritableFileStream stand-in that keeps what was written. */
function fakeWritable(onClose: (bytes: Uint8Array) => void) {
  const parts: Uint8Array[] = [];
  return {
    write: vi.fn(async (data: Uint8Array | Blob) => {
      parts.push(data instanceof Blob ? new Uint8Array(await data.arrayBuffer()) : data.slice());
    }),
    close: vi.fn(async () => {
      const total = parts.reduce((n, p) => n + p.length, 0);
      const out = new Uint8Array(total);
      let at = 0;
      for (const part of parts) {
        out.set(part, at);
        at += part.length;
      }
      onClose(out);
    }),
    abort: vi.fn(async () => undefined)
  };
}

/** In-memory folder tree for the folder export. */
function fakeDirectory(files: Map<string, Uint8Array>, prefix = ''): DirectoryLike {
  return {
    getDirectoryHandle: async (name) => fakeDirectory(files, `${prefix}${name}/`),
    getFileHandle: async (name) => ({
      createWritable: async () =>
        fakeWritable((bytes) => files.set(`${prefix}${name}`, bytes)) as unknown as FileSystemWritableFileStream
    })
  };
}

describe('event export targets and diagnostics export', () => {
  let ctx: WebContext;
  let api: PhotoBoothApi;
  let eventId: string;
  let saved: Uint8Array | null;
  let pickers: ExportPickers;

  beforeEach(async () => {
    ({ ctx, api, eventId } = await webHarness());
    saved = null;
    pickers = {
      hasSavePicker: () => true,
      openSaveTarget: vi.fn(async (name: string) => ({
        name,
        createWritable: async () => fakeWritable((bytes) => (saved = bytes))
      })) as unknown as ExportPickers['openSaveTarget'],
      hasDirectoryPicker: () => true,
      pickDirectory: vi.fn(async () => null),
      download: vi.fn()
    };
  });

  afterEach(() => ctx.db.close());

  it('a small event streams to the picked file, named like the desktop dialog', async () => {
    const result = unwrap(await backupApi(() => Promise.resolve(ctx), pickers).exportEvent(eventId));
    expect(result).toBe('event_export_XV_Ana.zip');
    expect(pickers.openSaveTarget).toHaveBeenCalledWith('event_export_XV_Ana.zip', 'application/zip');
    const entries = unzipSync(saved as Uint8Array);
    expect(Object.keys(entries)).toEqual(['manifest.json', `event/event.json`]);
  });

  it('above the zip limit, the same tree is written to a picked folder', async () => {
    const sessionId = await captureAll(api, eventId);
    const [, jpg, thumb] = composition();
    // The size is estimated from the stored files alone (before the dialog), so they must cross the limit.
    unwrap(await api.sessions.saveComposition(sessionId, new Uint8Array(3_000).buffer, jpg, thumb, 1200, 1800, 'strip'));
    const files = new Map<string, Uint8Array>();
    pickers.pickDirectory = vi.fn(async () => fakeDirectory(files));
    const plan = (await exportEvent(ctx.db, eventId, pickers)) as string;
    expect(plan).toContain('Evento grande: se exportó como carpeta (event_export_XV_Ana)');
    expect(plan).toContain('comprime su contenido con Windows para importarla en escritorio');
    expect([...files.keys()]).toEqual(
      expect.arrayContaining([
        'event_export_XV_Ana/manifest.json',
        'event_export_XV_Ana/event/event.json',
        `event_export_XV_Ana/event/originals/session_${sessionId}/photo_01.jpg`,
        `event_export_XV_Ana/event/outputs/session_${sessionId}/final.png`
      ])
    );
    expect(pickers.openSaveTarget).not.toHaveBeenCalled();
  });

  it('opens the save dialog before building the manifest (only the event and its files are read first)', async () => {
    const sessionId = await captureAll(api, eventId);
    unwrap(await api.sessions.saveComposition(sessionId, ...composition(), 1200, 1800, 'strip'));
    const readsBeforeDialog: string[] = [];
    const getAllFromIndex = ctx.db.getAllFromIndex.bind(ctx.db);
    let dialogOpen = false;
    const spy = vi.spyOn(ctx.db, 'getAllFromIndex').mockImplementation(((store: string, ...rest: unknown[]) => {
      if (!dialogOpen) readsBeforeDialog.push(store);
      return (getAllFromIndex as (...args: unknown[]) => unknown)(store, ...rest);
    }) as typeof ctx.db.getAllFromIndex);
    const open = pickers.openSaveTarget;
    pickers.openSaveTarget = vi.fn(async (name: string, mime: string) => {
      dialogOpen = true;
      return open(name, mime);
    });
    try {
      expect(await exportEvent(ctx.db, eventId, pickers)).toBe('event_export_XV_Ana.zip');
    } finally {
      spy.mockRestore();
    }
    expect(readsBeforeDialog).not.toContain('sessions');
    expect(readsBeforeDialog).not.toContain('sessionPhotos');
    const manifest = JSON.parse(new TextDecoder().decode(unzipSync(saved as Uint8Array)['manifest.json']));
    expect(manifest.sessions.map((s: { id: string }) => s.id)).toEqual([sessionId]);
    expect(Object.keys(manifest.sessions[0])).not.toContain('publishOnWeb');
    expect(Object.keys(manifest.sessions[0])).not.toContain('origin');
  });

  it('without the File System Access API the zip is downloaded, with a note', async () => {
    pickers.hasSavePicker = () => false;
    const result = unwrap(await backupApi(() => Promise.resolve(ctx), pickers).exportEvent(eventId));
    expect(result).toMatch(/^event_export_XV_Ana\.zip \(1 MB\) se descargó con el navegador/);
    const [name, blob] = (pickers.download as ReturnType<typeof vi.fn>).mock.calls[0] as [string, Blob];
    expect(name).toBe('event_export_XV_Ana.zip');
    expect(Object.keys(unzipSync(new Uint8Array(await blob.arrayBuffer())))).toContain('manifest.json');
  });

  it('cancelled dialogs give null; a missing event gives the desktop message', async () => {
    pickers.openSaveTarget = vi.fn(async () => null);
    expect(unwrap(await backupApi(() => Promise.resolve(ctx), pickers).exportEvent(eventId))).toBeNull();
    const missing = await backupApi(() => Promise.resolve(ctx), pickers).exportEvent('nope');
    expect(missing.ok ? null : missing.error.userMessage).toBe('El evento ya no existe.');
    const noId = await backupApi(() => Promise.resolve(ctx), pickers).exportEvent('');
    expect(noId.ok ? null : noId.error.userMessage).toBe('Selecciona un evento.');
  });

  it('diagnostics.export zips diagnostics.json and logs.json (four fields per log line)', async () => {
    clearRingLog();
    logError({ code: 'X_TEST', message: 'secreto técnico', userMessage: 'Algo falló.', action: 'a', severity: 'low', module: 'print', timestamp: '2026-12-05T18:00:00.000Z' });
    let zip: Blob | null = null;
    vi.stubGlobal('window', {
      showSaveFilePicker: async (options: { suggestedName: string }) => ({
        name: options.suggestedName,
        createWritable: async () => ({
          write: async (blob: Blob) => {
            zip = blob;
          },
          close: async () => undefined
        })
      })
    });
    try {
      const result = unwrap(await diagnosticsApi(() => Promise.resolve(ctx)).export());
      expect(result).toMatch(/^diagnostics_\d{4}-\d{2}-\d{2}\.zip$/);
    } finally {
      vi.unstubAllGlobals();
    }
    const entries = unzipSync(new Uint8Array(await (zip as unknown as Blob).arrayBuffer()));
    expect(Object.keys(entries)).toEqual(['diagnostics.json', 'logs.json']);
    const diagnostics = JSON.parse(new TextDecoder().decode(entries['diagnostics.json']));
    expect(diagnostics).toMatchObject({ buildId: 'test', dataRoot: 'Navegador (almacenamiento de la app)', counts: { events: 1 } });
    const logs = JSON.parse(new TextDecoder().decode(entries['logs.json'])) as object[];
    expect(logs).toEqual([{ timestamp: '2026-12-05T18:00:00.000Z', code: 'X_TEST', module: 'print', userMessage: 'Algo falló.' }]);
    expect(JSON.stringify(logs)).not.toContain('secreto');
    expect(createWebApi().diagnostics.run).toBeTypeOf('function');
  });
});
