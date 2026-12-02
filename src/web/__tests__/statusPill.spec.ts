import { describe, expect, it } from 'vitest';
import { pillItems } from '../pwa/statusPill';

const GB = 1024 ** 3;

/** The admin status pill texts (final spec §10): connection · pending uploads · storage. */
describe('status pill', () => {
  it('online, nothing pending, plenty of space', () => {
    expect(pillItems({ online: true, pending: 0, freeBytes: 12.34 * GB })).toEqual([
      { text: 'En línea', warn: false },
      { text: 'Sin subidas pendientes', warn: false },
      { text: '12.3 GB libres', warn: false }
    ]);
  });

  it('offline with pending uploads and low space warns on each', () => {
    expect(pillItems({ online: false, pending: 3, freeBytes: 1.5 * GB })).toEqual([
      { text: 'Sin conexión', warn: true },
      { text: '3 subidas pendientes', warn: true },
      { text: '1.5 GB libres', warn: true }
    ]);
    expect(pillItems({ online: true, pending: 1, freeBytes: null })[1].text).toBe('1 subida pendiente');
  });

  it('leaves out what is unknown', () => {
    expect(pillItems({ online: true, pending: null, freeBytes: null })).toEqual([{ text: 'En línea', warn: false }]);
  });
});
