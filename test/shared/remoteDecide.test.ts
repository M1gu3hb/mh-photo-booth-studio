import { describe, it, expect } from 'vitest';
import {
  decidePhotoCommand,
  decideVideoCommand,
  isRemoteCommand,
  PHOTO_NEEDS_ATTENTION,
  remoteCommandKind,
  screenMissingReason,
  type PhotoCommandContext,
  type VideoCommandContext
} from '../../src/shared/remote/decide';
import { REMOTE_COMMANDS } from '../../src/shared/constants/remote';

function photo(over: Partial<PhotoCommandContext> = {}): PhotoCommandContext {
  return {
    mode: 'setup',
    cameraReady: true,
    busy: false,
    hasComposed: false,
    printing: false,
    printStatus: 'idle',
    ...over
  };
}

function video(over: Partial<VideoCommandContext> = {}): VideoCommandContext {
  return { available: true, streamReady: true, recording: false, saving: false, ...over };
}

describe('remote command whitelist', () => {
  it('accepts exactly the five phone commands', () => {
    for (const c of REMOTE_COMMANDS) expect(isRemoteCommand(c)).toBe(true);
    for (const c of ['retake', 'start', 'photo.retake', 'settings', 'photo.delete', '', 1, null]) {
      expect(isRemoteCommand(c)).toBe(false);
    }
  });

  it('maps each command to the screen that owns it', () => {
    expect(remoteCommandKind('photo.start')).toBe('photo');
    expect(remoteCommandKind('photo.print')).toBe('photo');
    expect(remoteCommandKind('photo.next')).toBe('photo');
    expect(remoteCommandKind('video.start')).toBe('video');
    expect(remoteCommandKind('video.stop')).toBe('video');
    expect(screenMissingReason('photo')).toBe('Abre Sesión de fotos en la PC');
    expect(screenMissingReason('video')).toBe('Abre Videos en la PC');
  });
});

describe('decidePhotoCommand', () => {
  it('starts from setup or review when the camera is ready', () => {
    expect(decidePhotoCommand('photo.start', photo({ mode: 'setup' }))).toEqual({ ok: true });
    expect(decidePhotoCommand('photo.start', photo({ mode: 'review', hasComposed: true }))).toEqual({ ok: true });
  });

  it('refuses to start while a session runs or a start is in flight', () => {
    for (const mode of ['capturing', 'composing'] as const) {
      expect(decidePhotoCommand('photo.start', photo({ mode }))).toEqual({
        ok: false,
        reason: 'Ya hay una sesión en curso'
      });
    }
    expect(decidePhotoCommand('photo.start', photo({ busy: true }))).toEqual({
      ok: false,
      reason: 'Ya hay una sesión en curso'
    });
  });

  it('refuses to start without a live camera', () => {
    expect(decidePhotoCommand('photo.start', photo({ cameraReady: false }))).toEqual({
      ok: false,
      reason: 'La cámara no está lista'
    });
  });

  it('prints only a composed session in review, once', () => {
    expect(decidePhotoCommand('photo.print', photo({ mode: 'review', hasComposed: true }))).toEqual({ ok: true });
    expect(decidePhotoCommand('photo.print', photo({ mode: 'setup' }))).toEqual({
      ok: false,
      reason: 'No hay foto para imprimir'
    });
    expect(decidePhotoCommand('photo.print', photo({ mode: 'review', hasComposed: false }))).toEqual({
      ok: false,
      reason: 'No hay foto para imprimir'
    });
    expect(decidePhotoCommand('photo.print', photo({ mode: 'review', hasComposed: true, printing: true }))).toEqual({
      ok: false,
      reason: 'Ya se está imprimiendo'
    });
    for (const printStatus of ['printing', 'sent', 'saved', 'failed'] as const) {
      const d = decidePhotoCommand('photo.print', photo({ mode: 'review', hasComposed: true, printStatus }));
      expect(d.ok).toBe(false);
    }
  });

  it('never prints while a new session is starting from review (the sheet on screen is the previous guest)', () => {
    expect(decidePhotoCommand('photo.print', photo({ mode: 'review', hasComposed: true, busy: true }))).toEqual({
      ok: false,
      reason: 'Espera, la PC está ocupada'
    });
  });

  it('a session stuck on an error at the PC tells the phone to go there', () => {
    const stuck = photo({ mode: 'capturing', needsAttention: true });
    for (const command of ['photo.start', 'photo.print', 'photo.next'] as const) {
      expect(decidePhotoCommand(command, stuck)).toEqual({ ok: false, reason: PHOTO_NEEDS_ATTENTION });
    }
    // Composition failed: Revisión without a sheet.
    expect(decidePhotoCommand('photo.print', photo({ mode: 'review', needsAttention: true }))).toEqual({
      ok: false,
      reason: PHOTO_NEEDS_ATTENTION
    });
    // A new guest may still start from review, and a failed start in setup can be retried.
    expect(decidePhotoCommand('photo.start', photo({ mode: 'review', needsAttention: true }))).toEqual({ ok: true });
    expect(decidePhotoCommand('photo.start', photo({ mode: 'setup', needsAttention: true }))).toEqual({ ok: true });
    expect(decidePhotoCommand('photo.print', photo({ mode: 'setup', needsAttention: true }))).toEqual({
      ok: false,
      reason: 'No hay foto para imprimir'
    });
  });

  it('finishes (next guest) only from review and not while busy', () => {
    expect(decidePhotoCommand('photo.next', photo({ mode: 'review' }))).toEqual({ ok: true });
    for (const mode of ['setup', 'capturing', 'composing'] as const) {
      expect(decidePhotoCommand('photo.next', photo({ mode }))).toEqual({
        ok: false,
        reason: 'No hay sesión que terminar'
      });
    }
    expect(decidePhotoCommand('photo.next', photo({ mode: 'review', busy: true })).ok).toBe(false);
  });

  it('never accepts a video command on the photo screen', () => {
    expect(decidePhotoCommand('video.start', photo())).toEqual({ ok: false, reason: 'Comando no válido' });
  });
});

describe('decideVideoCommand', () => {
  it('starts recording only when available, ready and idle', () => {
    expect(decideVideoCommand('video.start', video())).toEqual({ ok: true });
    expect(decideVideoCommand('video.start', video({ available: false }))).toEqual({
      ok: false,
      reason: 'Abre Videos en la PC'
    });
    expect(decideVideoCommand('video.start', video({ recording: true }))).toEqual({
      ok: false,
      reason: 'Ya se está grabando'
    });
    expect(decideVideoCommand('video.start', video({ saving: true }))).toEqual({
      ok: false,
      reason: 'Guardando el video anterior'
    });
    expect(decideVideoCommand('video.start', video({ streamReady: false }))).toEqual({
      ok: false,
      reason: 'La cámara de video no está lista'
    });
  });

  it('stops only while recording', () => {
    expect(decideVideoCommand('video.stop', video({ recording: true }))).toEqual({ ok: true });
    expect(decideVideoCommand('video.stop', video())).toEqual({ ok: false, reason: 'No se está grabando' });
  });

  it('never accepts a photo command on the video screen', () => {
    expect(decideVideoCommand('photo.print', video())).toEqual({ ok: false, reason: 'Comando no válido' });
  });
});
