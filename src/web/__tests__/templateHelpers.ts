import type { TemplateSlotRecord } from '@shared/types/entities';
import type { TemplateSlotInput } from '@shared/types/templates';

/** Minimal PNG header (IHDR with width/height), as in test/main/templateService.test.ts. */
export function makePng(width: number, height: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

export function slot(over: Partial<TemplateSlotInput> & Pick<TemplateSlotInput, 'slotKey'>): TemplateSlotInput {
  return {
    slotType: 'photo',
    x: 0,
    y: 0,
    width: 400,
    height: 400,
    rotation: 0,
    zIndex: 1,
    fitMode: 'cover',
    ...over
  };
}

/** Two photos + one QR, with a zIndex tie and a non-default fit, rotation and decimals. */
export const SLOTS: TemplateSlotInput[] = [
  slot({ slotKey: 'photo_1', x: 10, y: 20, zIndex: 2 }),
  slot({ slotKey: 'photo_2', x: 10, y: 600.5, rotation: 3.5, zIndex: 2, fitMode: 'contain' }),
  slot({ slotType: 'qr', slotKey: 'qr', x: 900, y: 1500, width: 250, height: 250, zIndex: 1 })
];

/** Id/timestamp-free view of stored slots, in the order the service returns them. */
export const slotView = (slots: TemplateSlotRecord[]): TemplateSlotInput[] =>
  slots.map(({ slotType, slotKey, x, y, width, height, rotation, zIndex, fitMode }) => ({
    slotType,
    slotKey,
    x,
    y,
    width,
    height,
    rotation,
    zIndex,
    fitMode
  }));
