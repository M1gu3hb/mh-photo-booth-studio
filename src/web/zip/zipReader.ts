import { Inflate } from 'fflate';

/**
 * Random-access zip reader over a File/Blob (event import).
 *
 * Why not fflate's streaming Unzip: for entries written with data descriptors
 * (fflate's own streaming Zip ALWAYS writes them, so every web export has them),
 * Unzip finds the end of the data by scanning the bytes for a PK signature. A
 * stored JPEG that happens to contain one of those 4-byte patterns is silently
 * truncated (roughly 3 in 2^32 per byte: likely somewhere in a 1 GB event). The
 * central directory at the end of the file has the exact sizes, so this reader uses
 * it and File.slice(): stored entries become zero-copy slices of the picked file,
 * deflated ones are inflated chunk by chunk with fflate. Zip64 archives are read too.
 * Every entry is checked against the CRC-32 of its central header (like adm-zip on
 * the desktop), so a zip damaged on a USB copy is refused instead of imported.
 */

export interface ZipEntry {
  name: string;
  /** 0 = stored, 8 = deflate. */
  method: number;
  flags: number;
  compressedSize: number;
  size: number;
  /** CRC-32 of the uncompressed data, from the central header. */
  crc32: number;
  headerOffset: number;
  isDirectory: boolean;
}

/** Thrown for anything that is not a readable zip; callers map it to their friendly message. */
export class ZipFormatError extends Error {}

/** An entry inflates past the caller's limit. */
export class ZipEntryTooLargeError extends Error {}

/** An entry's bytes do not match its CRC-32: the file was damaged after it was written. */
export class ZipChecksumError extends ZipFormatError {}

const EOCD = 0x06054b50;
const EOCD64_LOCATOR = 0x07064b50;
const EOCD64 = 0x06064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const MAX_COMMENT = 0xffff;

const view = (bytes: Uint8Array): DataView => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

const CRC_TABLE = ((): Uint32Array => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** Running CRC-32 (zip polynomial): start with 0, feed every chunk in order. */
export function crc32(previous: number, bytes: Uint8Array): number {
  let c = previous ^ 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) c = (CRC_TABLE[(c ^ (bytes[i] as number)) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

async function bytesAt(file: Blob, start: number, end: number): Promise<Uint8Array> {
  if (start < 0 || end > file.size || start > end) throw new ZipFormatError('range outside the file');
  return new Uint8Array(await file.slice(start, end).arrayBuffer());
}

/** A 64-bit little-endian integer that must fit a JS number exactly. */
function u64(data: DataView, at: number): number {
  const value = Number(data.getBigUint64(at, true));
  if (!Number.isSafeInteger(value)) throw new ZipFormatError('size too large');
  return value;
}

interface Directory {
  count: number;
  size: number;
  offset: number;
}

async function findDirectory(file: Blob): Promise<Directory> {
  const tailStart = Math.max(0, file.size - (22 + MAX_COMMENT));
  const tail = await bytesAt(file, tailStart, file.size);
  const data = view(tail);
  for (let i = tail.length - 22; i >= 0; i -= 1) {
    if (data.getUint32(i, true) !== EOCD) continue;
    const directory = { count: data.getUint16(i + 10, true), size: data.getUint32(i + 12, true), offset: data.getUint32(i + 16, true) };
    const isZip64 = directory.count === 0xffff || directory.size === 0xffffffff || directory.offset === 0xffffffff;
    return isZip64 ? findDirectory64(file, tailStart + i) : directory;
  }
  throw new ZipFormatError('end of central directory not found');
}

async function findDirectory64(file: Blob, eocdAt: number): Promise<Directory> {
  const locator = view(await bytesAt(file, eocdAt - 20, eocdAt));
  if (locator.getUint32(0, true) !== EOCD64_LOCATOR) throw new ZipFormatError('zip64 locator missing');
  const at = u64(locator, 8);
  const record = view(await bytesAt(file, at, at + 56));
  if (record.getUint32(0, true) !== EOCD64) throw new ZipFormatError('zip64 record missing');
  return { count: u64(record, 32), size: u64(record, 40), offset: u64(record, 48) };
}

/** Zip64 extra field (0x0001): the 64-bit values replace the 0xFFFFFFFF ones, in order. */
function applyZip64(entry: ZipEntry, extra: DataView): void {
  for (let at = 0; at + 4 <= extra.byteLength; ) {
    const id = extra.getUint16(at, true);
    const length = extra.getUint16(at + 2, true);
    if (id === 0x0001) {
      let field = at + 4;
      const next = (): number => {
        const value = u64(extra, field);
        field += 8;
        return value;
      };
      if (entry.size === 0xffffffff) entry.size = next();
      if (entry.compressedSize === 0xffffffff) entry.compressedSize = next();
      if (entry.headerOffset === 0xffffffff) entry.headerOffset = next();
      return;
    }
    at += 4 + length;
  }
}

/** Every entry of the central directory, in archive order. */
export async function readZipDirectory(file: Blob): Promise<ZipEntry[]> {
  const directory = await findDirectory(file);
  const bytes = await bytesAt(file, directory.offset, directory.offset + directory.size);
  const data = view(bytes);
  const decoder = new TextDecoder();
  const entries: ZipEntry[] = [];
  let at = 0;
  for (let n = 0; n < directory.count; n += 1) {
    if (at + 46 > bytes.length || data.getUint32(at, true) !== CENTRAL) throw new ZipFormatError('bad central header');
    const nameLength = data.getUint16(at + 28, true);
    const extraLength = data.getUint16(at + 30, true);
    const commentLength = data.getUint16(at + 32, true);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    const entry: ZipEntry = {
      name,
      method: data.getUint16(at + 10, true),
      flags: data.getUint16(at + 8, true),
      compressedSize: data.getUint32(at + 20, true),
      size: data.getUint32(at + 24, true),
      crc32: data.getUint32(at + 16, true),
      headerOffset: data.getUint32(at + 42, true),
      isDirectory: name.endsWith('/')
    };
    applyZip64(entry, new DataView(bytes.buffer, bytes.byteOffset + at + 46 + nameLength, extraLength));
    entries.push(entry);
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

async function dataRange(file: Blob, entry: ZipEntry): Promise<Blob> {
  const header = view(await bytesAt(file, entry.headerOffset, entry.headerOffset + 30));
  if (header.getUint32(0, true) !== LOCAL) throw new ZipFormatError('bad local header');
  const start = entry.headerOffset + 30 + header.getUint16(26, true) + header.getUint16(28, true);
  if (start + entry.compressedSize > file.size) throw new ZipFormatError('entry outside the file');
  return file.slice(start, start + entry.compressedSize);
}

function assertCrc(entry: ZipEntry, crc: number): void {
  if (crc !== entry.crc32) throw new ZipChecksumError('crc mismatch');
}

/** Reads a stored entry once to check its CRC; the returned Blob stays a zero-copy slice. */
async function checkStored(data: Blob, entry: ZipEntry): Promise<void> {
  const reader = data.stream().getReader();
  let crc = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    crc = crc32(crc, value);
  }
  assertCrc(entry, crc);
}

async function inflateBlob(compressed: Blob, entry: ZipEntry, limit: number, type: string): Promise<Blob> {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let total = 0;
  let crc = 0;
  let tooLarge = false;
  const inflater = new Inflate((chunk) => {
    total += chunk.length;
    if (total > limit) tooLarge = true;
    else {
      crc = crc32(crc, chunk);
      parts.push(chunk.slice());
    }
  });
  const reader = compressed.stream().getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      inflater.push(value, false);
      if (tooLarge) throw new ZipEntryTooLargeError('entry larger than allowed');
    }
    inflater.push(new Uint8Array(0), true);
  } catch (err) {
    await reader.cancel().catch(() => undefined);
    throw err instanceof ZipEntryTooLargeError ? err : new ZipFormatError('corrupt deflate data');
  }
  if (tooLarge) throw new ZipEntryTooLargeError('entry larger than allowed');
  if (total !== entry.size) throw new ZipChecksumError('inflated size mismatch');
  assertCrc(entry, crc);
  return new Blob(parts, { type });
}

/**
 * The contents of one entry, checked against its CRC-32. Stored entries are a
 * slice of `file` (read once for the check); deflated ones are inflated with a
 * hard `limit` on the output.
 */
export async function readZipEntry(file: Blob, entry: ZipEntry, limit: number, type = ''): Promise<Blob> {
  if (entry.flags & 0x1) throw new ZipFormatError('encrypted entry');
  if (entry.size > limit) throw new ZipEntryTooLargeError('entry larger than allowed');
  const data = await dataRange(file, entry);
  if (entry.method === 0) {
    if (entry.compressedSize !== entry.size) throw new ZipFormatError('stored size mismatch');
    await checkStored(data, entry);
    return type ? data.slice(0, data.size, type) : data;
  }
  if (entry.method === 8) return inflateBlob(data, entry, limit, type);
  throw new ZipFormatError(`unsupported compression ${entry.method}`);
}
