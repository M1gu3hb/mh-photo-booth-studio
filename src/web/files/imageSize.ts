export interface ImageSize {
  width: number;
  height: number;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function pngSize(view: DataView): ImageSize | null {
  if (view.byteLength < 24) return null;
  if (!PNG_SIGNATURE.every((byte, i) => view.getUint8(i) === byte)) return null;
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/** SOFn markers carry the frame size; C4 (DHT), C8 (JPG) and CC (DAC) do not. */
function isFrameMarker(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

function jpegSize(view: DataView): ImageSize | null {
  if (view.byteLength < 4 || view.getUint8(0) !== 0xff || view.getUint8(1) !== 0xd8) return null;
  let offset = 2;
  while (offset + 9 < view.byteLength) {
    if (view.getUint8(offset) !== 0xff) return null;
    const marker = view.getUint8(offset + 1);
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    if (isFrameMarker(marker)) {
      return { width: view.getUint16(offset + 7), height: view.getUint16(offset + 5) };
    }
    offset += 2 + view.getUint16(offset + 2);
  }
  return null;
}

/**
 * Pixel size read from the PNG IHDR or the JPEG SOF header, exactly like the
 * desktop's image-size (raw stored size, no EXIF rotation), so a template keeps
 * the same widthPx/heightPx on both builds. Null when the header is not readable.
 */
export function headerImageSize(bytes: ArrayBuffer): ImageSize | null {
  const view = new DataView(bytes);
  const size = pngSize(view) ?? jpegSize(view);
  return size && size.width > 0 && size.height > 0 ? size : null;
}

/**
 * Header size first; when the header cannot be read, the browser decodes the image
 * with createImageBitmap (unavailable in Node specs, where it resolves to null).
 */
export async function readImageSize(blob: Blob): Promise<ImageSize | null> {
  const fromHeader = headerImageSize(await blob.arrayBuffer());
  if (fromHeader) return fromHeader;
  if (typeof createImageBitmap !== 'function') return null;
  try {
    const bitmap = await createImageBitmap(blob);
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return size.width > 0 && size.height > 0 ? size : null;
  } catch {
    return null;
  }
}
