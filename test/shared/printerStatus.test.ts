import { describe, it, expect } from 'vitest';
import { printerStatusProblems, printerStatusWarning } from '../../src/shared/lib/printerStatus';

describe('printerStatusProblems', () => {
  it('returns nothing for a ready printer or an unknown status', () => {
    expect(printerStatusProblems(0)).toEqual([]);
    expect(printerStatusProblems(undefined)).toEqual([]);
    expect(printerStatusProblems(null)).toEqual([]);
    expect(printerStatusProblems(Number.NaN)).toEqual([]);
    expect(printerStatusProblems(-1)).toEqual([]);
  });

  it('ignores normal busy states (printing, processing, warming up, power save, low ink)', () => {
    const PRINTING = 0x400;
    const PROCESSING = 0x4000;
    const WARMING_UP = 0x10000;
    const POWER_SAVE = 0x01000000;
    const TONER_LOW = 0x20000;
    expect(printerStatusProblems(PRINTING | PROCESSING | WARMING_UP | POWER_SAVE | TONER_LOW)).toEqual([]);
  });

  it('names each problem bit in Spanish', () => {
    expect(printerStatusProblems(0x80)).toEqual(['fuera de línea']);
    expect(printerStatusProblems(0x10 | 0x1)).toEqual(['en pausa', 'sin papel']);
    expect(printerStatusProblems(0x40000)).toEqual(['sin tinta']);
    expect(printerStatusProblems(0x400000)).toEqual(['con la tapa abierta']);
  });
});

describe('printerStatusWarning', () => {
  it('is null when Windows reports no problem', () => {
    expect(printerStatusWarning('EPSON L8050 Series', 0)).toBeNull();
  });

  it('names the printer, the problems and the Windows queue', () => {
    const text = printerStatusWarning('EPSON L8050 Series', 0x80 | 0x10);
    expect(text).toContain('"EPSON L8050 Series"');
    expect(text).toContain('fuera de línea, sin papel');
    expect(text).toMatch(/cola de impresión/);
  });
});
