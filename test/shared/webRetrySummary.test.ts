import { describe, it, expect } from 'vitest';
import { webRetrySummary } from '../../src/shared/lib/webRetrySummary';
import type { WebRetryResult } from '../../src/shared/types/web';

const base: WebRetryResult = { retried: 0, succeeded: 0, inFlight: 0, cleaned: 0, skippedOffline: 0 };

describe('webRetrySummary', () => {
  it('reports real uploads only, not cleanups', () => {
    expect(webRetrySummary({ ...base, retried: 2, succeeded: 1, cleaned: 3 })).toBe(
      '1/2 subidas completadas · 3 registros viejos se limpiaron'
    );
    expect(webRetrySummary({ ...base, cleaned: 1 })).toBe(
      'No había subidas para reintentar · 1 registro viejo se limpió'
    );
  });

  it('uses the singular for one item still uploading', () => {
    expect(webRetrySummary({ ...base, inFlight: 1 })).toBe(
      'No había subidas para reintentar · 1 seguía subiéndose (no se tocó)'
    );
    expect(webRetrySummary({ ...base, inFlight: 3 })).toMatch(/3 seguían subiéndose \(no se tocaron\)$/);
  });

  it('says what was left when the connection dropped', () => {
    expect(webRetrySummary({ ...base, retried: 1, skippedOffline: 4 })).toBe(
      '0/1 subidas completadas · 4 quedaron pendientes: revisa el internet y reintenta'
    );
  });
});
