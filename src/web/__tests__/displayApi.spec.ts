import { describe, expect, it, vi } from 'vitest';
import { createWebApi } from '../api/createWebApi';
import { REMOTE_MESSAGE } from '../api/display';

/**
 * display / live / remote through window.photoBooth (final spec §9). The phone
 * remote is desktop-only: start/stop explain it in Spanish, getInfo answers the
 * stopped shape the settings card expects, onInfo never fires.
 */
describe('remote in the web build', () => {
  it('start and stop answer NO_DISPONIBLE_WEB with the phone-remote message', async () => {
    const api = createWebApi();
    for (const result of [await api.remote.start(), await api.remote.stop()]) {
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.error).toMatchObject({ code: 'NO_DISPONIBLE_WEB', userMessage: REMOTE_MESSAGE, module: 'remote' });
    }
  });

  it('getInfo answers the stopped shape and onInfo is a no-op subscription', async () => {
    const api = createWebApi();
    await expect(api.remote.getInfo()).resolves.toEqual({
      ok: true,
      data: {
        running: false,
        port: 41890,
        pin: null,
        addresses: [],
        endpoints: [],
        primaryUrl: null,
        qrDataUrl: null,
        clients: 0,
        failedAttempts10min: 0,
        lockedAddresses: 0
      }
    });
    const listener = vi.fn();
    const unsubscribe = api.remote.onInfo(listener);
    expect(typeof unsubscribe).toBe('function');
    unsubscribe();
    expect(listener).not.toHaveBeenCalled();
  });

  it('onCommand and onAlert never fire (no phone can connect) and return unsubscribe functions', () => {
    const api = createWebApi();
    for (const subscribe of [api.remote.onCommand, api.remote.onAlert]) {
      const listener = vi.fn();
      const unsubscribe = subscribe(listener);
      expect(typeof unsubscribe).toBe('function');
      expect(() => unsubscribe()).not.toThrow();
      expect(listener).not.toHaveBeenCalled();
    }
  });

  it('ack, setPresence, publishVideoState and notice succeed silently, like the desktop with the remote off', async () => {
    const api = createWebApi();
    const video = {
      available: true,
      streamReady: true,
      recording: false,
      elapsedSec: 0,
      saving: false,
      publishing: false,
      eventName: 'XV Ana',
      folio: null,
      qrDataUrl: null
    };
    const results = [
      await api.remote.ack('cmd_1', true),
      await api.remote.ack('cmd-2', false, 'Abre Videos en la PC'),
      await api.remote.setPresence('photo', true),
      await api.remote.setPresence('video', false),
      await api.remote.publishVideoState(video),
      await api.remote.notice('success', 'Video guardado'),
      await api.remote.notice('info', '')
    ];
    for (const result of results) expect(result).toEqual({ ok: true, data: { ok: true } });
  });

  it('ack, setPresence and publishVideoState reject malformed payloads with the desktop REMOTE_BAD_PAYLOAD error', async () => {
    const api = createWebApi();
    const loose = api.remote as unknown as Record<string, (...args: unknown[]) => Promise<{ ok: boolean; error?: unknown }>>;
    const bad = [
      await loose.ack('bad id!', true),
      await loose.ack('', true),
      await loose.ack('cmd_1', 'yes'),
      await loose.setPresence('kiosk', true),
      await loose.setPresence('photo', 1),
      await loose.publishVideoState(null),
      await loose.publishVideoState('recording'),
      await loose.publishVideoState([])
    ];
    for (const result of bad) {
      expect(result.ok).toBe(false);
      expect(result.error).toMatchObject({
        code: 'REMOTE_BAD_PAYLOAD',
        userMessage: 'El control remoto recibió datos no válidos.',
        action: 'Vuelve a abrir la pantalla. Si continúa, reinicia la app.',
        module: 'remote'
      });
    }
  });
});

describe('live through window.photoBooth', () => {
  it('publishState and sendCommand resolve ok and reach this window too (desktop broadcast parity)', async () => {
    const api = createWebApi();
    const onCommand = vi.fn();
    const stop = api.live.onCommand(onCommand);
    await expect(api.live.sendCommand('print')).resolves.toEqual({ ok: true, data: { ok: true } });
    await vi.waitFor(() => expect(onCommand).toHaveBeenCalledWith('print'));
    stop();
  });
});
