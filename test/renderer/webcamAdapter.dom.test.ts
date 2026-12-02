import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The frame probe and the canvas need a real DOM: stub them so the adapter's
// own rules (which camera to open, when to refuse a capture) run in Node.
vi.mock('../../src/renderer/lib/camera/frameProbe', () => ({
  waitForFreshFrame: vi.fn(async () => true),
  frameSignature: vi.fn(() => '0|0')
}));
vi.mock('../../src/renderer/lib/camera/frameCanvas', () => ({
  rotatedFrameCanvas: vi.fn(() => ({
    width: 1920,
    height: 1080,
    toBlob: (cb: (b: Blob | null) => void) => cb(new Blob([new Uint8Array([1, 2, 3])])),
    toDataURL: () => 'data:image/jpeg;base64,AAAA'
  }))
}));

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { WebcamAdapter, buildVideoConstraints, labelProbeConstraints } from '../../src/renderer/lib/camera/WebcamAdapter';
import { CameraCaptureError } from '../../src/renderer/lib/camera/types';
import { waitForFreshFrame } from '../../src/renderer/lib/camera/frameProbe';
import { rotatedFrameCanvas } from '../../src/renderer/lib/camera/frameCanvas';

interface FakeTrack {
  label: string;
  readyState: 'live' | 'ended';
  muted: boolean;
  deviceId: string;
  stop: ReturnType<typeof vi.fn>;
  getSettings: () => { deviceId: string; width: number; height: number };
  addEventListener: ReturnType<typeof vi.fn>;
  removeEventListener: ReturnType<typeof vi.fn>;
}

interface FakeDevice {
  deviceId: string;
  label: string;
  /** The system default camera answers a getUserMedia without deviceId. */
  isDefault?: boolean;
}

const usbCam: FakeDevice = { deviceId: 'id-usb', label: 'HD Pro Webcam C920 (046d:082d)' };
const laptopCam: FakeDevice = { deviceId: 'id-laptop', label: 'Integrated Camera (04f2:b6dd)', isDefault: true };

let plugged: FakeDevice[] = [];
let tracks: FakeTrack[] = [];
let getUserMedia: ReturnType<typeof vi.fn>;

function makeTrack(device: FakeDevice): FakeTrack {
  return {
    label: device.label,
    readyState: 'live',
    muted: false,
    deviceId: device.deviceId,
    stop: vi.fn(),
    getSettings: () => ({ deviceId: device.deviceId, width: 1920, height: 1080 }),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn()
  };
}

function makeStream(track: FakeTrack) {
  return { getVideoTracks: () => [track], getTracks: () => [track] };
}

/** Resolves like Chromium: exact id → that device; no id → the default camera. */
async function fakeGetUserMedia(constraints: { video: MediaTrackConstraints }) {
  const wanted = (constraints.video.deviceId as { exact?: string } | undefined)?.exact;
  const device = wanted
    ? plugged.find((d) => d.deviceId === wanted)
    : (plugged.find((d) => d.isDefault) ?? plugged[0]);
  if (!device) throw new DOMException('Requested device not found', 'NotFoundError');
  const track = makeTrack(device);
  tracks.push(track);
  return makeStream(track);
}

function openedIds(): (string | null)[] {
  return getUserMedia.mock.calls.map(
    ([c]) => ((c as { video: MediaTrackConstraints }).video.deviceId as { exact?: string } | undefined)?.exact ?? null
  );
}

beforeEach(() => {
  plugged = [laptopCam, usbCam];
  tracks = [];
  getUserMedia = vi.fn(fakeGetUserMedia);
  vi.stubGlobal('navigator', {
    mediaDevices: {
      getUserMedia,
      enumerateDevices: async () => plugged.map((d) => ({ ...d, kind: 'videoinput', groupId: '' }))
    }
  });
  vi.stubGlobal('document', { hidden: false });
  vi.mocked(waitForFreshFrame).mockResolvedValue(true);
  vi.mocked(rotatedFrameCanvas).mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('WebcamAdapter.start — which camera opens', () => {
  it('opens the saved camera by its exact id', async () => {
    const adapter = new WebcamAdapter(usbCam.deviceId, usbCam.label);
    await adapter.start();
    expect(openedIds()).toEqual([usbCam.deviceId]);
    expect(adapter.getActiveDevice()).toMatchObject({ deviceId: usbCam.deviceId, match: 'exact', isFallback: false });
  });

  it('on a manual start, uses the default camera (flagged) when the saved one is missing', async () => {
    plugged = [laptopCam];
    const adapter = new WebcamAdapter(usbCam.deviceId, usbCam.label);
    await adapter.start();
    expect(adapter.getActiveDevice()).toMatchObject({ deviceId: laptopCam.deviceId, isFallback: true });
  });

  it('with allowDefault false, never opens another camera', async () => {
    plugged = [laptopCam];
    const adapter = new WebcamAdapter(usbCam.deviceId, usbCam.label, { allowDefault: false });
    await expect(adapter.start()).rejects.toMatchObject({ name: 'NotFoundError' });
    expect(openedIds()).not.toContain(null);
    expect(adapter.getActiveDevice()).toBeNull();
  });

  it('an automatic reconnect reopens only the camera it was live on', async () => {
    const adapter = new WebcamAdapter(usbCam.deviceId, usbCam.label);
    await adapter.start();
    plugged = [laptopCam]; // the USB camera was unplugged
    await expect(adapter.start()).rejects.toMatchObject({ name: 'NotFoundError' });
    expect(openedIds()).toEqual([usbCam.deviceId]);
    plugged = [laptopCam, usbCam];
    await adapter.start();
    expect(adapter.getActiveDevice()).toMatchObject({ deviceId: usbCam.deviceId, isFallback: false });
  });

  it('a pinned reopen keeps the fallback warning of the camera the session was using', async () => {
    const adapter = new WebcamAdapter(laptopCam.deviceId, laptopCam.label, { allowDefault: false, markFallback: true });
    await adapter.start();
    expect(adapter.getActiveDevice()).toMatchObject({ deviceId: laptopCam.deviceId, isFallback: true });
  });

  it('stops a stream that arrives after the adapter was stopped (hung getUserMedia)', async () => {
    let release: (() => void) | null = null;
    getUserMedia.mockImplementationOnce(
      (c: { video: MediaTrackConstraints }) =>
        new Promise((resolve) => {
          release = () => resolve(fakeGetUserMedia(c));
        })
    );
    const adapter = new WebcamAdapter(usbCam.deviceId, usbCam.label);
    const pending = adapter.start();
    await vi.waitFor(() => expect(release).not.toBeNull());
    adapter.stop();
    (release as unknown as () => void)();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(tracks[0]?.stop).toHaveBeenCalled());
    expect(adapter.getStream()).toBeNull();
  });
});

describe('WebcamAdapter.capture — never saves a dead or frozen frame', () => {
  async function liveAdapter() {
    const adapter = new WebcamAdapter(usbCam.deviceId, usbCam.label);
    await adapter.start();
    const video = { videoWidth: 1920, videoHeight: 1080, srcObject: adapter.getStream() } as unknown as HTMLVideoElement;
    return { adapter, video, track: tracks[tracks.length - 1] };
  }

  it('captures from a live, bound camera with a fresh frame', async () => {
    const { adapter, video } = await liveAdapter();
    const result = await adapter.capture(video, 0, 1, false);
    expect(result.width).toBe(1920);
    expect(rotatedFrameCanvas).toHaveBeenCalledTimes(1);
  });

  const breakEnded = (t: FakeTrack): void => {
    t.readyState = 'ended';
  };
  const breakMuted = (t: FakeTrack): void => {
    t.muted = true;
  };
  it.each([
    ['ended', breakEnded],
    ['muted', breakMuted]
  ] as const)('refuses a %s camera', async (reason, breakTrack) => {
    const { adapter, video, track } = await liveAdapter();
    breakTrack(track);
    const error = await adapter.capture(video).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CameraCaptureError);
    expect((error as CameraCaptureError).reason).toBe(reason);
    expect(rotatedFrameCanvas).not.toHaveBeenCalled();
  });

  it('refuses a frozen image (no new frame before the shot)', async () => {
    const { adapter, video } = await liveAdapter();
    vi.mocked(waitForFreshFrame).mockResolvedValueOnce(false);
    const error = await adapter.capture(video).catch((e: unknown) => e);
    expect((error as CameraCaptureError).reason).toBe('frozen');
    expect(rotatedFrameCanvas).not.toHaveBeenCalled();
  });

  it('refuses when the preview shows another stream', async () => {
    const { adapter } = await liveAdapter();
    const other = { videoWidth: 1920, videoHeight: 1080, srcObject: {} } as unknown as HTMLVideoElement;
    const error = await adapter.capture(other).catch((e: unknown) => e);
    expect((error as CameraCaptureError).reason).toBe('no-video');
  });
});

describe('buildVideoConstraints', () => {
  it('asks for 1080p without a frame rate by default (photos keep full resolution)', () => {
    expect(buildVideoConstraints('id-usb')).toEqual({
      width: { ideal: 1920 },
      height: { ideal: 1080 },
      deviceId: { exact: 'id-usb' }
    });
  });

  it('adds an ideal frame rate only when asked (Videos)', () => {
    expect(buildVideoConstraints(null, 30)).toEqual({
      width: { ideal: 1920 },
      height: { ideal: 1080 },
      frameRate: { ideal: 30 }
    });
  });
});

describe('labelProbeConstraints (Modo doble)', () => {
  it('asks for the same ideal 1080p as the panels, so the shared source never opens at 640x480', () => {
    expect(labelProbeConstraints()).toEqual({
      video: { width: { ideal: 1920 }, height: { ideal: 1080 } },
      audio: false
    });
  });

  it('DualModeScreen probes labels with labelProbeConstraints, not a bare { video: true }', () => {
    const source = readFileSync(resolve('src/renderer/screens/DualModeScreen.tsx'), 'utf8');
    expect(source).not.toMatch(/getUserMedia\(\{\s*video:\s*true/);
    expect(source).toContain('getUserMedia(labelProbeConstraints())');
  });
});
