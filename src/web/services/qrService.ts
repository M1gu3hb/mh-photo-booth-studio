import QRCode from 'qrcode';
import { AppError, toAppError } from '@shared/errors/appError';
import type { EventRecord, QrLinkRecord } from '@shared/types/entities';
import type { WebDb } from '../db/schema';
import { assertDataPath, putInTx, queued, storageError, writeTx } from '../files/fileStore';
import { logError } from '../logging/ringLog';

/** Same rule as QRService.isValidQrUrl: only http(s) links. */
export function isValidQrUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/** data:image/png;base64,… → PNG Blob (the QR is stored like the desktop's event_qr.png). */
function dataUrlToBlob(dataUrl: string): Blob {
  const [header, base64] = dataUrl.split(',', 2);
  const type = /^data:([^;]+)/.exec(header)?.[1] ?? 'image/png';
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type });
}

/**
 * Port of QRService: renders the event QR offline (600 px, margin 1, ECL M),
 * stores it at events/event_<e>/qr/event_qr.png and upserts the event's qr_links
 * row in the same strict transaction. Returns the PNG data URL for the compositor.
 */
export class WebQrService {
  private readonly db: WebDb;

  constructor(db: WebDb) {
    this.db = db;
  }

  validate(url: string): boolean {
    return isValidQrUrl(url);
  }

  /** QR data URL for the event, or null when QR is off; throws QR_INVALID when on with a bad link. */
  async ensureForEvent(eventId: string): Promise<string | null> {
    const event = await this.db.get('events', eventId);
    if (!event || !event.qrEnabled || !event.qrLink) return null;
    if (!isValidQrUrl(event.qrLink)) {
      throw new AppError({
        code: 'QR_INVALID',
        message: 'Invalid QR url',
        userMessage: 'El link del QR no es válido.',
        action: 'Corrige el link del QR en la configuración del evento.',
        severity: 'medium',
        module: 'qr'
      });
    }

    const dataUrl = await QRCode.toDataURL(event.qrLink, { width: 600, margin: 1, errorCorrectionLevel: 'M' });
    try {
      await this.store(event, event.qrLink, dataUrlToBlob(dataUrl));
    } catch (err) {
      // The stored event_qr.png and its qr_links row are bookkeeping; the QR on the
      // guest's print is what matters, so a failed write is logged, never fatal.
      logError(toAppError(storageError(err) ?? err, 'qr'));
    }
    return dataUrl;
  }

  /** event_qr.png + the event's qr_links upsert, in one strict transaction. */
  private async store(event: EventRecord, link: string, png: Blob): Promise<void> {
    const path = `events/event_${event.id}/qr/event_qr.png`;
    assertDataPath(path);
    const tx = writeTx(this.db, ['files', 'qrLinks']);
    const links = tx.objectStore('qrLinks');
    const existing = (await links.index('eventId').getAll(event.id)).find((entry) => entry.scope === 'event');
    const now = new Date().toISOString();
    const row: QrLinkRecord = existing
      ? { ...existing, url: link, qrImagePath: path, label: event.name, updatedAt: now }
      : {
          id: crypto.randomUUID(),
          eventId: event.id,
          label: event.name,
          url: link,
          qrImagePath: path,
          scope: 'event',
          createdAt: now,
          updatedAt: now
        };
    queued(links.put(row));
    putInTx(tx, path, png);
    await tx.done;
  }
}
