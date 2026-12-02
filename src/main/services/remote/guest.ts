import type { LiveSessionPhase } from '@shared/types/live';
import type { RemoteGuest, RemotePhotoState, RemoteScreenKind, RemoteVideoState } from '@shared/types/remote';
import type { GuestCandidate } from './protocol';

/**
 * "Último invitado" on the phone (folio + QR to show the guest). A wrong QR
 * here hands one guest the link to another guest's photos, so the slot is
 * conservative: it only takes a guest from a FINISHED session (photo review,
 * video not recording) and it is emptied as soon as that guest can no longer
 * be the current one — a new capture starts, the event changes, the same
 * station shows a different folio, or the server starts/stops.
 */

const CAPTURE_PHASES: readonly LiveSessionPhase[] = ['countdown', 'capturing', 'flash', 'composing'];

export function isCapturePhase(phase: LiveSessionPhase): boolean {
  return CAPTURE_PHASES.includes(phase);
}

/** A new photo session began: a capture phase right after idle/review (or no state). */
export function photoSessionStarted(prev: RemotePhotoState | null, next: RemotePhotoState): boolean {
  return isCapturePhase(next.phase) && (prev === null || !isCapturePhase(prev.phase));
}

/** A new video recording began. */
export function videoRecordingStarted(prev: RemoteVideoState | null, next: RemoteVideoState): boolean {
  return next.recording && prev?.recording !== true;
}

export class GuestSlot {
  private guest: RemoteGuest | null = null;
  private eventName = '';

  get(): RemoteGuest | null {
    return this.guest;
  }

  /** Empties the slot. True when it held a guest. */
  clear(): boolean {
    if (!this.guest) return false;
    this.guest = null;
    this.eventName = '';
    return true;
  }

  /** The operator switched events: the previous event's guest is gone (unknown names are ignored). */
  forgetIfEventChanged(eventName: string): boolean {
    if (!this.guest || eventName.length === 0 || this.eventName.length === 0) return false;
    return eventName === this.eventName ? false : this.clear();
  }

  /**
   * A finished session's folio/QR. A complete one replaces the slot; a
   * different folio of the same kind without its QR yet (upload pending or
   * failed) empties it, so the previous guest's QR is never offered meanwhile.
   * True when the slot changed.
   */
  offer(kind: RemoteScreenKind, candidate: GuestCandidate, eventName: string): boolean {
    const { folio, qrDataUrl } = candidate;
    if (!folio) return false;
    if (!qrDataUrl) {
      return this.guest !== null && this.guest.kind === kind && this.guest.folio !== folio ? this.clear() : false;
    }
    if (this.guest?.kind === kind && this.guest.folio === folio && this.guest.qrDataUrl === qrDataUrl) return false;
    this.guest = { kind, folio, qrDataUrl };
    this.eventName = eventName;
    return true;
  }
}
