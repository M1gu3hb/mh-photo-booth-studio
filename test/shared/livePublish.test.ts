import { describe, it, expect } from 'vitest';
import {
  GUEST_FINALIZE_GRACE_MS,
  QR_AUTO_RESET_SECONDS,
  QR_UPLOAD_MAX_WAIT_SECONDS,
  qrAutoResetDelayMs,
  canGuestFinalize,
  isSlowUpload,
  publicPublishMessage
} from '../../src/shared/lib/livePublish';
import { createRequestGuard } from '../../src/shared/lib/requestGuard';

const QR_REVIEW = { autoMode: true, qrInsteadOfPrint: true, inReview: true } as const;

describe('qrAutoResetDelayMs (WEB-04 / REN-09)', () => {
  it('does not run outside auto + QR mode review', () => {
    expect(qrAutoResetDelayMs({ ...QR_REVIEW, autoMode: false, publishStatus: 'done' })).toBeNull();
    expect(qrAutoResetDelayMs({ ...QR_REVIEW, qrInsteadOfPrint: false, publishStatus: 'done' })).toBeNull();
    expect(qrAutoResetDelayMs({ ...QR_REVIEW, inReview: false, publishStatus: 'done' })).toBeNull();
  });

  it('while uploading only the long safe upper bound runs (never the short 20 s)', () => {
    expect(qrAutoResetDelayMs({ ...QR_REVIEW, publishStatus: 'uploading' })).toBe(
      QR_UPLOAD_MAX_WAIT_SECONDS * 1000
    );
    // Must outlive two 60 s web requests in a row (event folio + upload, or a
    // "Repetir foto" upload queued behind the previous one).
    expect(QR_UPLOAD_MAX_WAIT_SECONDS).toBeGreaterThan(2 * 60);
  });

  it('starts the short countdown once the QR arrived or the upload failed', () => {
    expect(qrAutoResetDelayMs({ ...QR_REVIEW, publishStatus: 'done' })).toBe(QR_AUTO_RESET_SECONDS * 1000);
    expect(qrAutoResetDelayMs({ ...QR_REVIEW, publishStatus: 'failed' })).toBe(QR_AUTO_RESET_SECONDS * 1000);
    // Event without web publishing: plain reset as before.
    expect(qrAutoResetDelayMs({ ...QR_REVIEW, publishStatus: 'idle' })).toBe(QR_AUTO_RESET_SECONDS * 1000);
  });
});

describe('canGuestFinalize', () => {
  it('blocks the guest "Siguiente" in QR mode during the first seconds of the upload', () => {
    expect(canGuestFinalize(true, 'uploading', 0)).toBe(false);
    expect(canGuestFinalize(true, 'uploading', GUEST_FINALIZE_GRACE_MS - 1)).toBe(false);
  });

  it('lets the guest move on once the upload outlasts the grace period (hanging Wi-Fi)', () => {
    expect(canGuestFinalize(true, 'uploading', GUEST_FINALIZE_GRACE_MS)).toBe(true);
    expect(isSlowUpload('uploading', GUEST_FINALIZE_GRACE_MS)).toBe(true);
    expect(isSlowUpload('done', GUEST_FINALIZE_GRACE_MS)).toBe(false);
  });

  it('never blocks once the QR arrived, the upload failed, or outside QR mode', () => {
    expect(canGuestFinalize(true, 'done', 0)).toBe(true);
    expect(canGuestFinalize(true, 'failed', 0)).toBe(true);
    expect(canGuestFinalize(true, 'idle', 0)).toBe(true);
    expect(canGuestFinalize(false, 'uploading', 0)).toBe(true);
  });
});

describe('publicPublishMessage', () => {
  it('tells the guest the QR is coming while uploading', () => {
    expect(publicPublishMessage('uploading', true)).toMatch(/Subiendo tu foto/);
    expect(publicPublishMessage('uploading', false)).toMatch(/Subiendo tu foto/);
  });

  it('after the grace period, QR mode tells the guest they may continue and ask for the folio', () => {
    expect(publicPublishMessage('uploading', true, true)).toMatch(/pulsa Siguiente/);
    expect(publicPublishMessage('uploading', false, true)).toMatch(/Subiendo tu foto/);
  });

  it('asks for help on failure only when the QR was the guest’s only take-away', () => {
    expect(publicPublishMessage('failed', true)).toMatch(/Pide ayuda al operador/);
    expect(publicPublishMessage('failed', false)).toBeNull();
    expect(publicPublishMessage('done', true)).toBeNull();
    expect(publicPublishMessage('idle', true)).toBeNull();
  });
});

describe('createRequestGuard (REN-02 / WEB-V01)', () => {
  it('lets only the latest request apply its result', () => {
    const guard = createRequestGuard();
    const guestA = guard.begin();
    const guestB = guard.begin();
    expect(guard.isCurrent(guestA)).toBe(false);
    expect(guard.isCurrent(guestB)).toBe(true);
  });

  it('invalidate() makes the in-flight request stale (finalize / new session)', () => {
    const guard = createRequestGuard();
    const upload = guard.begin();
    guard.invalidate();
    expect(guard.isCurrent(upload)).toBe(false);
  });
});
