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
