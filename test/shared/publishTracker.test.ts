import { describe, it, expect } from 'vitest';
import { createPublishTracker } from '../../src/shared/lib/publishTracker';

describe('createPublishTracker (REN-02 / WEB-V01)', () => {
  it('a late result of the previous guest never reaches the next guest (reset on finalize)', () => {
    const tracker = createPublishTracker();
    const guestA = tracker.begin('session-a');
    tracker.reset(); // finalize / new session / repeat session
    const guestB = tracker.begin('session-b');
    expect(tracker.settle(guestA, true)).toBe(false);
    expect(tracker.settle(guestB, true)).toBe(true);
  });

  it('reset alone already makes the running publish stale', () => {
    const tracker = createPublishTracker();
    const upload = tracker.begin('session-a');
    tracker.reset();
    expect(tracker.settle(upload, true)).toBe(false);
  });

  it('only the newest publish of the same session applies its result', () => {
    const tracker = createPublishTracker();
    const first = tracker.begin('session-a');
    const retake = tracker.begin('session-a');
    expect(tracker.settle(first, true)).toBe(false);
    expect(tracker.settle(retake, true)).toBe(true);
  });

  it('first publish of a session is plain: no force, not a replacement', () => {
    const tracker = createPublishTracker();
    expect(tracker.begin('session-a')).toMatchObject({ force: false, replacing: false });
  });

  it('Repetir foto after a successful publish forces a new upload and replaces it (same folio)', () => {
    const tracker = createPublishTracker();
    tracker.settle(tracker.begin('session-a'), true);
    expect(tracker.begin('session-a')).toMatchObject({ force: true, replacing: true });
  });

  it('Reintentar after a FAILED first upload is not described as a replacement', () => {
    const tracker = createPublishTracker();
    tracker.settle(tracker.begin('session-a'), false);
    expect(tracker.begin('session-a')).toMatchObject({ force: true, replacing: false });
  });

  it('a stale success does not mark the session as published', () => {
    const tracker = createPublishTracker();
    const stale = tracker.begin('session-a');
    tracker.reset();
    tracker.settle(stale, true);
    expect(tracker.begin('session-a')).toMatchObject({ force: false, replacing: false });
  });

  it('a new session starts clean after reset', () => {
    const tracker = createPublishTracker();
    tracker.settle(tracker.begin('session-a'), true);
    tracker.reset();
    expect(tracker.begin('session-b')).toMatchObject({ force: false, replacing: false });
  });
});
