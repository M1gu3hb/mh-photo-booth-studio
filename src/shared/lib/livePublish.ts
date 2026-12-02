import type { LivePublishStatus } from '@shared/types/live';

/** Seconds the QR screen stays (once the QR arrived or the upload failed) before the next guest. */
export const QR_AUTO_RESET_SECONDS = 20;

/**
 * Upper bound while the upload is still running (QR mode): a hung upload must
 * never freeze the booth. The worst normal case is two 60 s web requests in a
 * row (creating the event folio, then the upload — or a "Repetir foto" upload
 * that waits for the previous one), so this outlives 2 × 60 s plus a margin.
 */
export const QR_UPLOAD_MAX_WAIT_SECONDS = 135;

/**
 * QR mode: while the photo is uploading, a guest-side "Siguiente" is ignored
 * for this long (the QR usually lands within a few seconds). After it, the
 * guest may move on — a hanging Wi-Fi must not hold every guest for minutes.
 */
export const GUEST_FINALIZE_GRACE_MS = 15_000;

export interface QrAutoResetInput {
  autoMode: boolean;
  qrInsteadOfPrint: boolean;
  /** The session is on its review screen. */
  inReview: boolean;
  /** Publish state of the session ('idle' when the event does not publish). */
  publishStatus: LivePublishStatus;
}

/**
 * Milliseconds until the "QR al terminar" screen resets for the next guest, or
 * null when no auto-reset applies. The short countdown only starts once the QR
 * is on screen (or the upload failed); while uploading only the safe upper bound
 * runs, so a slow network no longer sends the guest away before the QR appears.
 */
export function qrAutoResetDelayMs(input: QrAutoResetInput): number | null {
  if (!(input.autoMode && input.qrInsteadOfPrint && input.inReview)) return null;
  const seconds =
    input.publishStatus === 'uploading' ? QR_UPLOAD_MAX_WAIT_SECONDS : QR_AUTO_RESET_SECONDS;
  return seconds * 1000;
}

/** QR mode upload that has been running past the grace period. */
export function isSlowUpload(publishStatus: LivePublishStatus, uploadingForMs: number): boolean {
  return publishStatus === 'uploading' && uploadingForMs >= GUEST_FINALIZE_GRACE_MS;
}

/**
 * Whether an explicit guest-side "Siguiente" (public view button, button box,
 * phone) may end the session. In QR mode it is ignored during the first
 * seconds of the upload, so the guest does not leave just before the QR shows
 * up; after GUEST_FINALIZE_GRACE_MS it works again. The operator's own
 * Finalizar always works. A background tap never ends the QR screen.
 */
export function canGuestFinalize(
  qrInsteadOfPrint: boolean,
  publishStatus: LivePublishStatus,
  uploadingForMs: number
): boolean {
  if (!qrInsteadOfPrint || publishStatus !== 'uploading') return true;
  return isSlowUpload(publishStatus, uploadingForMs);
}

/** Guest-facing line for the review screen while there is no QR to show yet (null = none). */
export function publicPublishMessage(
  publishStatus: LivePublishStatus,
  qrInsteadOfPrint: boolean,
  slow = false
): string | null {
  if (publishStatus === 'uploading') {
    return slow && qrInsteadOfPrint
      ? 'Tu foto sigue subiéndose… Si no puedes esperar, pulsa Siguiente y pide tu folio al operador.'
      : 'Subiendo tu foto… en unos segundos aparece tu código QR.';
  }
  if (publishStatus === 'failed' && qrInsteadOfPrint) {
    return 'No pudimos subir tu foto en este momento. Pide ayuda al operador.';
  }
  return null;
}
