import { describe, it, expect } from 'vitest';
import {
  CommandRateLimiter,
  cleanAckReason,
  cleanText,
  isSafeQrDataUrl,
  isSupportedProtocol,
  parseClientMessage,
  toNotice,
  toPhotoState,
  toVideoState
} from '../../src/main/services/remote/protocol';
import type { LiveSessionState } from '../../src/shared/types/live';

const QR = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

function live(over: Partial<LiveSessionState> = {}): LiveSessionState {
  return {
    phase: 'review',
    photoIndex: 2,
    photoCount: 3,
    countdown: null,
    poseText: 'Hagan una pose divertida',
    autoMode: true,
    eventName: 'Boda Jardines',
    qrDataUrl: QR,
    folio: 'JCH-0042',
    publishStatus: 'done',
    qrInsteadOfPrint: false,
    printStatus: 'idle',
    cameraDeviceId: 'device-abc-123',
    mirrored: true,
    rotation: 90,
    zoom: 1.5,
    ...over
  };
}

const text = (v: unknown): string => JSON.stringify(v);

describe('parseClientMessage', () => {
  it('accepts auth, command and ping', () => {
    expect(parseClientMessage(text({ type: 'auth', pin: '123456', protocol: 1 }), false)).toEqual({
      kind: 'auth',
      pin: '123456',
      protocol: 1
    });
    expect(parseClientMessage(Buffer.from(text({ type: 'auth', pin: '123456' })), false)).toEqual({
      kind: 'auth',
      pin: '123456',
      protocol: null
    });
    expect(parseClientMessage(text({ type: 'command', id: 'c1-x_Y', command: 'photo.start' }), false)).toEqual({
      kind: 'command',
      id: 'c1-x_Y',
      command: 'photo.start'
    });
    expect(parseClientMessage(text({ type: 'ping' }), false)).toEqual({ kind: 'ping' });
  });

  it('keeps a malformed PIN as a failed auth attempt', () => {
    for (const pin of ['12345', '1234567', 'abcdef', 123456, null, undefined]) {
      expect(parseClientMessage(text({ type: 'auth', pin }), false)).toMatchObject({ kind: 'auth', pin: null });
    }
  });

  it('flags a command outside the whitelist with a valid id', () => {
    for (const command of ['retake', 'start', 'photo.retake', 'settings.update', 'photo.delete']) {
      expect(parseClientMessage(text({ type: 'command', id: 'a1', command }), false)).toEqual({
        kind: 'badCommand',
        id: 'a1'
      });
    }
  });

  it('rejects binary frames, bad JSON, arrays, unknown types and bad ids', () => {
    const invalid = { kind: 'invalid' };
    expect(parseClientMessage(Buffer.from(text({ type: 'ping' })), true)).toEqual(invalid);
    expect(parseClientMessage('{not json', false)).toEqual(invalid);
    expect(parseClientMessage('[1,2]', false)).toEqual(invalid);
    expect(parseClientMessage('"ping"', false)).toEqual(invalid);
    expect(parseClientMessage('null', false)).toEqual(invalid);
    expect(parseClientMessage(text({ type: 'shell', cmd: 'rm' }), false)).toEqual(invalid);
    expect(parseClientMessage(text({ type: 'command', id: 'bad id!', command: 'photo.start' }), false)).toEqual(invalid);
    expect(parseClientMessage(text({ type: 'command', id: 'x'.repeat(65), command: 'photo.start' }), false)).toEqual(
      invalid
    );
    expect(parseClientMessage(text({ type: 'auth', pin: '123456', protocol: '1' }), false)).toEqual(invalid);
    expect(parseClientMessage('x'.repeat(5000), false)).toEqual(invalid);
  });

  it('ignores extra fields', () => {
    expect(parseClientMessage(text({ type: 'ping', extra: { deep: true } }), false)).toEqual({ kind: 'ping' });
  });

  it('only speaks protocol v1 (or an unspecified version)', () => {
    expect(isSupportedProtocol(null)).toBe(true);
    expect(isSupportedProtocol(1)).toBe(true);
    expect(isSupportedProtocol(2)).toBe(false);
  });
});

describe('toPhotoState', () => {
  it('projects only the fields a phone may see', () => {
    const projected = toPhotoState(live());
    expect(projected?.state).toEqual({
      phase: 'review',
      photoIndex: 2,
      photoCount: 3,
      countdown: null,
      poseText: 'Hagan una pose divertida',
      autoMode: true,
      eventName: 'Boda Jardines',
      folio: 'JCH-0042',
      publishStatus: 'done',
      printStatus: 'idle'
    });
    const json = JSON.stringify(projected?.state);
    for (const leaked of ['cameraDeviceId', 'device-abc-123', 'rotation', 'zoom', 'mirrored', 'qrDataUrl']) {
      expect(json).not.toContain(leaked);
    }
    expect(projected?.guest).toEqual({ folio: 'JCH-0042', qrDataUrl: QR });
  });

  it('rejects non-objects and unknown phases', () => {
    expect(toPhotoState(null)).toBeNull();
    expect(toPhotoState('review')).toBeNull();
    expect(toPhotoState([live()])).toBeNull();
    expect(toPhotoState({ ...live(), phase: 'hacked' })).toBeNull();
  });

  it('clamps numbers, cleans text and defaults unknown statuses', () => {
    const projected = toPhotoState({
      ...live(),
      photoIndex: -4,
      photoCount: 1e9,
      countdown: Number.NaN,
      eventName: `  Evento\u0000raro ${'x'.repeat(300)}`,
      poseText: 42,
      folio: '   ',
      publishStatus: 'pwned',
      printStatus: 'sent',
      qrDataUrl: 'javascript:alert(1)'
    });
    expect(projected?.state.photoIndex).toBe(0);
    expect(projected?.state.photoCount).toBe(99);
    expect(projected?.state.countdown).toBeNull();
    expect(projected?.state.eventName.startsWith('Evento raro')).toBe(true);
    expect(projected?.state.eventName.length).toBeLessThanOrEqual(120);
    expect(projected?.state.poseText).toBe('');
    expect(projected?.state.folio).toBeNull();
    expect(projected?.state.publishStatus).toBe('idle');
    expect(projected?.state.printStatus).toBe('sent');
    expect(projected?.guest.qrDataUrl).toBeNull();
  });
});

describe('toVideoState', () => {
  it('validates the renderer payload field by field', () => {
    const projected = toVideoState({
      available: true,
      streamReady: 'yes',
      recording: true,
      elapsedSec: 12.6,
      saving: false,
      publishing: false,
      eventName: 'Evento',
      folio: 'V-1',
      qrDataUrl: QR,
      filePath: 'C:/secret/video.webm'
    });
    expect(projected?.state).toEqual({
      available: true,
      streamReady: false,
      recording: true,
      elapsedSec: 13,
      saving: false,
      publishing: false,
      eventName: 'Evento',
      folio: 'V-1'
    });
    expect(JSON.stringify(projected?.state)).not.toContain('secret');
    expect(projected?.guest).toEqual({ folio: 'V-1', qrDataUrl: QR });
    expect(toVideoState('nope')).toBeNull();
  });
});

describe('QR, notices and ack reasons', () => {
  it('accepts only bounded base64 PNG data URLs', () => {
    expect(isSafeQrDataUrl(QR)).toBe(true);
    expect(isSafeQrDataUrl('data:image/svg+xml;base64,PHN2Zz4=')).toBe(false);
    expect(isSafeQrDataUrl('data:image/png;base64,')).toBe(false);
    expect(isSafeQrDataUrl('data:image/png;base64,abc"><script>')).toBe(false);
    expect(isSafeQrDataUrl(`data:image/png;base64,${'A'.repeat(200_001)}`)).toBe(false);
    expect(isSafeQrDataUrl(null)).toBe(false);
  });

  it('cleans notices and ack reasons', () => {
    expect(toNotice('success', ' Foto enviada a la impresora ')).toEqual({
      tone: 'success',
      text: 'Foto enviada a la impresora'
    });
    expect(toNotice('evil', 'Hola')).toEqual({ tone: 'info', text: 'Hola' });
    expect(toNotice('info', '   ')).toBeNull();
    expect(toNotice('info', 'x'.repeat(500))?.text.length).toBe(140);
    expect(cleanAckReason('x'.repeat(500))?.length).toBe(120);
    expect(cleanAckReason('')).toBeUndefined();
    expect(cleanAckReason(42)).toBeUndefined();
    expect(cleanText('a\nb\tc', 10)).toBe('a b c');
  });
});

describe('CommandRateLimiter', () => {
  it('allows 4 commands per second and refills over time', () => {
    let now = 1000;
    const rate = new CommandRateLimiter(4, () => now);
    expect([rate.take(), rate.take(), rate.take(), rate.take()]).toEqual([true, true, true, true]);
    expect(rate.take()).toBe(false);
    now += 250;
    expect(rate.take()).toBe(true);
    expect(rate.take()).toBe(false);
    now += 5000;
    for (let i = 0; i < 4; i += 1) expect(rate.take()).toBe(true);
    expect(rate.take()).toBe(false);
  });
});
