import { describe, it, expect } from 'vitest';
import {
  canGuestPrint,
  livePrintStatus,
  printStatusFromJob,
  publicPrintMessage
} from '../../src/shared/lib/livePrint';

describe('livePrintStatus', () => {
  it('is idle for a session that was never printed here', () => {
    expect(livePrintStatus(null, 's1')).toBe('idle');
    expect(livePrintStatus({ sessionId: 's0', status: 'sent' }, 's1')).toBe('idle');
    expect(livePrintStatus({ sessionId: 's1', status: 'sent' }, null)).toBe('idle');
  });

  it('reports the mark of the current session', () => {
    expect(livePrintStatus({ sessionId: 's1', status: 'printing' }, 's1')).toBe('printing');
  });
});

describe('canGuestPrint', () => {
  it('lets a guest print a new session once', () => {
    expect(canGuestPrint(null, 's1')).toBe(true);
    expect(canGuestPrint({ sessionId: 'previous-guest', status: 'sent' }, 's1')).toBe(true);
  });

  it('blocks every further guest print of the same session, whatever the outcome', () => {
    for (const status of ['printing', 'sent', 'saved', 'failed'] as const) {
      expect(canGuestPrint({ sessionId: 's1', status }, 's1')).toBe(false);
    }
  });

  it('never prints without a session', () => {
    expect(canGuestPrint(null, null)).toBe(false);
  });
});

describe('printStatusFromJob', () => {
  it('maps the finished job to what the guest sees', () => {
    expect(printStatusFromJob({ status: 'completed', method: 'windows' })).toBe('sent');
    expect(printStatusFromJob({ status: 'completed', method: 'image' })).toBe('saved');
    expect(printStatusFromJob({ status: 'failed', method: 'windows' })).toBe('failed');
    expect(printStatusFromJob(null)).toBe('failed');
  });
});

describe('publicPrintMessage', () => {
  it('has guest copy for every non-idle state and nothing for idle', () => {
    expect(publicPrintMessage('idle')).toBeNull();
    expect(publicPrintMessage('printing')).toMatch(/Imprimiendo/);
    expect(publicPrintMessage('sent')).toMatch(/saliendo/);
    expect(publicPrintMessage('saved')).toMatch(/operador/);
    expect(publicPrintMessage('failed')).toMatch(/operador/);
  });
});
