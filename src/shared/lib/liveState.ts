import type { LivePrintStatus, LivePublishStatus, LiveSessionPhase, LiveSessionState } from '@shared/types/live';

/** SessionScreen's own step (the public phase is derived from it). */
export type SessionMode = 'setup' | 'capturing' | 'composing' | 'review';

/** Web publish fields of the session on screen (see useSessionPublish). */
export interface LivePublishInput {
  status: LivePublishStatus;
  folio: string | null;
  qrDataUrl: string | null;
}

/** Everything SessionScreen knows that the public view and the phone mirror. */
export interface LiveStateInput {
  mode: SessionMode;
  flashing: boolean;
  countdown: number | null;
  currentIndex: number;
  photoCount: number;
  poseText: string;
  autoMode: boolean;
  eventName: string;
  publish: LivePublishInput;
  qrInsteadOfPrint: boolean;
  printStatus: LivePrintStatus;
  cameraDeviceId: string | null;
  mirrored: boolean;
  rotation: number;
  zoom: number;
}

/** Screen mode + capture step → the phase shown on the public view / phone. */
export function livePhase(mode: SessionMode, flashing: boolean, countdown: number | null): LiveSessionPhase {
  if (mode === 'setup') return 'idle';
  if (mode === 'composing' || mode === 'review') return mode;
  if (flashing) return 'flash';
  return countdown !== null ? 'countdown' : 'capturing';
}

/**
 * The live state SessionScreen broadcasts (public view + phone). The guest's
 * folio/QR travel ONLY in review, so a previous guest's QR is never shown
 * during the next guest's capture.
 */
export function buildLiveState(input: LiveStateInput): LiveSessionState {
  const inReview = input.mode === 'review';
  return {
    phase: livePhase(input.mode, input.flashing, input.countdown),
    photoIndex: input.currentIndex,
    photoCount: input.photoCount,
    countdown: input.countdown,
    poseText: input.poseText,
    autoMode: input.autoMode,
    eventName: input.eventName,
    qrDataUrl: inReview ? input.publish.qrDataUrl : null,
    folio: inReview ? input.publish.folio : null,
    publishStatus: inReview ? input.publish.status : 'idle',
    qrInsteadOfPrint: input.qrInsteadOfPrint,
    printStatus: input.printStatus,
    // The camera really taking the photos (after any fallback), so guests
    // always frame themselves on the same physical camera (GAP3-03).
    cameraDeviceId: input.cameraDeviceId,
    mirrored: input.mirrored,
    rotation: input.rotation,
    zoom: input.zoom
  };
}

/**
 * State published when Sesión closes (REM-09): no session, no guest QR and no
 * auto mode (a guest tap would reach nobody), while the camera framing stays so
 * the public preview does not jump to another camera.
 */
export function idleLiveState(last: LiveSessionState): LiveSessionState {
  return {
    ...last,
    phase: 'idle',
    photoIndex: 0,
    countdown: null,
    poseText: '',
    autoMode: false,
    qrDataUrl: null,
    folio: null,
    publishStatus: 'idle',
    qrInsteadOfPrint: false,
    printStatus: 'idle'
  };
}
