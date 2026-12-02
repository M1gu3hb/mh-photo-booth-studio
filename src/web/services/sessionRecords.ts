import { AppError } from '@shared/errors/appError';
import type { OutputType, SessionOutputRecord, SessionPhotoRecord, SessionRecord } from '@shared/types/entities';
import type { ErrorModule } from '@shared/types/result';
import type { WebSessionRecord } from '../db/schema';

/**
 * Records, paths and errors of capture sessions, with the exact shapes, key order
 * and Spanish texts of src/main/services/sessions/SessionService.ts (key order
 * matters: history.exportSession writes them into session.json).
 */

/** sessionError() of SessionService (module 'camera'). */
export function sessionError(code: string, userMessage: string, action: string, module: ErrorModule = 'camera'): AppError {
  return new AppError({ code, message: userMessage, userMessage, action, severity: 'high', module });
}

export const sessionGone = (module: ErrorModule = 'camera'): AppError =>
  sessionError('SESSION_NOT_FOUND', 'La sesión ya no existe.', 'Inicia una nueva sesión.', module);

/** readDataUrl() errors of SessionService (module 'storage'). */
export function sessionFileError(missingPath: boolean): AppError {
  return new AppError({
    code: 'FILE_WRITE_FAILED',
    message: missingPath ? 'No output path' : 'Missing session file',
    userMessage: missingPath ? 'Esta sesión no tiene imagen final.' : 'No se encontró el archivo de la sesión.',
    action: 'Vuelve a componer la sesión.',
    severity: 'medium',
    module: 'storage'
  });
}

export const originalsDir = (eventId: string, sessionId: string): string =>
  `events/event_${eventId}/originals/session_${sessionId}`;

export const outputsDir = (eventId: string, sessionId: string): string =>
  `events/event_${eventId}/outputs/session_${sessionId}`;

/** photo_NN.jpg (1-based, two digits), as savePhoto names originals. */
export const photoFileName = (photoIndex: number): string => `photo_${String(photoIndex + 1).padStart(2, '0')}.jpg`;

/** The record the renderer gets: the web-only fields (origin, publishOnWeb) never leave storage. */
export function publicSession(record: WebSessionRecord): SessionRecord {
  const { origin: _origin, publishOnWeb: _publishOnWeb, ...session } = record;
  return session;
}

export interface NewSessionInput {
  eventId: string;
  templateId: string;
  photoCount: number;
}

/** A new in-progress session in the desktop `sessions` column order, created by the browser. */
export function newSession(input: NewSessionInput): WebSessionRecord {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    eventId: input.eventId,
    templateId: input.templateId,
    photoCount: input.photoCount,
    status: 'in_progress',
    finalOutputPath: null,
    thumbnailPath: null,
    notes: null,
    createdAt: now,
    updatedAt: now,
    origin: 'web'
  };
}

export interface NewPhotoInput {
  sessionId: string;
  photoIndex: number;
  originalPath: string;
  widthPx: number | null;
  heightPx: number | null;
}

/** A session_photos row in column order. */
export function newPhoto(input: NewPhotoInput): SessionPhotoRecord {
  return {
    id: crypto.randomUUID(),
    sessionId: input.sessionId,
    photoIndex: input.photoIndex,
    originalPath: input.originalPath,
    processedPath: null,
    widthPx: input.widthPx,
    heightPx: input.heightPx,
    createdAt: new Date().toISOString()
  };
}

export interface NewOutputInput {
  id: string;
  sessionId: string;
  outputType: OutputType;
  filePath: string;
  widthPx: number | null;
  heightPx: number | null;
  format: string;
}

/** A session_outputs row in column order. */
export function newOutput(input: NewOutputInput): SessionOutputRecord {
  return {
    id: input.id,
    sessionId: input.sessionId,
    outputType: input.outputType,
    filePath: input.filePath,
    widthPx: input.widthPx,
    heightPx: input.heightPx,
    format: input.format,
    createdAt: new Date().toISOString()
  };
}

/** The composed result the renderer hands to saveComposition (bytes already copied into Blobs). */
export interface CompositionFiles {
  png: Blob;
  jpg: Blob;
  thumb: Blob;
  widthPx: number;
  heightPx: number;
  outputType: OutputType;
}
