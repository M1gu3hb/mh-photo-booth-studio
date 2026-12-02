import { strToU8, Zip, ZipDeflate, ZipPassThrough } from 'fflate';

/**
 * Streaming zip writer for whole-event exports (final spec §8): fflate's Zip with
 * ZipPassThrough for media (jpg/png/webm/mp4 are already compressed) and
 * ZipDeflate for json. Files are read one Blob at a time, chunk by chunk, and every
 * chunk is written to the sink before the next one is read, so memory stays
 * bounded by one chunk no matter how large the event is.
 *
 * fflate's streaming Zip always writes data descriptors (sizes after the data), and
 * never Zip64: keep archives under 4 GB (exports switch to a folder at 1.8 GB).
 */

/** Where the zip bytes go: a File System Access writable, or memory for small zips. */
export interface ZipSink {
  write(chunk: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}

/** A FileSystemWritableFileStream (showSaveFilePicker) as a sink: Chrome spools it to disk. */
export function writableSink(writable: FileSystemWritableFileStream): ZipSink {
  return {
    write: (chunk) => writable.write(chunk as Uint8Array<ArrayBuffer>),
    close: () => writable.close(),
    abort: () => writable.abort().catch(() => undefined)
  };
}

export interface MemorySink extends ZipSink {
  /** The whole zip; only valid after close(). */
  blob(): Blob;
}

/** Collects the zip in memory (diagnostics, browsers without the File System Access API). */
export function memorySink(): MemorySink {
  let chunks: Uint8Array<ArrayBuffer>[] = [];
  return {
    write: async (chunk) => {
      chunks.push(chunk as Uint8Array<ArrayBuffer>);
    },
    close: async () => undefined,
    abort: async () => {
      chunks = [];
    },
    blob: () => new Blob(chunks, { type: 'application/zip' })
  };
}

export interface ZipEntryOptions {
  /** DEFLATE the entry (json); media is stored as is. */
  deflate?: boolean;
  /** Modification time shown by Explorer (ISO date); now when missing or invalid. */
  mtime?: string;
}

/** Zip timestamps are DOS dates (1980–2099): anything else falls back to now. */
function zipTime(iso: string | undefined): number {
  const parsed = iso ? Date.parse(iso) : Number.NaN;
  const year = Number.isNaN(parsed) ? 0 : new Date(parsed).getFullYear();
  return year >= 1980 && year <= 2099 ? parsed : Date.now();
}

/**
 * One zip being written. Call addBlob/addText for each entry IN ORDER (each awaits
 * until its bytes reached the sink), then finish(). On any error, the caller aborts
 * the sink; a half-written zip is never left looking complete.
 */
export class StreamingZip {
  private readonly sink: ZipSink;
  private readonly zip: Zip;
  private pending: Promise<void> = Promise.resolve();
  private failure: unknown = null;

  constructor(sink: ZipSink) {
    this.sink = sink;
    this.zip = new Zip((err, chunk) => {
      if (err) {
        this.failure ??= err;
        return;
      }
      // fflate may reuse its output buffer: copy before the write is queued.
      const copy = chunk.slice();
      this.pending = this.pending.then(() => this.sink.write(copy));
      this.pending.catch((writeErr: unknown) => {
        this.failure ??= writeErr;
      });
    });
  }

  /** Waits until every chunk emitted so far is in the sink (backpressure). */
  private async drain(): Promise<void> {
    await this.pending.catch(() => undefined);
    if (this.failure !== null) throw this.failure;
  }

  async addBlob(name: string, blob: Blob, options: ZipEntryOptions = {}): Promise<void> {
    const entry = options.deflate ? new ZipDeflate(name, { level: 6 }) : new ZipPassThrough(name);
    entry.mtime = zipTime(options.mtime);
    this.zip.add(entry);
    const reader = blob.stream().getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        entry.push(value, false);
        await this.drain();
      }
    } finally {
      reader.releaseLock();
    }
    entry.push(new Uint8Array(0), true);
    await this.drain();
  }

  async addText(name: string, text: string, mtime?: string): Promise<void> {
    const entry = new ZipDeflate(name, { level: 6 });
    entry.mtime = zipTime(mtime);
    this.zip.add(entry);
    entry.push(strToU8(text), true);
    await this.drain();
  }

  /** Writes the central directory and closes the sink. */
  async finish(): Promise<void> {
    this.zip.end();
    await this.drain();
    await this.sink.close();
  }
}

/** Builds a small zip in memory (diagnostics); entries are { name: text | Blob }. */
export async function zipInMemory(entries: ReadonlyArray<[name: string, content: string | Blob]>): Promise<Blob> {
  const sink = memorySink();
  const zip = new StreamingZip(sink);
  for (const [name, content] of entries) {
    if (typeof content === 'string') await zip.addText(name, content);
    else await zip.addBlob(name, content, { deflate: name.endsWith('.json') });
  }
  await zip.finish();
  return sink.blob();
}
