import { describe, it, expect } from 'vitest';
import { buildLiveState, idleLiveState, livePhase, type LiveStateInput } from '../../src/shared/lib/liveState';

function input(over: Partial<LiveStateInput> = {}): LiveStateInput {
  return {
    mode: 'setup',
    flashing: false,
    countdown: null,
    currentIndex: 0,
    photoCount: 3,
    poseText: '',
    autoMode: false,
    eventName: 'Boda',
    publish: { status: 'done', folio: 'F-1', qrDataUrl: 'data:image/png;base64,AAAA' },
    qrInsteadOfPrint: false,
    printStatus: 'idle',
    cameraDeviceId: 'cam-1',
    mirrored: true,
    rotation: 90,
    zoom: 1.5,
    ...over
  };
}

describe('livePhase', () => {
  it('maps the screen mode and the capture step to the public phase', () => {
    expect(livePhase('setup', false, null)).toBe('idle');
    expect(livePhase('composing', false, null)).toBe('composing');
    expect(livePhase('review', true, 3)).toBe('review');
    expect(livePhase('capturing', true, 0)).toBe('flash');
    expect(livePhase('capturing', false, 2)).toBe('countdown');
    expect(livePhase('capturing', false, 0)).toBe('countdown');
    expect(livePhase('capturing', false, null)).toBe('capturing');
  });
});

describe('buildLiveState', () => {
  it('only exposes the guest folio, QR and publish status in review (no cross-guest QR)', () => {
    const setup = buildLiveState(input());
    expect(setup.phase).toBe('idle');
    expect(setup.qrDataUrl).toBeNull();
    expect(setup.folio).toBeNull();
    expect(setup.publishStatus).toBe('idle');

    const review = buildLiveState(input({ mode: 'review' }));
    expect(review.phase).toBe('review');
    expect(review.folio).toBe('F-1');
    expect(review.qrDataUrl).toBe('data:image/png;base64,AAAA');
    expect(review.publishStatus).toBe('done');
  });

  it('carries the capture progress and the camera framing for the public view', () => {
    const state = buildLiveState(
      input({ mode: 'capturing', countdown: 2, currentIndex: 1, poseText: 'Sonrían', autoMode: true, printStatus: 'printing' })
    );
    expect(state).toMatchObject({
      phase: 'countdown',
      photoIndex: 1,
      photoCount: 3,
      countdown: 2,
      poseText: 'Sonrían',
      autoMode: true,
      eventName: 'Boda',
      printStatus: 'printing',
      cameraDeviceId: 'cam-1',
      mirrored: true,
      rotation: 90,
      zoom: 1.5
    });
  });
});

describe('idleLiveState (REM-09: Sesión closed)', () => {
  it('drops the session, the guest QR and auto mode but keeps the camera framing', () => {
    const last = buildLiveState(
      input({ mode: 'review', autoMode: true, qrInsteadOfPrint: true, printStatus: 'sent', poseText: 'x' })
    );
    const idle = idleLiveState(last);
    expect(idle).toEqual({
      phase: 'idle',
      photoIndex: 0,
      photoCount: 3,
      countdown: null,
      poseText: '',
      autoMode: false,
      eventName: 'Boda',
      qrDataUrl: null,
      folio: null,
      publishStatus: 'idle',
      qrInsteadOfPrint: false,
      printStatus: 'idle',
      cameraDeviceId: 'cam-1',
      mirrored: true,
      rotation: 90,
      zoom: 1.5
    });
  });

  it('does not modify the state it was given', () => {
    const last = buildLiveState(input({ mode: 'review' }));
    const copy = { ...last };
    idleLiveState(last);
    expect(last).toEqual(copy);
  });
});
