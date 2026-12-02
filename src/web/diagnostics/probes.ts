/**
 * Browser facts Diagnóstico and the status pill read. Each probe answers null / []
 * / false instead of throwing when the API is missing or refuses (another browser,
 * a spec in Node), so one missing API never breaks the whole report.
 */
export interface WebProbes {
  /** navigator.storage.estimate(): bytes used and the origin's quota. */
  estimate(): Promise<{ usage: number; quota: number } | null>;
  /** navigator.storage.persisted(). */
  persisted(): Promise<boolean | null>;
  cameraPermission(): Promise<PermissionState | null>;
  /** 'window-management' (public screen on the TV); null without the Window Management API. */
  screenPermission(): Promise<PermissionState | null>;
  videoInputs(): Promise<Array<{ deviceId: string; label: string }>>;
  online(): boolean;
  /** A service worker controls the page and the cache of this build exists. */
  offlineReady(): Promise<boolean>;
}

async function safe<T>(probe: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await probe();
  } catch {
    return fallback;
  }
}

export const browserProbes: WebProbes = {
  estimate: () =>
    safe(async () => {
      const estimate = await navigator.storage.estimate();
      return { usage: estimate.usage ?? 0, quota: estimate.quota ?? 0 };
    }, null),
  persisted: () => safe(() => navigator.storage.persisted(), null),
  cameraPermission: () => safe(async () => (await navigator.permissions.query({ name: 'camera' as PermissionName })).state, null),
  screenPermission: () =>
    safe(async () => {
      if (typeof window.getScreenDetails !== 'function') return null;
      return (await navigator.permissions.query({ name: 'window-management' as PermissionName })).state;
    }, null),
  videoInputs: () =>
    safe(
      async () =>
        (await navigator.mediaDevices.enumerateDevices())
          .filter((device) => device.kind === 'videoinput')
          .map((device) => ({ deviceId: device.deviceId, label: device.label })),
      []
    ),
  online: () => navigator.onLine === true,
  offlineReady: () =>
    safe(async () => Boolean(navigator.serviceWorker?.controller) && (await caches.has(`pbs-${__PBS_BUILD_ID__}`)), false)
};
