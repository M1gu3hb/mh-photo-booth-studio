import { COUNTDOWN_OPTIONS } from '@shared/constants/settings';
import { AppError } from '@shared/errors/appError';
import type { BrandingConfig } from '@shared/constants/branding';
import type { CameraConfig } from '@shared/types/camera';
import type { UpdatableSettings } from '@shared/types/settings';

/**
 * Ports of the argument checks in src/main/ipc/settings.handlers.ts (validateUpdate),
 * branding.handlers.ts (asBranding) and sessions.handlers.ts (camera.setConfig),
 * with identical Spanish messages.
 */

function validationError(message: string): AppError {
  return new AppError({
    code: 'INVALID_SETTINGS',
    message,
    userMessage: 'No se pudo guardar la configuración.',
    action: 'Revisa los valores e intenta de nuevo.',
    severity: 'medium',
    module: 'settings'
  });
}

export function validateSettingsUpdate(input: unknown): UpdatableSettings {
  if (typeof input !== 'object' || input === null) {
    throw validationError('Settings payload must be an object');
  }
  const partial = input as Record<string, unknown>;
  const out: UpdatableSettings = {};

  if ('soundEnabled' in partial) {
    if (typeof partial.soundEnabled !== 'boolean') throw validationError('soundEnabled must be boolean');
    out.soundEnabled = partial.soundEnabled;
  }
  if ('fullscreenDefault' in partial) {
    if (typeof partial.fullscreenDefault !== 'boolean') {
      throw validationError('fullscreenDefault must be boolean');
    }
    out.fullscreenDefault = partial.fullscreenDefault;
  }
  if ('defaultCountdownSeconds' in partial) {
    const value = partial.defaultCountdownSeconds;
    if (typeof value !== 'number' || !(COUNTDOWN_OPTIONS as readonly number[]).includes(value)) {
      throw validationError('defaultCountdownSeconds must be one of the allowed options');
    }
    out.defaultCountdownSeconds = value;
  }
  return out;
}

export function asBranding(raw: unknown): Partial<BrandingConfig> {
  const r = (raw ?? {}) as Record<string, unknown>;
  const out: Partial<BrandingConfig> = {};
  if (typeof r.productName === 'string') out.productName = r.productName;
  if (typeof r.venueName === 'string') out.venueName = r.venueName;
  if (typeof r.welcomeText === 'string') out.welcomeText = r.welcomeText;
  if (typeof r.themeId === 'string') out.themeId = r.themeId;
  return out;
}

export function asCameraConfig(raw: unknown): CameraConfig {
  const r = (raw ?? {}) as Record<string, unknown>;
  return {
    kind: r.kind === 'mock' ? 'mock' : 'webcam',
    deviceId: typeof r.deviceId === 'string' && r.deviceId ? r.deviceId : null,
    label: typeof r.label === 'string' && r.label ? r.label : null
  };
}

/** requireId from sessions.handlers (module 'camera', as on desktop; also used by qr.*). */
export function requireSessionArg(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new AppError({
      code: 'INVALID_ARGUMENT',
      message: `${field} required`,
      userMessage: 'Falta un dato requerido.',
      action: 'Reintenta.',
      severity: 'medium',
      module: 'camera'
    });
  }
  return value;
}
