import { AppError } from '@shared/errors/appError';
import type { ErrorModule } from '@shared/types/result';

/** Error code for API surface that the browser build does not (yet) provide. */
export const NO_DISPONIBLE_WEB = 'NO_DISPONIBLE_WEB';

export const UNSUPPORTED_MESSAGE = 'Esta función no está disponible en la versión web.';
export const UNSUPPORTED_ACTION = 'Úsala en la app de escritorio.';

/**
 * Friendly AppError for a feature that only exists in the desktop app.
 * `userMessage`/`action` can be overridden for a more specific explanation
 * (e.g. the phone remote), but the code is always NO_DISPONIBLE_WEB.
 */
export function unsupportedError(
  module: ErrorModule,
  userMessage: string = UNSUPPORTED_MESSAGE,
  action: string = UNSUPPORTED_ACTION
): AppError {
  return new AppError({
    code: NO_DISPONIBLE_WEB,
    message: 'Not available in the web build',
    userMessage,
    action,
    severity: 'low',
    module
  });
}
