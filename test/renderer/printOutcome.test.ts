import { describe, it, expect } from 'vitest';
import {
  describePrintJob,
  describePrintError,
  describeTestResult,
  copiesLabel,
  imageNoteForPlan,
  printJobStatusLabel,
  TEST_SHEET_CHECK
} from '../../src/renderer/lib/print/printOutcome';
import { PRINT_TIMEOUT_CODE, PRINTER_STATUS_WARNING_CODE } from '../../src/shared/constants/print';

const base = {
  status: 'completed' as const,
  method: 'windows',
  printerName: 'EPSON L8050 Series',
  copies: 1,
  layout: '1-up',
  errorCode: null,
  errorMessage: null
};

describe('copiesLabel', () => {
  it('uses singular and plural', () => {
    expect(copiesLabel(1)).toBe('1 copia');
    expect(copiesLabel(3)).toBe('3 copias');
  });
});

describe('describePrintJob', () => {
  it('windows: names the printer and the copies (success)', () => {
    const t = describePrintJob({ ...base, copies: 2 }, 'print');
    expect(t.tone).toBe('success');
    expect(t.title).toBe('Enviado a EPSON L8050 Series · 2 copias');
  });

  it('windows: does not promise paper, points to the Windows queue if nothing comes out', () => {
    expect(describePrintJob(base, 'print').message).toMatch(/cola de impresión de Windows/);
  });

  it('windows 2-up: tells the operator to cut the sheet', () => {
    const t = describePrintJob({ ...base, layout: '2-up' }, 'print');
    expect(t.message).toMatch(/2 por hoja/);
  });

  it('reprint is labelled as such', () => {
    const t = describePrintJob(base, 'reprint');
    expect(t.title).toBe('Reimpresión enviada a EPSON L8050 Series · 1 copia');
  });

  it('windows with a printer status warning: warning tone with the Windows report', () => {
    const t = describePrintJob(
      { ...base, errorCode: PRINTER_STATUS_WARNING_CODE, errorMessage: 'Windows reporta "EPSON" sin papel.' },
      'print'
    );
    expect(t.tone).toBe('warning');
    expect(t.title).toBe('Enviado a EPSON L8050 Series · 1 copia');
    expect(t.message).toContain('sin papel');
  });

  it('image without printer: honest warning (nothing was printed) pointing to Configuración → Impresora', () => {
    const t = describePrintJob({ ...base, method: 'image', printerName: null }, 'print');
    expect(t.tone).toBe('warning');
    expect(t.title).toBe('Hoja guardada como imagen en exports (no hay impresora configurada)');
    expect(t.message).toContain('Configuración → Impresora');
    expect(t.title).not.toMatch(/lista|enviad/i);
  });

  it('image chosen on purpose: names the "Solo guardar imagen" method, not a missing printer', () => {
    const t = describePrintJob({ ...base, method: 'image', printerName: null }, 'print', { reason: 'chosen' });
    expect(t.title).not.toMatch(/no hay impresora/);
    expect(t.message).toContain('Solo guardar imagen (no imprime)');
  });

  it('image because the saved printer is thermal/virtual: danger toast naming it', () => {
    const t = describePrintJob({ ...base, method: 'image', printerName: null }, 'print', {
      reason: 'blocked',
      printer: 'POS-58'
    });
    expect(t.tone).toBe('danger');
    expect(t.title).toContain('"POS-58"');
  });

  it('manual PNG export from /impresion says so', () => {
    const t = describePrintJob({ ...base, method: 'image', printerName: null }, 'print', { reason: 'export' });
    expect(t.title).toBe('Imagen PNG guardada en exports');
  });

  it('pdf: says a PDF was saved', () => {
    const t = describePrintJob({ ...base, method: 'pdf', printerName: null }, 'print');
    expect(t.title).toMatch(/PDF guardado/);
  });

  it('failed: danger toast with the real reason from the job', () => {
    const t = describePrintJob(
      { ...base, status: 'failed', errorMessage: 'No se encuentra la impresora "EPSON". Revisa que esté encendida.' },
      'print'
    );
    expect(t.tone).toBe('danger');
    expect(t.title).toBe('La impresión falló');
    expect(t.message).toContain('No se encuentra la impresora');
  });

  it('failed reprint uses its own title and a fallback message', () => {
    const t = describePrintJob({ ...base, status: 'failed', errorMessage: null }, 'reprint');
    expect(t.title).toBe('La reimpresión falló');
    expect(t.message).toBe('No se pudo imprimir.');
  });

  it('timeout: "sin confirmar" warning (it may still print), not a plain failure', () => {
    const t = describePrintJob(
      { ...base, status: 'failed', errorCode: PRINT_TIMEOUT_CODE, errorMessage: 'Revisa la cola antes de reimprimir.' },
      'print'
    );
    expect(t.tone).toBe('warning');
    expect(t.title).toBe('Impresión sin confirmar');
    expect(t.message).toContain('antes de reimprimir');
  });
});

describe('imageNoteForPlan', () => {
  it('maps the plan reason to the toast note', () => {
    expect(imageNoteForPlan({ imageReason: 'blocked', blockedPrinter: 'POS-58' })).toEqual({
      reason: 'blocked',
      printer: 'POS-58'
    });
    expect(imageNoteForPlan({ imageReason: 'chosen', blockedPrinter: null })).toEqual({ reason: 'chosen' });
    expect(imageNoteForPlan({ imageReason: 'no-printer', blockedPrinter: null })).toEqual({ reason: 'no-printer' });
    expect(imageNoteForPlan({ imageReason: null, blockedPrinter: null })).toEqual({ reason: 'no-printer' });
  });
});

describe('describePrintError', () => {
  it('joins the user message and the action', () => {
    const t = describePrintError({ userMessage: 'No se encontró la foto.', action: 'Reintenta.' }, 'print');
    expect(t.tone).toBe('danger');
    expect(t.title).toBe('No se pudo imprimir');
    expect(t.message).toBe('No se encontró la foto. Reintenta.');
  });

  it('uses the reprint title', () => {
    expect(describePrintError({ userMessage: 'x', action: '' }, 'reprint').title).toBe('No se pudo reimprimir');
  });
});

describe('describeTestResult', () => {
  it('windows: test sheet sent; the check tolerates the normal borderless crop', () => {
    const t = describeTestResult({ method: 'windows', printerName: 'Canon SELPHY', savedPath: null, warning: null });
    expect(t.tone).toBe('success');
    expect(t.title).toBe('Hoja de prueba enviada a Canon SELPHY');
    expect(t.message).toBe(TEST_SHEET_CHECK);
    expect(t.message).toMatch(/normal que se recorten 1–3 mm/);
    expect(t.message).not.toMatch(/marco negro salga completo/);
  });

  it('windows with a status warning: warning tone', () => {
    const t = describeTestResult({
      method: 'windows',
      printerName: 'Canon SELPHY',
      savedPath: null,
      warning: 'Windows reporta "Canon SELPHY" fuera de línea.'
    });
    expect(t.tone).toBe('warning');
    expect(t.message).toContain('fuera de línea');
  });

  it('image: saved, not printed', () => {
    const t = describeTestResult({
      method: 'image',
      printerName: null,
      savedPath: 'exports/print_test_x.png',
      warning: null
    });
    expect(t.tone).toBe('warning');
    expect(t.message).toContain('exports/print_test_x.png');
  });
});

describe('printJobStatusLabel', () => {
  it('never shows the raw English status', () => {
    expect(printJobStatusLabel({ status: 'completed', method: 'image', errorCode: null })).toBe('Imagen guardada');
    expect(printJobStatusLabel({ status: 'completed', method: 'pdf', errorCode: null })).toBe('PDF guardado');
    expect(printJobStatusLabel({ status: 'completed', method: 'windows', errorCode: null })).toBe('Enviada');
    expect(
      printJobStatusLabel({ status: 'completed', method: 'windows', errorCode: PRINTER_STATUS_WARNING_CODE })
    ).toBe('Enviada (revisar impresora)');
    expect(printJobStatusLabel({ status: 'failed', method: 'windows', errorCode: 'PRINT_SEND_FAILED' })).toBe('Falló');
    expect(printJobStatusLabel({ status: 'failed', method: 'windows', errorCode: PRINT_TIMEOUT_CODE })).toBe(
      'Sin confirmar'
    );
    expect(printJobStatusLabel({ status: 'sent', method: 'windows', errorCode: null })).toBe('Enviando…');
  });
});
