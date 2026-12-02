import { describe, it, expect } from 'vitest';
import {
  GuestSlot,
  isCapturePhase,
  photoSessionStarted,
  videoRecordingStarted
} from '../../src/main/services/remote/guest';
import type { RemotePhotoState, RemoteVideoState } from '../../src/shared/types/remote';
import type { LiveSessionPhase } from '../../src/shared/types/live';

const QR = 'data:image/png;base64,QUFB';
const QR_B = 'data:image/png;base64,QkJC';

function photo(phase: LiveSessionPhase): RemotePhotoState {
  return {
    phase,
    photoIndex: 0,
    photoCount: 3,
    countdown: null,
    poseText: '',
    autoMode: false,
    eventName: 'Boda',
    folio: null,
    publishStatus: 'idle',
    printStatus: 'idle'
  };
}

function video(recording: boolean): RemoteVideoState {
  return {
    available: true,
    streamReady: true,
    recording,
    elapsedSec: 0,
    saving: false,
    publishing: false,
    eventName: 'Boda',
    folio: null
  };
}

describe('session start detection', () => {
  it('treats countdown, capturing, flash and composing as capture phases', () => {
    expect(['countdown', 'capturing', 'flash', 'composing'].every((p) => isCapturePhase(p as LiveSessionPhase))).toBe(
      true
    );
    expect(isCapturePhase('idle')).toBe(false);
    expect(isCapturePhase('review')).toBe(false);
  });

  it('sees a new photo session only on the first capture phase after idle/review/nothing', () => {
    expect(photoSessionStarted(null, photo('countdown'))).toBe(true);
    expect(photoSessionStarted(photo('idle'), photo('countdown'))).toBe(true);
    expect(photoSessionStarted(photo('review'), photo('capturing'))).toBe(true);
    expect(photoSessionStarted(photo('countdown'), photo('capturing'))).toBe(false);
    expect(photoSessionStarted(photo('composing'), photo('review'))).toBe(false);
    expect(photoSessionStarted(photo('review'), photo('idle'))).toBe(false);
  });

  it('sees a new video only when recording switches on', () => {
    expect(videoRecordingStarted(null, video(true))).toBe(true);
    expect(videoRecordingStarted(video(false), video(true))).toBe(true);
    expect(videoRecordingStarted(video(true), video(true))).toBe(false);
    expect(videoRecordingStarted(video(true), video(false))).toBe(false);
  });
});

describe('GuestSlot', () => {
  it('takes a complete folio + QR and reports changes only', () => {
    const slot = new GuestSlot();
    expect(slot.offer('photo', { folio: 'A-1', qrDataUrl: QR }, 'Boda')).toBe(true);
    expect(slot.offer('photo', { folio: 'A-1', qrDataUrl: QR }, 'Boda')).toBe(false);
    expect(slot.get()).toEqual({ kind: 'photo', folio: 'A-1', qrDataUrl: QR });
    expect(slot.offer('photo', { folio: null, qrDataUrl: QR }, 'Boda')).toBe(false);
    expect(slot.get()?.folio).toBe('A-1');
  });

  it('empties itself for another folio of the same kind that has no QR yet', () => {
    const slot = new GuestSlot();
    slot.offer('photo', { folio: 'A-1', qrDataUrl: QR }, 'Boda');
    expect(slot.offer('video', { folio: 'V-9', qrDataUrl: null }, 'Boda')).toBe(false); // other station
    expect(slot.offer('photo', { folio: 'A-1', qrDataUrl: null }, 'Boda')).toBe(false); // same guest
    expect(slot.offer('photo', { folio: 'B-2', qrDataUrl: null }, 'Boda')).toBe(true);
    expect(slot.get()).toBeNull();
  });

  it('dual mode: a stale video guest re-sent during the next photo session never comes back', () => {
    const slot = new GuestSlot();
    expect(slot.offer('video', { folio: 'V-A', qrDataUrl: QR }, 'Boda')).toBe(true);
    expect(slot.sessionStarted('photo')).toBe(true); // photo guest B: countdown
    // Videos keeps re-sending its last clip with every state change (camera flicker, «Ver QR»).
    expect(slot.offer('video', { folio: 'V-A', qrDataUrl: QR }, 'Boda')).toBe(false);
    expect(slot.get()).toBeNull();
    expect(slot.offer('photo', { folio: 'F-B', qrDataUrl: QR_B }, 'Boda')).toBe(true);
    expect(slot.offer('video', { folio: 'V-A', qrDataUrl: QR }, 'Boda')).toBe(false);
    expect(slot.get()).toEqual({ kind: 'photo', folio: 'F-B', qrDataUrl: QR_B });
  });

  it('dual mode: a newer video guest is never replaced by the photo guest still in review', () => {
    const slot = new GuestSlot();
    slot.offer('photo', { folio: 'F-B', qrDataUrl: QR_B }, 'Boda');
    expect(slot.sessionStarted('video')).toBe(true); // video guest C records
    expect(slot.offer('photo', { folio: 'F-B', qrDataUrl: QR_B }, 'Boda')).toBe(false); // B: Imprimir changed its state
    expect(slot.offer('video', { folio: 'V-C', qrDataUrl: QR }, 'Boda')).toBe(true);
    expect(slot.offer('photo', { folio: 'F-B', qrDataUrl: QR_B }, 'Boda')).toBe(false);
    expect(slot.get()?.folio).toBe('V-C');
  });

  it('a guest that took the slot retires the other station even without a capture in between', () => {
    const slot = new GuestSlot();
    slot.offer('video', { folio: 'V-A', qrDataUrl: QR }, 'Boda');
    expect(slot.offer('photo', { folio: 'F-B', qrDataUrl: QR_B }, 'Boda')).toBe(true); // QR of B arrived later
    expect(slot.offer('video', { folio: 'V-A', qrDataUrl: QR }, 'Boda')).toBe(false);
    expect(slot.get()?.folio).toBe('F-B');
  });

  it('a single-photo «Repetir» republishes the same folio and it still reaches the phone', () => {
    const slot = new GuestSlot();
    slot.offer('photo', { folio: 'F-B', qrDataUrl: QR_B }, 'Boda');
    expect(slot.sessionStarted('photo')).toBe(true);
    expect(slot.offer('photo', { folio: 'F-B', qrDataUrl: QR_B }, 'Boda')).toBe(true);
  });

  it('a retired folio stays retired across clear() (server restart), but only within its event', () => {
    const slot = new GuestSlot();
    slot.offer('video', { folio: 'V-A', qrDataUrl: QR }, 'Boda');
    slot.sessionStarted('photo');
    slot.clear();
    expect(slot.offer('video', { folio: 'V-A', qrDataUrl: QR }, 'Boda')).toBe(false);
    expect(slot.offer('video', { folio: 'V-A', qrDataUrl: QR }, 'XV años')).toBe(true);
  });

  it('forgets the guest when the event changes, ignoring unknown event names', () => {
    const slot = new GuestSlot();
    slot.offer('photo', { folio: 'A-1', qrDataUrl: QR }, 'Boda');
    expect(slot.forgetIfEventChanged('')).toBe(false);
    expect(slot.forgetIfEventChanged('Boda')).toBe(false);
    expect(slot.forgetIfEventChanged('XV años')).toBe(true);
    expect(slot.get()).toBeNull();
    expect(slot.clear()).toBe(false);
  });
});
