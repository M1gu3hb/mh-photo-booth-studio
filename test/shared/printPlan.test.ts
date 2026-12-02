import { describe, it, expect } from 'vitest';
import {
  resolvePrintPlan,
  chooseRetryPrinter,
  isStripFormat,
  clampCopies,
  normalizePrintSettings,
  parsePrintSettingsPatch
} from '../../src/shared/lib/printPlan';
import { DEFAULT_PRINT_SETTINGS, MAX_PRINT_COPIES } from '../../src/shared/constants/print';
import type { PrintSettings } from '../../src/shared/types/print';

const STRIP_2X6 = { formatLabel: 'vertical_strip', widthPx: 600, heightPx: 1800 };
const STRIP_BIG = { formatLabel: 'custom', widthPx: 1200, heightPx: 3600 };
const POSTCARD_4X6 = { formatLabel: 'postcard', widthPx: 1200, heightPx: 1800 };
const POSTCARD_LANDSCAPE = { formatLabel: 'postcard', widthPx: 1800, heightPx: 1200 };
const HORIZONTAL_STRIP = { formatLabel: 'custom', widthPx: 1800, heightPx: 600 };

function settings(over: Partial<PrintSettings> = {}): PrintSettings {
  return { ...DEFAULT_PRINT_SETTINGS, ...over };
}

const DIRECT = settings({ method: 'windows', printerName: 'EPSON L8050 Series' });

describe('isStripFormat', () => {
  it('detects vertical 2x6 strips by aspect ratio', () => {
    expect(isStripFormat(STRIP_2X6)).toBe(true);
    expect(isStripFormat(STRIP_BIG)).toBe(true);
  });

  it('treats 4x6 postcards (portrait or landscape) as non-strips', () => {
    expect(isStripFormat(POSTCARD_4X6)).toBe(false);
    expect(isStripFormat(POSTCARD_LANDSCAPE)).toBe(false);
  });

  it('trusts the real aspect over a wrong "vertical_strip" label on a 2:3 template', () => {
    expect(isStripFormat({ formatLabel: 'vertical_strip', widthPx: 1200, heightPx: 1800 })).toBe(false);
  });

  it('detects horizontal strips (6x2)', () => {
    expect(isStripFormat(HORIZONTAL_STRIP)).toBe(true);
  });

  it('falls back to the label when dimensions are unknown', () => {
    expect(isStripFormat({ formatLabel: 'vertical_strip', widthPx: 0, heightPx: 0 })).toBe(true);
    expect(isStripFormat({ formatLabel: 'postcard', widthPx: 0, heightPx: 0 })).toBe(false);
    expect(isStripFormat({ formatLabel: null, widthPx: 0, heightPx: 0 })).toBe(false);
  });
});

describe('clampCopies', () => {
  it('keeps valid integers', () => {
    expect(clampCopies(1)).toBe(1);
    expect(clampCopies(3)).toBe(3);
  });

  it('floors decimals and clamps to 1..MAX_PRINT_COPIES', () => {
    expect(clampCopies(2.9)).toBe(2);
    expect(clampCopies(0)).toBe(1);
    expect(clampCopies(-4)).toBe(1);
    expect(clampCopies(999)).toBe(MAX_PRINT_COPIES);
  });

  it('defaults garbage to 1', () => {
    expect(clampCopies(Number.NaN)).toBe(1);
    expect(clampCopies('3')).toBe(1);
    expect(clampCopies(undefined)).toBe(1);
  });
});

describe('resolvePrintPlan', () => {
  it('keeps the safe image method when nothing is configured (defaults)', () => {
    const plan = resolvePrintPlan(DEFAULT_PRINT_SETTINGS, POSTCARD_4X6, 2);
    expect(plan.method).toBe('image');
    expect(plan.printerName).toBeNull();
    expect(plan.fellBackToImage).toBe(false);
    expect(plan.copies).toBe(2);
  });

  it('prints directly to the configured printer', () => {
    const plan = resolvePrintPlan(DIRECT, POSTCARD_4X6, 1);
    expect(plan.method).toBe('windows');
    expect(plan.printerName).toBe('EPSON L8050 Series');
    expect(plan.fellBackToImage).toBe(false);
  });

  it('falls back to image (flagged) when "windows" is chosen without a printer', () => {
    const plan = resolvePrintPlan(settings({ method: 'windows', printerName: null }), POSTCARD_4X6, 1);
    expect(plan.method).toBe('image');
    expect(plan.printerName).toBeNull();
    expect(plan.fellBackToImage).toBe(true);
  });

  it('treats a blank printer name as not configured', () => {
    const plan = resolvePrintPlan(settings({ method: 'windows', printerName: '   ' }), POSTCARD_4X6, 1);
    expect(plan.method).toBe('image');
    expect(plan.fellBackToImage).toBe(true);
  });

  it('never reports a printer for the image method', () => {
    const plan = resolvePrintPlan(settings({ method: 'image', printerName: 'EPSON' }), POSTCARD_4X6, 1);
    expect(plan.method).toBe('image');
    expect(plan.printerName).toBeNull();
  });

  it('auto: a 2x6 strip goes two side by side on a 4x6 portrait sheet', () => {
    const plan = resolvePrintPlan(DIRECT, STRIP_2X6, 1);
    expect(plan.paperKey).toBe('4x6');
    expect(plan.orientation).toBe('portrait');
    expect(plan.cellCount).toBe(2);
    expect(plan.layout).toBe('2-up');
  });

  it('auto: a 4x6 postcard prints 1-up portrait', () => {
    const plan = resolvePrintPlan(DIRECT, POSTCARD_4X6, 1);
    expect(plan.cellCount).toBe(1);
    expect(plan.layout).toBe('1-up');
    expect(plan.orientation).toBe('portrait');
  });

  it('auto: a landscape postcard uses a landscape sheet (fills the paper)', () => {
    const plan = resolvePrintPlan(DIRECT, POSTCARD_LANDSCAPE, 1);
    expect(plan.cellCount).toBe(1);
    expect(plan.orientation).toBe('landscape');
  });

  it('auto: horizontal strips go 2-up on a landscape sheet', () => {
    const plan = resolvePrintPlan(DIRECT, HORIZONTAL_STRIP, 1);
    expect(plan.cellCount).toBe(2);
    expect(plan.orientation).toBe('landscape');
  });

  it('forced 1-up keeps a single strip per sheet', () => {
    const plan = resolvePrintPlan({ ...DIRECT, layoutMode: '1-up' }, STRIP_2X6, 1);
    expect(plan.cellCount).toBe(1);
    expect(plan.layout).toBe('1-up');
    expect(plan.orientation).toBe('portrait');
  });

  it('forced 2-up duplicates a postcard and picks the orientation that fits best', () => {
    const plan = resolvePrintPlan({ ...DIRECT, layoutMode: '2-up' }, POSTCARD_4X6, 1);
    expect(plan.cellCount).toBe(2);
    expect(plan.layout).toBe('2-up');
    // Two 2:3 photos are larger stacked on a landscape 6x4 than on portrait.
    expect(plan.orientation).toBe('landscape');
  });

  it('works without template info (defaults to 1-up portrait)', () => {
    const plan = resolvePrintPlan(DIRECT, null, 1);
    expect(plan.cellCount).toBe(1);
    expect(plan.orientation).toBe('portrait');
  });

  it('clamps the event copies', () => {
    expect(resolvePrintPlan(DIRECT, POSTCARD_4X6, 0).copies).toBe(1);
    expect(resolvePrintPlan(DIRECT, POSTCARD_4X6, 50).copies).toBe(MAX_PRINT_COPIES);
  });

  it('never sends guest photos to a thermal receipt printer (POS-58): image + named', () => {
    const plan = resolvePrintPlan(settings({ method: 'windows', printerName: 'POS-58' }), STRIP_2X6, 1);
    expect(plan.method).toBe('image');
    expect(plan.printerName).toBeNull();
    expect(plan.blockedPrinter).toBe('POS-58');
    expect(plan.imageReason).toBe('blocked');
    expect(plan.fellBackToImage).toBe(true);
  });

  it('never sends guest photos to a virtual printer (OneNote)', () => {
    const plan = resolvePrintPlan(settings({ method: 'windows', printerName: 'OneNote (Desktop)' }), POSTCARD_4X6, 1);
    expect(plan.method).toBe('image');
    expect(plan.blockedPrinter).toBe('OneNote (Desktop)');
  });

  it('explains why only an image is saved', () => {
    expect(resolvePrintPlan(DIRECT, POSTCARD_4X6, 1).imageReason).toBeNull();
    expect(resolvePrintPlan(DEFAULT_PRINT_SETTINGS, POSTCARD_4X6, 1).imageReason).toBe('no-printer');
    expect(resolvePrintPlan(settings({ method: 'windows' }), POSTCARD_4X6, 1).imageReason).toBe('no-printer');
    expect(resolvePrintPlan(settings({ printerName: 'EPSON L8050 Series' }), POSTCARD_4X6, 1).imageReason).toBe(
      'chosen'
    );
    expect(resolvePrintPlan(DIRECT, POSTCARD_4X6, 1).blockedPrinter).toBeNull();
  });
});

describe('chooseRetryPrinter', () => {
  const INSTALLED = ['POS-58', 'EPSON L8050 Series (Copia 1)'];

  it('keeps the job printer while Windows still lists it', () => {
    expect(chooseRetryPrinter('POS-58', 'EPSON L8050 Series (Copia 1)', INSTALLED)).toBe('POS-58');
  });

  it('switches to the configured printer when the old one vanished (new USB port queue)', () => {
    expect(chooseRetryPrinter('EPSON L8050 Series', 'EPSON L8050 Series (Copia 1)', INSTALLED)).toBe(
      'EPSON L8050 Series (Copia 1)'
    );
  });

  it('never switches to a missing or non-photo configured printer', () => {
    expect(chooseRetryPrinter('EPSON L8050 Series', 'Canon SELPHY', INSTALLED)).toBe('EPSON L8050 Series');
    expect(chooseRetryPrinter('EPSON L8050 Series', 'POS-58', INSTALLED)).toBe('EPSON L8050 Series');
    expect(chooseRetryPrinter('EPSON L8050 Series', null, INSTALLED)).toBe('EPSON L8050 Series');
  });

  describe('same printer under a "(Copia N)" queue, both still listed by Windows', () => {
    const BOTH = ['POS-58', 'EPSON L8050 Series', 'EPSON L8050 Series (Copia 1)'];

    it('moves a job from the old queue to the configured "(Copia 1)" queue', () => {
      expect(chooseRetryPrinter('EPSON L8050 Series', 'EPSON L8050 Series (Copia 1)', BOTH)).toBe(
        'EPSON L8050 Series (Copia 1)'
      );
    });

    it('moves a "(Copia 1)" job back to the configured original queue', () => {
      expect(chooseRetryPrinter('EPSON L8050 Series (Copia 1)', 'EPSON L8050 Series', BOTH)).toBe(
        'EPSON L8050 Series'
      );
    });

    it('also understands the English "(Copy N)" suffix', () => {
      const installed = ['EPSON L8050 Series', 'EPSON L8050 Series (Copy 2)'];
      expect(chooseRetryPrinter('EPSON L8050 Series', 'EPSON L8050 Series (Copy 2)', installed)).toBe(
        'EPSON L8050 Series (Copy 2)'
      );
    });

    it('keeps the job printer when the configured one is a different printer', () => {
      expect(chooseRetryPrinter('HP-Deskjet', 'EPSON L8050 Series', ['HP-Deskjet', 'EPSON L8050 Series'])).toBe(
        'HP-Deskjet'
      );
    });

    it('never moves to a non-photo or uninstalled "(Copia N)" queue', () => {
      expect(chooseRetryPrinter('POS-58', 'POS-58 (Copia 1)', ['POS-58', 'POS-58 (Copia 1)'])).toBe('POS-58');
      expect(chooseRetryPrinter('EPSON L8050 Series', 'EPSON L8050 Series (Copia 2)', BOTH)).toBe(
        'EPSON L8050 Series'
      );
    });
  });
});

describe('normalizePrintSettings', () => {
  it('returns the defaults for an empty store', () => {
    expect(normalizePrintSettings({})).toEqual(DEFAULT_PRINT_SETTINGS);
  });

  it('keeps valid stored values', () => {
    expect(
      normalizePrintSettings({ printerName: 'Canon SELPHY', method: 'windows', layoutMode: '2-up', paperSource: 'sheet' })
    ).toEqual({ printerName: 'Canon SELPHY', method: 'windows', layoutMode: '2-up', paperSource: 'sheet' });
  });

  it('repairs corrupt values to the safe defaults', () => {
    expect(
      normalizePrintSettings({ printerName: '  ', method: 'fax', layoutMode: '9-up', paperSource: 'roll' })
    ).toEqual(DEFAULT_PRINT_SETTINGS);
  });
});

describe('parsePrintSettingsPatch', () => {
  it('accepts a full valid patch', () => {
    const r = parsePrintSettingsPatch({ printerName: ' EPSON ', method: 'windows', layoutMode: 'auto', paperSource: 'driver' });
    expect(r).toEqual({
      ok: true,
      patch: { printerName: 'EPSON', method: 'windows', layoutMode: 'auto', paperSource: 'driver' }
    });
  });

  it('accepts partial patches and null/empty printer (= none)', () => {
    expect(parsePrintSettingsPatch({ printerName: null })).toEqual({ ok: true, patch: { printerName: null } });
    expect(parsePrintSettingsPatch({ printerName: '' })).toEqual({ ok: true, patch: { printerName: null } });
    expect(parsePrintSettingsPatch({})).toEqual({ ok: true, patch: {} });
  });

  it('rejects non-objects and invalid values', () => {
    expect(parsePrintSettingsPatch(null).ok).toBe(false);
    expect(parsePrintSettingsPatch('x').ok).toBe(false);
    expect(parsePrintSettingsPatch({ method: 'pdf' }).ok).toBe(false);
    expect(parsePrintSettingsPatch({ layoutMode: '3-up' }).ok).toBe(false);
    expect(parsePrintSettingsPatch({ paperSource: 'roll' }).ok).toBe(false);
    expect(parsePrintSettingsPatch({ printerName: 42 }).ok).toBe(false);
    expect(parsePrintSettingsPatch({ printerName: 'x'.repeat(300) }).ok).toBe(false);
  });
});
