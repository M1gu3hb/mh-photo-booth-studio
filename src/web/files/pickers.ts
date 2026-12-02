/**
 * File pickers for the browser build.
 *
 * RULE: browsers only open a picker during the user activation of the click that
 * asked for it. Every API method that opens one MUST call these functions
 * synchronously, BEFORE its first `await` (the renderer already calls those
 * methods straight from its click handlers). Start the picker, then await the
 * database and the returned promise together (see callAfter in api/call.ts).
 * None of these functions throw synchronously.
 */
import { AppError } from '@shared/errors/appError';

/**
 * Opens the system file picker. Resolves with the chosen files, or null when the
 * operator cancels (the 'cancel' event, Chrome/Edge ≥ 113).
 */
export function pickFiles(accept: string, multiple: boolean): Promise<File[] | null> {
  return new Promise<File[] | null>((resolve, reject) => {
    try {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = accept;
      input.multiple = multiple;
      input.hidden = true;
      const finish = (files: File[] | null): void => {
        input.remove();
        resolve(files && files.length > 0 ? files : null);
      };
      input.addEventListener('change', () => finish(input.files ? [...input.files] : null), { once: true });
      input.addEventListener('cancel', () => finish(null), { once: true });
      document.body.appendChild(input);
      input.click();
    } catch (err) {
      reject(err);
    }
  });
}

const isAbort = (err: unknown): boolean => err instanceof DOMException && err.name === 'AbortError';

/** The dialog was refused because the click's user activation had already expired. */
const isActivationRefused = (err: unknown): boolean =>
  err instanceof DOMException && (err.name === 'SecurityError' || err.name === 'NotAllowedError');

function dialogRefused(cause: DOMException): AppError {
  return new AppError({
    code: 'DIALOG_BLOCKED',
    message: `File dialog refused: ${cause.name}`,
    userMessage: 'No se pudo abrir el diálogo para guardar el archivo.',
    action: 'Vuelve a pulsar el botón.',
    severity: 'medium',
    module: 'storage'
  });
}

/** Cancel → null; refused for lack of activation → a Spanish AppError; anything else rethrown. */
function dialogOutcome(err: unknown): null {
  if (isAbort(err)) return null;
  if (isActivationRefused(err)) throw dialogRefused(err as DOMException);
  throw err;
}

/** Downloads `blob` as `name` through a hidden <a download> (no File System Access API). */
export function downloadBlob(name: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.hidden = true;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Give the download a moment to start before the Blob can be released.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * Saves a file the operator names. With the File System Access API (Chrome/Edge)
 * the save dialog opens first and `write` runs after the operator picks a place;
 * otherwise the Blob is downloaded as `name`. Resolves with the saved file name,
 * or null when cancelled.
 */
export function saveFile(name: string, mime: string, write: () => Promise<Blob> | Blob): Promise<string | null> {
  if (!hasSavePicker()) {
    return Promise.resolve()
      .then(write)
      .then((blob) => {
        downloadBlob(name, blob);
        return name;
      });
  }
  return openSaveTarget(name, mime).then(async (handle) => {
    if (!handle) return null;
    const blob = await write();
    const writable = await handle.createWritable();
    await writable.write(blob);
    await writable.close();
    return handle.name;
  });
}

/** Whether the File System Access save dialog exists (Chrome/Edge desktop). */
export function hasSavePicker(): boolean {
  return typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function';
}

/** Whether the File System Access folder dialog exists (Chrome/Edge desktop). */
export function hasDirectoryPicker(): boolean {
  return typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
}

/**
 * Opens the save dialog (invoked synchronously, inside the click's user activation)
 * and resolves with the chosen file, or null when cancelled or unsupported. Large
 * exports stream into handle.createWritable() instead of building one Blob.
 */
export function openSaveTarget(name: string, mime: string): Promise<FileSystemFileHandle | null> {
  // Bound so the call keeps `window` as its receiver (a detached call throws Illegal invocation).
  const showSave = typeof window === 'undefined' ? undefined : window.showSaveFilePicker?.bind(window);
  if (!showSave) return Promise.resolve(null);
  const extension = name.includes('.') ? name.slice(name.lastIndexOf('.')) : '';
  const options: SaveFilePickerOptions = {
    suggestedName: name,
    types: extension ? [{ description: `Archivo ${extension}`, accept: { [mime]: [extension] } }] : undefined
  };
  return (async () => showSave(options))().catch(dialogOutcome);
}

/** Asks for a writable folder (large event exports). Null when cancelled or unsupported. */
export function pickDirectory(): Promise<FileSystemDirectoryHandle | null> {
  const showDirectory = typeof window === 'undefined' ? undefined : window.showDirectoryPicker?.bind(window);
  if (!showDirectory) return Promise.resolve(null);
  return (async () => showDirectory({ mode: 'readwrite' }))().catch(dialogOutcome);
}
