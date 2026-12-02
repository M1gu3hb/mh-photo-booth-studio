/**
 * Ambient declarations for the browser/PWA build only (tsconfig.pwa.json).
 * Build-time constants are injected by `define` in vite.pwa.config.ts
 * (and stubbed in vitest.pwa.config.ts).
 */

/** package.json version + '-web', e.g. '1.0.0-web'. */
declare const __PBS_APP_VERSION__: string;

/** Git short sha + UTC build timestamp, shown in Diagnóstico and used by the service worker cache. */
declare const __PBS_BUILD_ID__: string;

/** File System Access API (Chrome/Edge desktop); optional because other browsers lack it. */
interface SaveFilePickerOptions {
  suggestedName?: string;
  types?: Array<{ description?: string; accept: Record<string, string[]> }>;
}

interface DirectoryPickerOptions {
  mode?: 'read' | 'readwrite';
}

/** Window Management API (Chrome/Edge ≥100): places the public screen on the second monitor. */
interface PbsScreenDetailed {
  isPrimary: boolean;
  availLeft: number;
  availTop: number;
  availWidth: number;
  availHeight: number;
}

interface PbsScreenDetails extends EventTarget {
  readonly screens: PbsScreenDetailed[];
  readonly currentScreen: PbsScreenDetailed;
}

interface Window {
  showSaveFilePicker?: (options?: SaveFilePickerOptions) => Promise<FileSystemFileHandle>;
  showDirectoryPicker?: (options?: DirectoryPickerOptions) => Promise<FileSystemDirectoryHandle>;
  getScreenDetails?: () => Promise<PbsScreenDetails>;
}

/** User-Agent Client Hints (Chromium); used only for Acerca de. */
interface NavigatorUABrand {
  brand: string;
  version: string;
}

interface Navigator {
  userAgentData?: { brands: NavigatorUABrand[]; platform: string };
}
