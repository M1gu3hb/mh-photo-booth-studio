import { exportEntryName, type EventExportPlan } from './eventZip';

/**
 * Exports above the zip limit (EXPORT_ZIP_MAX_BYTES) are written as a folder with
 * the SAME tree as the zip — <picked>/<event_export_name>/manifest.json + event/… —
 * one file at a time through the File System Access API, uncompressed. Compressing
 * its contents with Windows gives a zip the desktop app imports.
 */

/** The parts of FileSystemDirectoryHandle this module uses (specs pass an in-memory fake). */
export interface DirectoryLike {
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<DirectoryLike>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<{ createWritable(): Promise<FileSystemWritableFileStream> }>;
}

async function writeFile(dir: DirectoryLike, name: string, blob: Blob): Promise<void> {
  const handle = await dir.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  try {
    await writable.write(blob);
    await writable.close();
  } catch (err) {
    await writable.abort().catch(() => undefined);
    throw err;
  }
}

/** Writes the export tree under `root`; returns the folder name it created. */
export async function writeEventFolder(plan: EventExportPlan, root: DirectoryLike): Promise<string> {
  const top = await root.getDirectoryHandle(plan.baseName, { create: true });
  const folders = new Map<string, Promise<DirectoryLike>>([['', Promise.resolve(top)]]);
  const folder = (path: string): Promise<DirectoryLike> => {
    let found = folders.get(path);
    if (!found) {
      const cut = path.lastIndexOf('/');
      const parent = folder(cut < 0 ? '' : path.slice(0, cut));
      found = parent.then((dir) => dir.getDirectoryHandle(path.slice(cut + 1), { create: true }));
      folders.set(path, found);
    }
    return found;
  };
  await writeFile(top, 'manifest.json', new Blob([plan.manifestJson], { type: 'application/json' }));
  for (const file of plan.files) {
    const name = exportEntryName(plan, file);
    const cut = name.lastIndexOf('/');
    await writeFile(await folder(name.slice(0, cut)), name.slice(cut + 1), file.blob);
  }
  return plan.baseName;
}

/** The toast text after a folder export (EventsScreen shows it as the message). */
export function folderExportMessage(folderName: string): string {
  return `Evento grande: se exportó como carpeta (${folderName}); comprime su contenido con Windows para importarla en escritorio.`;
}
