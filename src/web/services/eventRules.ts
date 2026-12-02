import { EVENT_TYPES } from '@shared/constants/eventTypes';
import { MAX_DEFAULT_COPIES, PHOTO_COUNT_OPTIONS } from '@shared/constants/event';
import { AppError } from '@shared/errors/appError';
import type { EventInput } from '@shared/types/events';

/**
 * Port of EventService.validateInput (src/main/services/events/EventService.ts) and
 * of requireString / asEventInput (src/main/ipc/events.handlers.ts), with identical
 * Spanish messages. parity.events.spec.ts runs both sides on the same inputs.
 */

/** Same settings keys as the desktop, so a backup moves between both builds unchanged. */
export const ACTIVE_EVENT_KEY = 'active_event_id';
export const readyKey = (eventId: string): string => `event_ready:${eventId}`;

export function invalidEvent(message: string): AppError {
  return new AppError({
    code: 'INVALID_EVENT',
    message,
    userMessage: message,
    action: 'Corrige el dato e intenta de nuevo.',
    severity: 'medium',
    module: 'event'
  });
}

export function isValidHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export function validateEventInput(input: EventInput): void {
  if (!input.name || input.name.trim().length === 0) {
    throw invalidEvent('El nombre del evento es obligatorio.');
  }
  if (!EVENT_TYPES.some((t) => t.key === input.eventType)) {
    throw invalidEvent('Selecciona un tipo de evento válido.');
  }
  if (!(PHOTO_COUNT_OPTIONS as readonly number[]).includes(input.defaultPhotoCount)) {
    throw invalidEvent('El número de fotos debe ser 2, 3 o 4.');
  }
  if (!Number.isInteger(input.defaultCopies) || input.defaultCopies < 1 || input.defaultCopies > MAX_DEFAULT_COPIES) {
    throw invalidEvent(`Las copias por defecto deben estar entre 1 y ${MAX_DEFAULT_COPIES}.`);
  }
  if (!input.enablePhotos && !input.enableVideos) {
    throw invalidEvent('Activa al menos un modo: sesión de fotos o videos.');
  }
  if (input.qrEnabled) {
    if (!input.qrLink || input.qrLink.trim().length === 0) {
      throw invalidEvent('Si activas el QR, ingresa el link de destino.');
    }
    if (!isValidHttpUrl(input.qrLink.trim())) {
      throw invalidEvent('El link del QR no es válido (usa http:// o https://).');
    }
  }
}

/** requireString from events.handlers: a non-empty id argument. */
export function requireEventId(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AppError({
      code: 'INVALID_ARGUMENT',
      message: `${field} must be a non-empty string`,
      userMessage: 'Falta un dato requerido.',
      action: 'Reintenta la acción.',
      severity: 'medium',
      module: 'event'
    });
  }
  return value;
}

/** Coerces an untyped payload into an EventInput (the service re-validates). */
export function asEventInput(raw: unknown): EventInput {
  if (typeof raw !== 'object' || raw === null) {
    throw new AppError({
      code: 'INVALID_ARGUMENT',
      message: 'Event payload must be an object',
      userMessage: 'Los datos del evento no son válidos.',
      action: 'Revisa el formulario e intenta de nuevo.',
      severity: 'medium',
      module: 'event'
    });
  }
  const r = raw as Record<string, unknown>;
  return {
    name: typeof r.name === 'string' ? r.name : '',
    eventType: typeof r.eventType === 'string' ? r.eventType : '',
    eventDate: typeof r.eventDate === 'string' && r.eventDate ? r.eventDate : null,
    clientReference: typeof r.clientReference === 'string' && r.clientReference ? r.clientReference : null,
    templateId: typeof r.templateId === 'string' && r.templateId ? r.templateId : null,
    defaultPhotoCount: typeof r.defaultPhotoCount === 'number' ? r.defaultPhotoCount : 3,
    defaultCopies: typeof r.defaultCopies === 'number' ? r.defaultCopies : 1,
    qrEnabled: r.qrEnabled === true,
    qrLink: typeof r.qrLink === 'string' && r.qrLink ? r.qrLink : null,
    enablePhotos: r.enablePhotos !== false,
    enableVideos: r.enableVideos === true,
    webUploadEnabled: r.webUploadEnabled === true,
    videoTemplateId: typeof r.videoTemplateId === 'string' && r.videoTemplateId ? r.videoTemplateId : null
  };
}
