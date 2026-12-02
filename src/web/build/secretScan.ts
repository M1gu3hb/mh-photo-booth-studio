/**
 * Build-time secret scan of every emitted text file (final spec §11). The bundle is
 * public, so it must never carry a Vercel Blob read-write token or the value of a
 * build-time variable that looks like a credential. Problems name the variable,
 * never its value, so a failing build log does not leak it either.
 */

const BLOB_RW_TOKEN = 'vercel_blob_rw_';
const SECRET_NAME = /KEY|TOKEN|SECRET|PASSWORD/i;
const MIN_SECRET_LENGTH = 8;
/** The operator-facing label of the key; a variable holding exactly this text is not a secret. */
const ALLOWED_LITERAL = 'UPLOAD_API_KEY';

export interface ScannedFile {
  fileName: string;
  text: string;
}

export interface WatchedValue {
  name: string;
  value: string;
}

export function secretValues(env: Readonly<Record<string, string | undefined>>): WatchedValue[] {
  return Object.entries(env)
    .filter(([name]) => SECRET_NAME.test(name))
    .map(([name, value]) => ({ name, value: (value ?? '').trim() }))
    .filter(({ value }) => value.length >= MIN_SECRET_LENGTH && value !== ALLOWED_LITERAL);
}

/** One line per problem: '<file>: <what>'. Empty when the bundle is clean. */
export function findSecrets(files: readonly ScannedFile[], env: Readonly<Record<string, string | undefined>>): string[] {
  const watched = secretValues(env);
  const problems: string[] = [];
  for (const { fileName, text } of files) {
    if (text.includes(BLOB_RW_TOKEN)) problems.push(`${fileName}: contains a '${BLOB_RW_TOKEN}' token`);
    for (const { name } of watched.filter(({ value }) => text.includes(value))) {
      problems.push(`${fileName}: contains the value of the build-time variable ${name}`);
    }
  }
  return problems;
}

/** Emitted files worth scanning as text (fonts and images are skipped). */
export const isTextFile = (fileName: string): boolean => /\.(?:[cm]?js|css|html|json|webmanifest|svg|txt|map)$/i.test(fileName);
