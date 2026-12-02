import { describe, it, expect } from 'vitest';
import { evaluatePrinterCheck } from '../../src/main/services/diagnostics/printerCheck';
import { DEFAULT_PRINT_SETTINGS } from '../../src/shared/constants/print';
import type { PrintSettings } from '../../src/shared/types/print';

const THIS_LAPTOP = ['POS-58', 'OneNote (Desktop)'];
const EVENT_SETUP = ['POS-58', 'OneNote (Desktop)', 'EPSON L8050 Series'];

function direct(printerName: string, over: Partial<PrintSettings> = {}): PrintSettings {
  return { ...DEFAULT_PRINT_SETTINGS, method: 'windows', printerName, ...over };
}

describe('evaluatePrinterCheck', () => {
  it('warns (not OK) when no printer is configured, even if Windows lists some', () => {
    const check = evaluatePrinterCheck(DEFAULT_PRINT_SETTINGS, THIS_LAPTOP);
    expect(check.status).toBe('warn');
    expect(check.detail).toMatch(/Configuración → Impresora/);
  });

  it('warns when "windows" is chosen but no printer name is saved', () => {
    const check = evaluatePrinterCheck({ ...DEFAULT_PRINT_SETTINGS, method: 'windows' }, EVENT_SETUP);
    expect(check.status).toBe('warn');
  });

  it('errors when the configured printer is not installed / not connected', () => {
    const check = evaluatePrinterCheck(direct('EPSON L8050 Series'), THIS_LAPTOP);
    expect(check.status).toBe('error');
    expect(check.detail).toContain('EPSON L8050 Series');
  });

  it('errors for a virtual printer (OneNote)', () => {
    const check = evaluatePrinterCheck(direct('OneNote (Desktop)'), THIS_LAPTOP);
    expect(check.status).toBe('error');
    expect(check.detail).toMatch(/virtual/);
  });

  it('errors for a thermal receipt printer (POS-58)', () => {
    const check = evaluatePrinterCheck(direct('POS-58'), THIS_LAPTOP);
    expect(check.status).toBe('error');
    expect(check.detail).toMatch(/térmica/);
  });

  it('is OK only for an installed photo printer, and says which paper is used', () => {
    const driver = evaluatePrinterCheck(direct('EPSON L8050 Series'), EVENT_SETUP);
    expect(driver.status).toBe('ok');
    expect(driver.detail).toContain('EPSON L8050 Series');
    expect(driver.detail).toMatch(/Windows/);
    const sheet = evaluatePrinterCheck(direct('EPSON L8050 Series', { paperSource: 'sheet' }), EVENT_SETUP);
    expect(sheet.detail).toMatch(/4×6/);
  });

  it('warns (not OK) when Windows reports the configured photo printer offline / sin papel', () => {
    const check = evaluatePrinterCheck(
      direct('EPSON L8050 Series'),
      EVENT_SETUP,
      'Windows reporta "EPSON L8050 Series" fuera de línea.'
    );
    expect(check.status).toBe('warn');
    expect(check.detail).toMatch(/fuera de línea/);
  });

  it('a thermal printer stays an error even with a status warning', () => {
    expect(evaluatePrinterCheck(direct('POS-58'), THIS_LAPTOP, 'x').status).toBe('error');
  });

  it('a saved thermal printer in image mode is an error that points to the photo printer, not to "Imprimir directo"', () => {
    const check = evaluatePrinterCheck({ ...DEFAULT_PRINT_SETTINGS, method: 'image', printerName: 'POS-58' }, THIS_LAPTOP);
    expect(check.status).toBe('error');
    expect(check.detail).not.toMatch(/Imprimir directo/);
    expect(check.detail).toMatch(/térmica/);
    expect(check.detail).toMatch(/impresora fotográfica/);
  });

  it('a saved virtual printer in image mode is an error that points to the photo printer', () => {
    const check = evaluatePrinterCheck(
      { ...DEFAULT_PRINT_SETTINGS, method: 'image', printerName: 'OneNote (Desktop)' },
      THIS_LAPTOP
    );
    expect(check.status).toBe('error');
    expect(check.detail).not.toMatch(/Imprimir directo/);
    expect(check.detail).toMatch(/virtual/);
    expect(check.detail).toMatch(/impresora fotográfica/);
  });

  it('mentions the image-only mode when a printer is saved but the method is image', () => {
    const check = evaluatePrinterCheck({ ...DEFAULT_PRINT_SETTINGS, printerName: 'EPSON L8050 Series' }, EVENT_SETUP);
    expect(check.status).toBe('warn');
    expect(check.detail).toMatch(/imagen/);
  });
});
