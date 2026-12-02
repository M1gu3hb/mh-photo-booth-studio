import { describe, it, expect } from 'vitest';
import { classifyPrinter, printerWarning } from '../../src/shared/lib/printerKind';

describe('classifyPrinter', () => {
  it.each([
    'OneNote (Desktop)',
    'Send To OneNote 2016',
    'Microsoft Print to PDF',
    'Adobe PDF',
    'CutePDF Writer',
    'Microsoft XPS Document Writer',
    'Fax'
  ])('flags %s as virtual', (name) => {
    expect(classifyPrinter(name)).toBe('virtual');
  });

  it.each([
    'POS-58',
    'POS58 Printer',
    'Generic Thermal Printer',
    'Impresora térmica 80mm',
    'EPSON TM-T20II Receipt',
    'EPSON TM-m30',
    'XP-58',
    'XP-80C',
    'ZDesigner GK420t',
    'Receipt Printer 58 mm'
  ])('flags %s as thermal', (name) => {
    expect(classifyPrinter(name)).toBe('thermal');
  });

  it.each([
    'EPSON L8050 Series',
    'EPSON XP-8700 Series',
    'Canon SELPHY CP1500',
    'Canon PIXMA G610',
    'HP Smart Tank 7600',
    'DNP DS620',
    'Epson Positivo Photo'
  ])('treats %s as a photo-capable printer', (name) => {
    expect(classifyPrinter(name)).toBe('photo');
  });
});

describe('printerWarning', () => {
  it('explains why virtual and thermal printers are wrong for photos', () => {
    expect(printerWarning('OneNote (Desktop)')).toMatch(/virtual/);
    expect(printerWarning('POS-58')).toMatch(/térmica/);
  });

  it('returns null for a photo printer', () => {
    expect(printerWarning('EPSON L8050 Series')).toBeNull();
  });
});
