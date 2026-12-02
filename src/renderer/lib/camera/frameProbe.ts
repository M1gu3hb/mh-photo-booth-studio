/**
 * Frame-progress probes for a live <video> (GAP3-02). For MediaStream playback
 * Chromium advances currentTime / the decoded-frame count only when a NEW camera
 * frame arrives, so a frozen camera leaves both unchanged.
 */

const POLL_MS = 40;

type FrameCallbackVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (callback: () => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

/** Changes whenever the element shows a new frame. */
export function frameSignature(video: HTMLVideoElement): string {
  const frames = typeof video.getVideoPlaybackQuality === 'function'
    ? video.getVideoPlaybackQuality().totalVideoFrames
    : -1;
  return `${video.currentTime}|${frames}`;
}

/**
 * Resolves true as soon as the element presents a new frame (requestVideoFrameCallback
 * or a changed frame signature), false if none arrives within `timeoutMs`.
 */
export function waitForFreshFrame(video: HTMLVideoElement, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const el = video as FrameCallbackVideo;
    const start = frameSignature(video);
    let settled = false;
    let handle: number | null = null;

    const finish = (fresh: boolean) => {
      if (settled) return;
      settled = true;
      clearInterval(poll);
      clearTimeout(timer);
      if (handle !== null && typeof el.cancelVideoFrameCallback === 'function') {
        el.cancelVideoFrameCallback(handle);
      }
      resolve(fresh);
    };

    const poll = setInterval(() => {
      if (frameSignature(video) !== start) finish(true);
    }, POLL_MS);
    const timer = setTimeout(() => finish(false), timeoutMs);
    if (typeof el.requestVideoFrameCallback === 'function') {
      handle = el.requestVideoFrameCallback(() => finish(true));
    }
  });
}
