import { describe, it, expect } from 'vitest';
import { sheetPageGeometry, buildSheetHtml } from '../../src/main/services/print/sheetHtml';

describe('sheetPageGeometry', () => {
  it('maps a 1200x1800 sheet (300 DPI) to a portrait 4x6 page', () => {
    const g = sheetPageGeometry(1200, 1800);
    expect(g.pageWidthIn).toBe(4);
    expect(g.pageHeightIn).toBe(6);
    expect(g.rotate).toBe(false);
    expect(g.pageSizeMicrons).toEqual({ width: 101600, height: 152400 });
  });

  it('keeps the page portrait and rotates a landscape sheet onto it', () => {
    const g = sheetPageGeometry(1800, 1200);
    expect(g.pageWidthIn).toBe(4);
    expect(g.pageHeightIn).toBe(6);
    expect(g.rotate).toBe(true);
    expect(g.pageSizeMicrons).toEqual({ width: 101600, height: 152400 });
  });

  it('handles other paper sizes (letter at 300 DPI)', () => {
    const g = sheetPageGeometry(2550, 3300);
    expect(g.pageWidthIn).toBe(8.5);
    expect(g.pageHeightIn).toBe(11);
    expect(g.pageSizeMicrons).toEqual({ width: 215900, height: 279400 });
  });

  it('falls back to 4x6 when the sheet size is unknown (retry without dims)', () => {
    const g = sheetPageGeometry(0, 0);
    expect(g.pageWidthIn).toBe(4);
    expect(g.pageHeightIn).toBe(6);
    expect(g.rotate).toBe(false);
  });

  it('uses the stored orientation when the size is unknown (landscape retry still rotates)', () => {
    const g = sheetPageGeometry(0, 0, 'landscape');
    expect(g.pageWidthIn).toBe(4);
    expect(g.pageHeightIn).toBe(6);
    expect(g.rotate).toBe(true);
  });

  it('ignores the orientation hint when the real size is known', () => {
    expect(sheetPageGeometry(1200, 1800, 'landscape').rotate).toBe(false);
    expect(sheetPageGeometry(1800, 1200, 'portrait').rotate).toBe(true);
  });
});

describe('buildSheetHtml', () => {
  it('references the sheet file next to it — never a data: URL', () => {
    const html = buildSheetHtml('sheet.png', sheetPageGeometry(1200, 1800));
    expect(html).not.toContain('data:');
    expect(html).toContain('src="sheet.png"');
  });

  it('sets an exact borderless @page and a full-page image', () => {
    const html = buildSheetHtml('sheet.png', sheetPageGeometry(1200, 1800));
    expect(html).toContain('@page { size: 4in 6in; margin: 0; }');
    expect(html).toContain('width: 100%');
    expect(html).not.toContain('rotate(');
  });

  it('rotates a landscape sheet 90° inside the portrait page', () => {
    const html = buildSheetHtml('sheet.png', sheetPageGeometry(1800, 1200));
    expect(html).toContain('@page { size: 4in 6in; margin: 0; }');
    expect(html).toContain('rotate(90deg)');
    expect(html).toContain('width: 6in');
    expect(html).toContain('height: 4in');
  });

  it('blocks scripts and remote content with a restrictive CSP', () => {
    const html = buildSheetHtml('sheet.png', sheetPageGeometry(1200, 1800));
    expect(html).toContain("default-src 'none'");
    expect(html).not.toContain('<script');
  });

  it('rejects unsafe image file names', () => {
    expect(() => buildSheetHtml('../evil.png', sheetPageGeometry(1200, 1800))).toThrow();
    expect(() => buildSheetHtml('a"onerror="x.png', sheetPageGeometry(1200, 1800))).toThrow();
  });
});
