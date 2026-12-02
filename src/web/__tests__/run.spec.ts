import { beforeEach, describe, expect, it } from 'vitest';
import { AppError } from '@shared/errors/appError';
import { run } from '../api/run';
import { NO_DISPONIBLE_WEB, unsupportedError } from '../api/unsupported';
import { clearRingLog, readRingLog, RING_LOG_CAPACITY } from '../logging/ringLog';

describe('run (Result wrapper mirroring src/main/ipc/handle.ts)', () => {
  beforeEach(() => clearRingLog());

  it('wraps a sync value in an Ok result', async () => {
    expect(await run('event', () => 42)).toEqual({ ok: true, data: 42 });
  });

  it('wraps an async value in an Ok result and logs nothing', async () => {
    expect(await run('event', async () => 'listo')).toEqual({ ok: true, data: 'listo' });
    expect(readRingLog()).toEqual([]);
  });

  it('converts a thrown AppError into its payload', async () => {
    const result = await run('event', () => {
      throw new AppError({
        code: 'INVALID_EVENT',
        message: 'technical',
        userMessage: 'El nombre del evento es obligatorio.',
        action: 'Escribe un nombre.',
        module: 'event'
      });
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatchObject({
      code: 'INVALID_EVENT',
      userMessage: 'El nombre del evento es obligatorio.',
      action: 'Escribe un nombre.',
      module: 'event'
    });
  });

  it('normalizes unknown throws to UNEXPECTED_ERROR with the fallback module', async () => {
    const result = await run('print', () => {
      throw new Error('boom');
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('UNEXPECTED_ERROR');
    expect(result.error.module).toBe('print');
    expect(result.error.userMessage).toBe('Ocurrió un error inesperado.');
  });

  it('turns a full browser storage (a strict transaction aborted by QuotaExceededError) into STORAGE_FULL', async () => {
    const result = await run('template', () => Promise.reject(new DOMException('quota', 'QuotaExceededError')));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatchObject({
      code: 'STORAGE_FULL',
      userMessage: 'El almacenamiento del navegador está lleno.',
      action: 'Exporta y archiva eventos anteriores o libera espacio en el disco; luego reintenta.',
      module: 'storage'
    });
    expect(readRingLog().map((entry) => entry.code)).toEqual(['STORAGE_FULL']);
  });

  it('leaves other DOMExceptions as UNEXPECTED_ERROR', async () => {
    const result = await run('camera', () => Promise.reject(new DOMException('busy', 'InvalidStateError')));
    expect(result.ok ? null : result.error.code).toBe('UNEXPECTED_ERROR');
  });

  it('logs only timestamp, code, module and userMessage (no PII from message/details)', async () => {
    await run('app', () => {
      throw new AppError({
        code: 'X_FAIL',
        message: 'event "Boda Pérez" folio ABC-12345 key=sk_live_123',
        userMessage: 'Algo falló.',
        action: 'Reintenta.',
        module: 'app',
        details: 'clientRef=0f9c2d7a'
      });
    });
    const log = readRingLog();
    expect(log).toHaveLength(1);
    expect(Object.keys(log[0]).sort()).toEqual(['code', 'module', 'timestamp', 'userMessage']);
    expect(log[0]).toMatchObject({ code: 'X_FAIL', module: 'app', userMessage: 'Algo falló.' });
    const serialized = JSON.stringify(log);
    for (const secret of ['Boda', 'ABC-12345', 'sk_live_123', '0f9c2d7a']) {
      expect(serialized).not.toContain(secret);
    }
  });

  it('caps the ring at 500 entries and keeps the newest', async () => {
    expect(RING_LOG_CAPACITY).toBe(500);
    for (let i = 0; i < RING_LOG_CAPACITY + 7; i += 1) {
      await run('app', () => {
        throw new AppError({ code: `C${i}`, message: '', userMessage: 'x', action: 'y' });
      });
    }
    const log = readRingLog();
    expect(log).toHaveLength(RING_LOG_CAPACITY);
    expect(log[0].code).toBe('C7');
    expect(log[log.length - 1].code).toBe(`C${RING_LOG_CAPACITY + 6}`);
  });

  it('logs NO_DISPONIBLE_WEB once per module, so expected results cannot evict real errors', async () => {
    for (let i = 0; i < RING_LOG_CAPACITY + 50; i += 1) {
      await run('app', () => {
        throw unsupportedError('app');
      });
    }
    await run('remote', () => {
      throw unsupportedError('remote', 'El control remoto por celular solo está en la app de escritorio.');
    });
    await run('print', () => {
      throw new Error('real failure');
    });
    expect(readRingLog().map((entry) => `${entry.module}:${entry.code}`)).toEqual([
      'app:NO_DISPONIBLE_WEB',
      'remote:NO_DISPONIBLE_WEB',
      'print:UNEXPECTED_ERROR'
    ]);
  });

  it('still returns the NO_DISPONIBLE_WEB Result on every call, even when not logged again', async () => {
    const unsupported = () =>
      run('app', () => {
        throw unsupportedError('app');
      });
    await unsupported();
    const second = await unsupported();
    expect(second.ok).toBe(false);
    if (second.ok) return;
    expect(second.error.code).toBe(NO_DISPONIBLE_WEB);
    expect(readRingLog()).toHaveLength(1);
  });

  it('returns a copy so callers cannot mutate the ring', async () => {
    await run('app', () => {
      throw new Error('x');
    });
    const first = readRingLog() as unknown[];
    first.length = 0;
    expect(readRingLog()).toHaveLength(1);
  });
});
