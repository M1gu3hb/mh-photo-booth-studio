import { afterEach, describe, expect, it, vi } from 'vitest';
import { pickDirectory, saveFile } from '../files/pickers';

const refuse = (name: string) => () => Promise.reject(new DOMException('refused', name));

describe('pickers: save and folder dialogs', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('cancelling the save dialog resolves null and never builds the file', async () => {
    vi.stubGlobal('window', { showSaveFilePicker: refuse('AbortError') });
    const write = vi.fn(() => new Blob(['x']));
    expect(await saveFile('a.zip', 'application/zip', write)).toBeNull();
    expect(write).not.toHaveBeenCalled();
  });

  it.each(['SecurityError', 'NotAllowedError'])(
    'a dialog refused for lack of user activation (%s) asks to press the button again',
    async (name) => {
      vi.stubGlobal('window', { showSaveFilePicker: refuse(name), showDirectoryPicker: refuse(name) });
      const expected = {
        code: 'DIALOG_BLOCKED',
        userMessage: 'No se pudo abrir el diálogo para guardar el archivo.',
        action: 'Vuelve a pulsar el botón.'
      };
      await expect(saveFile('a.zip', 'application/zip', () => new Blob(['x']))).rejects.toMatchObject(expected);
      await expect(pickDirectory()).rejects.toMatchObject(expected);
    }
  );

  it('other failures are not disguised', async () => {
    const boom = new TypeError('boom');
    vi.stubGlobal('window', { showSaveFilePicker: () => Promise.reject(boom) });
    await expect(saveFile('a.zip', 'application/zip', () => new Blob(['x']))).rejects.toBe(boom);
  });
});
