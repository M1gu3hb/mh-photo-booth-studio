import { AppError } from '@shared/errors/appError';
import type { PhotoBoothApi } from '@shared/types/api';
import { EXPORT_ZIP_MAX_BYTES } from '../config';
import type { ContextProvider } from '../context';
import type { WebDb } from '../db/schema';
import { downloadBlob, hasDirectoryPicker, hasSavePicker, openSaveTarget, pickDirectory, pickFiles } from '../files/pickers';
import { importEventZip } from '../zip/eventImport';
import { backupError, completeEventPlan, planEventFiles, writeEventZip, type EventFilesPlan } from '../zip/eventZip';
import { folderExportMessage, writeEventFolder, type DirectoryLike } from '../zip/folderExport';
import { memorySink, writableSink } from '../zip/zipWriter';
import { call, callAfter } from './call';

/** Above this, the in-memory download fallback warns that it may be slow. */
const DOWNLOAD_WARN_BYTES = 300 * 1024 * 1024;
const MB = 1024 * 1024;

/** The eventId check of branding.handlers backup.exportEvent (module 'storage'). */
function requireEventId(value: unknown): string {
  if (typeof value !== 'string' || !value) {
    throw new AppError({
      code: 'INVALID_ARGUMENT',
      message: 'eventId required',
      userMessage: 'Selecciona un evento.',
      action: 'Reintenta.',
      severity: 'medium',
      module: 'storage'
    });
  }
  return value;
}

/** Pickers used by an export; specs replace them. */
export interface ExportPickers {
  hasSavePicker: () => boolean;
  openSaveTarget: (name: string, mime: string) => Promise<FileSystemFileHandle | null>;
  hasDirectoryPicker: () => boolean;
  pickDirectory: () => Promise<DirectoryLike | null>;
  download: (name: string, blob: Blob) => void;
}

const BROWSER_PICKERS: ExportPickers = {
  hasSavePicker,
  openSaveTarget,
  hasDirectoryPicker,
  pickDirectory,
  download: downloadBlob
};

async function exportZipToDisk(db: WebDb, files: EventFilesPlan, pickers: ExportPickers): Promise<string | null> {
  const handle = await pickers.openSaveTarget(`${files.baseName}.zip`, 'application/zip');
  if (!handle) return null;
  const plan = await completeEventPlan(db, files);
  await writeEventZip(plan, writableSink(await handle.createWritable()));
  return handle.name;
}

/** No File System Access API: the zip is built in memory and downloaded. */
async function exportZipAsDownload(db: WebDb, files: EventFilesPlan, pickers: ExportPickers): Promise<string> {
  const plan = await completeEventPlan(db, files);
  const name = `${plan.baseName}.zip`;
  const sink = memorySink();
  await writeEventZip(plan, sink);
  pickers.download(name, sink.blob());
  const size = `${Math.max(1, Math.round(plan.totalBytes / MB))} MB`;
  const warning =
    plan.totalBytes > DOWNLOAD_WARN_BYTES ? ' Evento grande: la descarga puede tardar y usar mucha memoria.' : '';
  return `${name} (${size}) se descargó con el navegador; búscalo en Descargas.${warning}`;
}

async function exportAsFolder(db: WebDb, files: EventFilesPlan, pickers: ExportPickers): Promise<string | null> {
  if (!pickers.hasDirectoryPicker()) {
    throw backupError(
      'El evento es demasiado grande para exportarlo desde este navegador.',
      'Usa Chrome o Edge en la computadora del evento.',
      'BACKUP_TOO_LARGE'
    );
  }
  const root = await pickers.pickDirectory();
  if (!root) return null;
  return folderExportMessage(await writeEventFolder(await completeEventPlan(db, files), root));
}

/**
 * backup.exportEvent: the size is estimated first with two IndexedDB reads (the
 * event and its files, well inside the click's few seconds of user activation),
 * then the save dialog opens, and only then is the manifest of every session built.
 * ≤ 1.8 GB → a streamed zip; larger → the same tree as a folder; no File System
 * Access API → an in-memory zip download with a size note.
 */
export async function exportEvent(db: WebDb, eventId: string, pickers: ExportPickers = BROWSER_PICKERS): Promise<string | null> {
  const files = await planEventFiles(db, eventId);
  if (files.totalBytes > EXPORT_ZIP_MAX_BYTES) return exportAsFolder(db, files, pickers);
  if (!pickers.hasSavePicker()) return exportZipAsDownload(db, files, pickers);
  return exportZipToDisk(db, files, pickers);
}

/** backup.* — port of the backup part of src/main/ipc/branding.handlers.ts. */
export function backupApi(provide: ContextProvider, pickers: ExportPickers = BROWSER_PICKERS): PhotoBoothApi['backup'] {
  return {
    exportEvent: (eventId) =>
      call(provide, 'storage', (ctx) => exportEvent(ctx.db, requireEventId(eventId), pickers)),
    importEvent: () => {
      // Opened synchronously, inside the click's user activation.
      const picked = pickFiles('.zip,application/zip', false);
      return callAfter(picked, provide, 'storage', (files, ctx) => {
        const file = files?.[0];
        return file ? importEventZip(ctx.db, file) : null;
      });
    }
  };
}
