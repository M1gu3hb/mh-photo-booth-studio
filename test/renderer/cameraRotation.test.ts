import { describe, it, expect } from 'vitest';
import { rotatedVideoStyle } from '../../src/renderer/lib/camera/rotation';

describe('rotatedVideoStyle (REN-05)', () => {
  it('sizes a 90° preview to the swapped measured box so nothing is cropped', () => {
    const style = rotatedVideoStyle(90, false, 1, 'cover', { w: 800, h: 600 });
    expect(style.width).toBe('600px');
    expect(style.height).toBe('800px');
    expect(style.objectFit).toBe('contain');
    expect(style.transform).toBe('translate(-50%, -50%) rotate(90deg) scale(1, 1)');
  });

  it('falls back to an inset rotation only while the box is not measured yet', () => {
    const style = rotatedVideoStyle(270, false, 1, 'cover', { w: 0, h: 0 });
    expect(style.inset).toBe(0);
    expect(style.objectFit).toBe('contain');
  });

  it('fills the box (cover) at 0° for the operator, contain when asked', () => {
    expect(rotatedVideoStyle(0, false, 1, 'cover', { w: 800, h: 600 }).objectFit).toBe('cover');
    expect(rotatedVideoStyle(0, false, 1, 'contain', { w: 800, h: 600 }).objectFit).toBe('contain');
  });

  it('carries mirror and a clamped zoom in the scale', () => {
    expect(rotatedVideoStyle(0, true, 2, 'cover', { w: 1, h: 1 }).transform).toBe('rotate(0deg) scale(-2, 2)');
    expect(rotatedVideoStyle(0, false, 9, 'cover', { w: 1, h: 1 }).transform).toBe('rotate(0deg) scale(3, 3)');
  });
});
