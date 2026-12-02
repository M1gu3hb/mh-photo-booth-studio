import { describe, it, expect } from 'vitest';
import { errorReason, redactPaths } from '../../src/main/services/print/errorReason';

describe('redactPaths', () => {
  it('removes Windows temp paths that contain the user name', () => {
    const text = "ENOENT: no such file or directory, copyfile 'C:\\Users\\someone\\AppData\\Local\\Temp\\pbs-print-x\\sheet.png'";
    const out = redactPaths(text);
    expect(out).not.toContain('someone');
    expect(out).toContain('<ruta>');
    expect(out).toContain('ENOENT');
  });

  it('removes file:// URLs, forward-slash Windows paths, UNC and POSIX paths', () => {
    expect(redactPaths("ERR_FILE_NOT_FOUND (-6) loading 'file:///C:/Users/someone/x/sheet.html'")).not.toContain(
      'someone'
    );
    expect(redactPaths('D:/Data/PhotoBoothData/events/e1/print.png missing')).toBe('<ruta> missing');
    expect(redactPaths('\\\\server\\share\\photo.png gone')).toBe('<ruta> gone');
    expect(redactPaths('open /home/someone/file.png')).toBe('open <ruta>');
  });

  it('leaves text without paths untouched', () => {
    expect(redactPaths('Invalid printer settings')).toBe('Invalid printer settings');
  });
});

describe('errorReason', () => {
  it('keeps the error code and redacts the message', () => {
    const err = Object.assign(new Error("EACCES: permission denied, open 'C:\\Users\\someone\\x.png'"), {
      code: 'EACCES'
    });
    const out = errorReason(err);
    expect(out.startsWith('EACCES: permission denied')).toBe(true);
    expect(out).not.toContain('someone');
  });

  it('prefixes the code when the message does not already start with it', () => {
    const err = Object.assign(new Error("loading 'file:///C:/Users/someone/sheet.html'"), {
      code: 'ERR_FILE_NOT_FOUND'
    });
    expect(errorReason(err)).toBe("ERR_FILE_NOT_FOUND: loading '<ruta>'");
  });

  it('handles non-Error values', () => {
    expect(errorReason('boom at C:\\Users\\someone\\a.txt')).toBe('boom at <ruta>');
  });
});
