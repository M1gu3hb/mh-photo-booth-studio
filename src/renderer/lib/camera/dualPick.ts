import { resolveCameraDevice, type DeviceLite } from './health';

/** Outcome of finding a saved dual-mode camera (photo or video panel) again. */
export interface HealedPick {
  id: string;
  /** Found again by label (new USB port): save the new id. Never true for a fallback. */
  persist: boolean;
  /** Saved camera not plugged in: its label, to warn the operator (the saved pick is kept). */
  missing: string | null;
}

/**
 * Saved id → same id or same (unique) label in the current list → `fallback`.
 * The fallback is only used for this run: the saved choice stays in storage so
 * the real camera is picked again once it is plugged in (GAP3-03).
 */
export function healDualPick(
  cams: readonly DeviceLite[],
  savedId: string,
  savedLabel: string,
  fallback: string
): HealedPick {
  if (!savedId) return { id: fallback, persist: false, missing: null };
  const found = resolveCameraDevice(cams, { deviceId: savedId, label: savedLabel }, { allowDefault: false });
  if (found?.deviceId) return { id: found.deviceId, persist: found.match === 'label', missing: null };
  return { id: fallback, persist: false, missing: savedLabel || 'la cámara guardada' };
}
