import { resolveObjectURL } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  assertDataPath,
  DATA_URL_MAX_BYTES,
  getBlob,
  getDataUrl,
  getObjectUrl,
  putFile,
  putInTx,
  removePrefix,
  sizeOfPrefix,
  writeTx
} from '../files/fileStore';
import { cachedObjectUrl, objectUrlFor } from '../files/objectUrls';
import { openWebDb, type FileRecord, type WebDb } from '../db/schema';

const bytesOf = async (blob: Blob): Promise<number[]> => [...new Uint8Array(await blob.arrayBuffer())];

describe('fileStore', () => {
  let db: WebDb;

  beforeEach(async () => {
    db = await openWebDb(`files-${randomUUID()}`);
  });

  afterEach(() => db.close());

  it('a Blob written through fileStore reads back with the same bytes and type', async () => {
    const bytes = Uint8Array.from({ length: 4096 }, (_, i) => (i * 37) % 256);
    await putFile(db, 'events/event_e1/qr/event_qr.png', new Blob([bytes], { type: 'image/png' }));
    const back = await getBlob(db, 'events/event_e1/qr/event_qr.png');
    expect(back).not.toBeNull();
    expect(back?.type).toBe('image/png');
    expect(await bytesOf(back as Blob)).toEqual([...bytes]);
    const record = await db.get('files', 'events/event_e1/qr/event_qr.png');
    expect(record).toMatchObject({ path: 'events/event_e1/qr/event_qr.png', size: 4096, type: 'image/png' });
    expect(record?.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('getBlob returns null for a missing path', async () => {
    expect(await getBlob(db, 'branding/logo.png')).toBeNull();
  });

  it('putInTx writes a file and a row in one transaction', async () => {
    const tx = writeTx(db, ['files', 'qrLinks']);
    putInTx(tx, 'events/event_e/qr/event_qr.png', new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }));
    void tx.objectStore('qrLinks').put({
      id: 'q1',
      eventId: 'e',
      label: null,
      url: 'https://example.com',
      qrImagePath: 'events/event_e/qr/event_qr.png',
      scope: 'event',
      createdAt: 'x',
      updatedAt: 'x'
    });
    await tx.done;
    expect(await bytesOf((await getBlob(db, 'events/event_e/qr/event_qr.png')) as Blob)).toEqual([1, 2, 3]);
    expect(await db.get('qrLinks', 'q1')).toBeTruthy();
  });

  it('an aborted transaction writes neither the file nor the row', async () => {
    const tx = writeTx(db, ['files', 'qrLinks']);
    putInTx(tx, 'events/event_e/qr/event_qr.png', new Blob([new Uint8Array([9])]));
    tx.abort();
    await tx.done.catch(() => undefined);
    expect(await getBlob(db, 'events/event_e/qr/event_qr.png')).toBeNull();
  });

  it('getDataUrl returns a base64 data URL with the stored type', async () => {
    await putFile(db, 'branding/logo.png', new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' }));
    expect(await getDataUrl(db, 'branding/logo.png')).toBe('data:image/png;base64,iVBORw==');
    expect(await getDataUrl(db, 'branding/missing.png')).toBeNull();
  });

  it('getDataUrl falls back to an object URL above the 2 MB cap', async () => {
    expect(DATA_URL_MAX_BYTES).toBe(2 * 1024 * 1024);
    await putFile(db, 'branding/logo.jpg', new Blob([new Uint8Array(DATA_URL_MAX_BYTES + 1)], { type: 'image/jpeg' }));
    expect(await getDataUrl(db, 'branding/logo.jpg')).toMatch(/^blob:/);
  });

  it('removePrefix with _ and % in ids deletes only that subtree', async () => {
    const blob = new Blob([new Uint8Array([1])]);
    const keep = [
      'events/event_a%_1',
      'events/event_a%_10/z.png',
      'events/event_aX_1/w.png',
      'events/event_a%%1/v.png',
      'events/event_a%_1.json',
      'templates/template_a%_1/template.png'
    ];
    const remove = ['events/event_a%_1/x.png', 'events/event_a%_1/outputs/session_s_%/final.png'];
    for (const path of [...keep, ...remove]) await putFile(db, path, blob);

    expect(await removePrefix(db, 'events/event_a%_1')).toBe(2);
    const left = (await db.getAllKeys('files')).sort();
    expect(left).toEqual([...keep].sort());
  });

  it('sizeOfPrefix sums only that subtree', async () => {
    await putFile(db, 'events/event_e/originals/session_s/photo_01.jpg', new Blob([new Uint8Array(10)]));
    await putFile(db, 'events/event_e/outputs/session_s/final.png', new Blob([new Uint8Array(32)]));
    await putFile(db, 'events/event_e2/outputs/session_s/final.png', new Blob([new Uint8Array(1000)]));
    expect(await sizeOfPrefix(db, 'events/event_e')).toBe(42);
    expect(await sizeOfPrefix(db, 'events/event_none')).toBe(0);
  });

  it('rejects absolute, parent-relative, backslash and drive-letter paths', () => {
    for (const bad of ['', '/abs/x.png', '../x.png', 'a/../b.png', 'a\\b.png', 'C:/x.png', 'a//b.png', 'a/./b']) {
      expect(() => assertDataPath(bad), bad).toThrow();
    }
    expect(() => assertDataPath('events/event_1/qr/event_qr.png')).not.toThrow();
  });

  it('object URLs are cached per path and revoked on overwrite and delete', async () => {
    const path = 'templates/template_t/template.png';
    await putFile(db, path, new Blob([new Uint8Array([1])], { type: 'image/png' }));
    const first = await getObjectUrl(db, path);
    expect(first).toMatch(/^blob:/);
    expect(await getObjectUrl(db, path)).toBe(first);

    await putFile(db, path, new Blob([new Uint8Array([2])], { type: 'image/png' }));
    expect(cachedObjectUrl(path)).toBeUndefined();
    const second = await getObjectUrl(db, path);
    expect(second).not.toBe(first);

    await removePrefix(db, 'templates/template_t');
    expect(cachedObjectUrl(path)).toBeUndefined();
    expect(await getObjectUrl(db, path)).toBeNull();
  });

  it('a newer version from another window replaces the cached URL; a raced older read never does', async () => {
    const path = 'events/event_e/outputs/session_s/final.png';
    await putFile(db, path, new Blob([new Uint8Array([1])], { type: 'image/png' }));
    const first = (await getObjectUrl(db, path)) as string;
    const old = (await db.get('files', path)) as FileRecord;

    // Another window re-composes: its putInTx revoked nothing here, only the stored version changed.
    const blob = new Blob([new Uint8Array([2])], { type: 'image/png' });
    await db.put('files', { ...old, blob, updatedAt: '2999-01-01T00:00:00.000Z' });
    const second = (await getObjectUrl(db, path)) as string;
    expect(second).not.toBe(first);
    expect(resolveObjectURL(first)).toBeUndefined();
    expect(await bytesOf(resolveObjectURL(second) as Blob)).toEqual([2]);

    // A read that fetched the old record before that write landed gets the newer URL, not the stale one.
    expect(objectUrlFor(path, old.blob, old.updatedAt)).toBe(second);

    // Deleted by another window: null, and the cached URL is released.
    await db.delete('files', path);
    expect(await getObjectUrl(db, path)).toBeNull();
    expect(cachedObjectUrl(path)).toBeUndefined();
    expect(resolveObjectURL(second)).toBeUndefined();
  });
});
