/**
 * manifest.webmanifest for the installable PWA (final spec §10). Build-time only:
 * the colors come from the renderer's design tokens, never from loose values here.
 */

export interface ThemeColors {
  /** --green-900: title bar / theme color. */
  theme: string;
  /** --green-950: splash background. */
  background: string;
}

export interface ManifestIcon {
  src: string;
  sizes: string;
  type: 'image/png';
  purpose: 'any' | 'maskable';
}

/** Generated once from build/icon.png into src/web/public/icons (see docs/PWA.md). */
export const ICONS: readonly ManifestIcon[] = [
  { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
  { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
  { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
];

export const MANIFEST_FILE = 'manifest.webmanifest';

function tokenValue(css: string, token: string): string {
  const match = new RegExp(`${token}\\s*:\\s*(#[0-9a-fA-F]{3,8})\\s*;`).exec(css);
  if (!match) throw new Error(`tokens.css has no ${token} color: the PWA manifest needs it.`);
  return match[1].toLowerCase();
}

/** Reads the manifest colors from tokens.css; throws (failing the build) when one is missing. */
export function readThemeColors(css: string): ThemeColors {
  return { theme: tokenValue(css, '--green-900'), background: tokenValue(css, '--green-950') };
}

export function buildManifest(colors: ThemeColors) {
  return {
    id: '/',
    name: 'MH Photo Booth Studio',
    short_name: 'MH Booth',
    description: 'Cabina fotográfica para eventos — funciona sin internet.',
    lang: 'es',
    dir: 'ltr',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    orientation: 'any',
    theme_color: colors.theme,
    background_color: colors.background,
    icons: ICONS.map((icon) => ({ ...icon }))
  };
}
