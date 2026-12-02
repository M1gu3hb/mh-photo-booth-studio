import { describe, it, expect, vi } from 'vitest';
import {
  answerRemoteCommand,
  buildRemoteVideoState,
  noticeText,
  photoCommandContext,
  printNotice,
  problemNotice,
  REMOTE_HANDLER_FAILED,
  REMOTE_NOTICE_MAX
} from '../../src/renderer/lib/remote/remoteCommands';
import { REMOTE_REASONS } from '../../src/shared/constants/remote';
import { decidePhotoCommand, PHOTO_NEEDS_ATTENTION } from '../../src/shared/remote/decide';
import type { RemoteCommandEnvelope } from '../../src/shared/types/remote';

function env(command: RemoteCommandEnvelope['command'], id = 'r1'): RemoteCommandEnvelope {
  return { id, command };
}

describe('answerRemoteCommand', () => {
  it('ignores the other screen family without acking (dual mode: the other screen answers)', () => {
    const ack = vi.fn();
    const handler = vi.fn(() => ({ ok: true as const }));
    expect(answerRemoteCommand(env('video.start'), 'photo', true, handler, ack)).toBe('ignored');
    expect(answerRemoteCommand(env('photo.print'), 'video', true, handler, ack)).toBe('ignored');
    expect(handler).not.toHaveBeenCalled();
    expect(ack).not.toHaveBeenCalled();
  });

  it('ignores malformed envelopes (main answers them by timeout)', () => {
    const ack = vi.fn();
    const handler = vi.fn(() => ({ ok: true as const }));
    const bad = [null, {}, { id: 'x' }, { id: 1, command: 'photo.start' }, { id: 'x', command: 'retake' }];
    for (const value of bad) {
      expect(answerRemoteCommand(value as unknown as RemoteCommandEnvelope, 'photo', true, handler, ack)).toBe('ignored');
    }
    expect(handler).not.toHaveBeenCalled();
    expect(ack).not.toHaveBeenCalled();
  });

  it('says which screen to open when its screen is not usable', () => {
    const ack = vi.fn();
    const handler = vi.fn(() => ({ ok: true as const }));
    expect(answerRemoteCommand(env('photo.start', 'a'), 'photo', false, handler, ack)).toBe('rejected');
    expect(answerRemoteCommand(env('video.stop', 'b'), 'video', false, handler, ack)).toBe('rejected');
    expect(handler).not.toHaveBeenCalled();
    expect(ack).toHaveBeenNthCalledWith(1, 'a', false, REMOTE_REASONS.photoScreenMissing);
    expect(ack).toHaveBeenNthCalledWith(2, 'b', false, REMOTE_REASONS.videoScreenMissing);
  });

  it('acks ok when the handler accepts the command', () => {
    const ack = vi.fn();
    const handler = vi.fn(() => ({ ok: true as const }));
    expect(answerRemoteCommand(env('photo.next', 'n1'), 'photo', true, handler, ack)).toBe('accepted');
    expect(handler).toHaveBeenCalledWith('photo.next');
    expect(ack).toHaveBeenCalledWith('n1', true);
  });

  it('acks the rejection reason', () => {
    const ack = vi.fn();
    const handler = vi.fn(() => ({ ok: false as const, reason: 'La cámara no está lista' }));
    expect(answerRemoteCommand(env('photo.start', 's1'), 'photo', true, handler, ack)).toBe('rejected');
    expect(ack).toHaveBeenCalledWith('s1', false, 'La cámara no está lista');
  });

  it('turns a handler crash into a Spanish error ack instead of a silent timeout', () => {
    const ack = vi.fn();
    const handler = vi.fn(() => {
      throw new Error('boom');
    });
    expect(answerRemoteCommand(env('video.start', 'v1'), 'video', true, handler, ack)).toBe('rejected');
    expect(ack).toHaveBeenCalledWith('v1', false, REMOTE_HANDLER_FAILED);
  });
});

describe('photoCommandContext (synchronous guards)', () => {
  const base = {
    mode: 'setup' as const,
    cameraReady: true,
    starting: false,
    repeating: false,
    working: false,
    hasComposed: false,
    printingNow: false,
    isPrinting: false,
    printStatus: 'idle' as const,
    hasError: false
  };

  it('a capture/compose error on the PC marks the session as needing attention', () => {
    expect(photoCommandContext(base).needsAttention).toBe(false);
    const stuck = photoCommandContext({ ...base, mode: 'capturing', hasError: true });
    expect(stuck.needsAttention).toBe(true);
    expect(decidePhotoCommand('photo.next', stuck)).toEqual({ ok: false, reason: PHOTO_NEEDS_ATTENTION });
  });

  it('a start in flight from review blocks a phone print of the previous sheet', () => {
    const ctx = photoCommandContext({ ...base, mode: 'review', hasComposed: true, starting: true });
    expect(decidePhotoCommand('photo.print', ctx)).toEqual({ ok: false, reason: 'Espera, la PC está ocupada' });
  });

  it('a start already in flight (ref set, React not re-rendered yet) blocks a second start', () => {
    const ctx = photoCommandContext({ ...base, starting: true });
    expect(ctx.busy).toBe(true);
    expect(decidePhotoCommand('photo.start', ctx)).toEqual({ ok: false, reason: 'Ya hay una sesión en curso' });
  });

  it('a confirmed Repetir sesión or a pending sessions.start also counts as busy', () => {
    expect(photoCommandContext({ ...base, repeating: true }).busy).toBe(true);
    expect(photoCommandContext({ ...base, working: true }).busy).toBe(true);
    expect(photoCommandContext(base).busy).toBe(false);
  });

  it('a print in flight (ref or state) blocks a second print', () => {
    const review = { ...base, mode: 'review' as const, hasComposed: true };
    expect(decidePhotoCommand('photo.print', photoCommandContext(review))).toEqual({ ok: true });
    const byRef = photoCommandContext({ ...review, printingNow: true });
    expect(decidePhotoCommand('photo.print', byRef)).toEqual({ ok: false, reason: 'Ya se está imprimiendo' });
    expect(photoCommandContext({ ...review, isPrinting: true }).printing).toBe(true);
  });
});

describe('noticeText / printNotice', () => {
  it('joins title and message when they fit', () => {
    expect(noticeText('Enviado a EPSON · 1 copia', 'Revisa la cola.')).toBe('Enviado a EPSON · 1 copia. Revisa la cola.');
    expect(noticeText('Video guardado', '12 s')).toBe('Video guardado. 12 s');
    expect(noticeText('¡Listo!', 'Sale la foto.')).toBe('¡Listo! Sale la foto.');
    expect(noticeText('Video importado', '')).toBe('Video importado');
  });

  it('keeps only the title when both do not fit the phone toast', () => {
    const long = 'x'.repeat(REMOTE_NOTICE_MAX);
    expect(noticeText('La impresión falló', long)).toBe('La impresión falló');
    expect(noticeText('y'.repeat(REMOTE_NOTICE_MAX + 20)).length).toBe(REMOTE_NOTICE_MAX);
  });

  it('a PC error after an accepted command reaches the phone as a danger notice that fits', () => {
    expect(
      problemNotice({ userMessage: 'Se perdió la cámara.', action: 'Pulsa Reintentar foto cuando vuelva.' })
    ).toEqual({ tone: 'danger', text: 'En la PC: Se perdió la cámara. Pulsa Reintentar foto cuando vuelva.' });
    const long = problemNotice({ userMessage: 'No se pudo preparar la foto.', action: 'z'.repeat(REMOTE_NOTICE_MAX) });
    expect(long.text).toBe('En la PC: No se pudo preparar la foto.');
    expect(problemNotice({ userMessage: 'w'.repeat(300), action: '' }).text.length).toBe(REMOTE_NOTICE_MAX);
  });

  it('mirrors the print toast tone and text', () => {
    const toast = { tone: 'warning' as const, title: 'Hoja guardada como imagen en exports (no se imprimió)', message: 'm', durationMs: 1 };
    expect(printNotice(toast)).toEqual({ tone: 'warning', text: 'Hoja guardada como imagen en exports (no se imprimió). m' });
  });
});

describe('buildRemoteVideoState', () => {
  const base = {
    eventId: 'e1',
    videosEnabled: true,
    eventName: 'XV',
    streamReady: true,
    recording: false,
    elapsedSec: 0,
    saving: false,
    publishing: false,
    guest: null
  };

  it('is available only with an event that has videos', () => {
    expect(buildRemoteVideoState(base).available).toBe(true);
    expect(buildRemoteVideoState({ ...base, eventId: null }).available).toBe(false);
    expect(buildRemoteVideoState({ ...base, videosEnabled: false }).available).toBe(false);
  });

  it('carries the last recorded guest folio + QR, or nulls', () => {
    expect(buildRemoteVideoState(base)).toMatchObject({ folio: null, qrDataUrl: null });
    const withGuest = buildRemoteVideoState({
      ...base,
      guest: { folio: 'V-9', qrDataUrl: 'data:image/png;base64,AA' },
      recording: true,
      elapsedSec: 7.6
    });
    expect(withGuest).toEqual({
      available: true,
      streamReady: true,
      recording: true,
      elapsedSec: 8,
      saving: false,
      publishing: false,
      eventName: 'XV',
      folio: 'V-9',
      qrDataUrl: 'data:image/png;base64,AA'
    });
  });
});
