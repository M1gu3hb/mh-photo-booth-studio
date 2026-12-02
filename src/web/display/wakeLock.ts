/**
 * Keeps the screen on while the operator window is visible (final spec §9). The
 * browser drops the lock whenever the page is hidden; it is asked for again each
 * time the page becomes visible. Returns the function that stops it.
 */
export function keepScreenAwake(): () => void {
  if (!('wakeLock' in navigator)) return () => undefined;
  let sentinel: WakeLockSentinel | null = null;
  let stopped = false;
  let asking = false;

  const acquire = async (): Promise<void> => {
    if (stopped || asking || document.visibilityState !== 'visible' || (sentinel && !sentinel.released)) return;
    asking = true;
    try {
      sentinel = await navigator.wakeLock.request('screen');
    } catch {
      sentinel = null; // e.g. battery saver: try again next time the page is shown
    } finally {
      asking = false;
    }
  };
  const onVisibility = (): void => {
    if (document.visibilityState === 'visible') void acquire();
  };

  document.addEventListener('visibilitychange', onVisibility);
  void acquire();
  return () => {
    stopped = true;
    document.removeEventListener('visibilitychange', onVisibility);
    void sentinel?.release().catch(() => undefined);
  };
}
