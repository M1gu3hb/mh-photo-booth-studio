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

/** A folio as seen in one event (folios of another event are other guests). */
interface GuestKey {
  folio: string;
  eventName: string;
}

const OTHER_KIND: Record<RemoteScreenKind, RemoteScreenKind> = { photo: 'video', video: 'photo' };

function sameKey(key: GuestKey | null, folio: string, eventName: string): boolean {
  return key !== null && key.folio === folio && key.eventName === eventName;
}

export class GuestSlot {
  private guest: RemoteGuest | null = null;
  private eventName = '';
  /** Last guest taken from each station. */
  private readonly accepted: Record<RemoteScreenKind, GuestKey | null> = { photo: null, video: null };
  /**
   * A station's last guest once the OTHER station moved on (its own capture
   * began or its guest took the slot). The renderer keeps re-sending a
   * station's last folio/QR with every state change (Sesión in review, Videos
   * after a clip), so in Modo doble an old guest would otherwise come back and
   * replace the current one. Never reset by clear(): a re-offer after a restart
   * of the server is just as stale.
   */
  private readonly retired: Record<RemoteScreenKind, GuestKey | null> = { photo: null, video: null };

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

  /**
   * A capture of `kind` began (photo countdown / video recording): the slot
   * empties and the other station's last guest can no longer come back. The
   * station's own guest is not retired: a single-photo «Repetir» republishes
   * the same folio, which must still reach the phone afterwards.
   */
  sessionStarted(kind: RemoteScreenKind): boolean {
    this.retire(OTHER_KIND[kind]);
    return this.clear();
  }

  private retire(kind: RemoteScreenKind): void {
    const last = this.accepted[kind];
    if (last) this.retired[kind] = last;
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
   * A retired guest (see `retired`) is ignored. True when the slot changed.
   */
  offer(kind: RemoteScreenKind, candidate: GuestCandidate, eventName: string): boolean {
    const { folio, qrDataUrl } = candidate;
    if (!folio || sameKey(this.retired[kind], folio, eventName)) return false;
    if (!qrDataUrl) {
      return this.guest !== null && this.guest.kind === kind && this.guest.folio !== folio ? this.clear() : false;
    }
    if (this.guest?.kind === kind && this.guest.folio === folio && this.guest.qrDataUrl === qrDataUrl) return false;
    this.guest = { kind, folio, qrDataUrl };
    this.eventName = eventName;
    this.accepted[kind] = { folio, eventName };
    // This guest is the newest: the other station's last one is behind it.
    this.retire(OTHER_KIND[kind]);
    return true;
  }
}
