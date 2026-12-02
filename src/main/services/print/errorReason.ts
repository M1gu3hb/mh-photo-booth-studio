/**
 * Log-safe error text for print failures. Node/Electron error messages embed
 * absolute paths (C:\Users\<name>\AppData\Local\Temp\pbs-print-…, the data
 * root, file:///…) and the project rule is "no absolute paths / PII in logs",
 * so paths are replaced by <ruta> and the error code is kept. Pure, tested.
 */
const FILE_URL = /file:\/\/[^\s'"]*/gi;
const WINDOWS_PATH = /\b[A-Za-z]:[\\/][^\s'"]*/g;
const UNC_PATH = /\\\\[^\s'"]+/g;
const POSIX_PATH = /(^|[\s'"(])\/(?:[^\s'"/]+\/)+[^\s'"]*/g;

export function redactPaths(text: string): string {
  return text
    .replace(FILE_URL, '<ruta>')
    .replace(WINDOWS_PATH, '<ruta>')
    .replace(UNC_PATH, '<ruta>')
    .replace(POSIX_PATH, (_m, lead: string) => `${lead}<ruta>`);
}

/** `CODE: message` with every path redacted (code alone when there is no message). */
export function errorReason(err: unknown): string {
  if (err instanceof Error) {
    const code = (err as { code?: unknown }).code;
    const message = err.message || err.name;
    const prefix = typeof code === 'string' && code && !message.startsWith(code) ? `${code}: ` : '';
    return redactPaths(`${prefix}${message}`);
  }
  return redactPaths(String(err));
}
