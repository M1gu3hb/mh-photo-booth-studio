import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AppError } from '@shared/errors/appError';
import { openWebDb, type WebDb } from '../db/schema';
import { attachLogStore, logStoreIdle } from '../logging/logStore';
import { clearRingLog, logError, readRingLog, RING_LOG_CAPACITY, setRingLogSink } from '../logging/ringLog';

const payload = (code: string) =>
  new AppError({
    code,
    message: 'event "Boda Pérez" key=sk_live_1',
    userMessage: `Falló ${code}`,
    action: 'Reintenta.',
    module: 'print',
    details: 'clientRef=abc'
  }).toPayload();

describe('logStore (ring log persisted in IndexedDB)', () => {
  let db: WebDb;

  beforeEach(async () => {
    clearRingLog();
    setRingLogSink(null);
    db = await openWebDb(`logs-${randomUUID()}`);
  });

  afterEach(() => {
    setRingLogSink(null);
    clearRingLog();
    db.close();
  });

  it('stores only the four ring-log fields, including entries logged before the database opened', async () => {
    logError(payload('EARLY'));
    await attachLogStore(db);
    logError(payload('LATE'));
    await logStoreIdle();
    const rows = await db.getAll('logs');
    expect(rows.map((row) => row.code)).toEqual(['EARLY', 'LATE']);
    expect(Object.keys(rows[0]).sort()).toEqual(['code', 'id', 'module', 'timestamp', 'userMessage']);
    expect(JSON.stringify(rows)).not.toMatch(/Boda|sk_live|clientRef/);
  });

  it('caps the store at 500 rows, dropping the oldest', async () => {
    await attachLogStore(db);
    for (let i = 0; i < RING_LOG_CAPACITY + 3; i += 1) logError(payload(`C${i}`));
    await logStoreIdle();
    const rows = await db.getAll('logs');
    expect(rows).toHaveLength(RING_LOG_CAPACITY);
    expect(rows[0].code).toBe('C3');
  });

  it('re-attaching after a replaced connection duplicates nothing, in memory or in the store', async () => {
    await db.put('logs', { timestamp: 't0', code: 'PERSISTED', module: 'print', userMessage: 'antes' });
    logError(payload('A'));
    await attachLogStore(db);
    logError(payload('B'));
    await attachLogStore(db); // the connection was replaced: same database, new handle
    logError(payload('C'));
    await logStoreIdle();

    expect(readRingLog().map((entry) => entry.code)).toEqual(['PERSISTED', 'A', 'B', 'C']);
    expect((await db.getAll('logs')).map((row) => row.code)).toEqual(['PERSISTED', 'A', 'B', 'C']);
  });

  it('a reload shows the earlier errors before the new ones', async () => {
    await attachLogStore(db);
    logError(payload('BEFORE_RELOAD'));
    await logStoreIdle();

    clearRingLog();
    setRingLogSink(null);
    logError(payload('AFTER_RELOAD'));
    await attachLogStore(db);
    expect(readRingLog().map((entry) => entry.code)).toEqual(['BEFORE_RELOAD', 'AFTER_RELOAD']);
  });
});
