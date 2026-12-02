/**
 * Build-independent constants for the browser/PWA build. Nothing here is a
 * secret: the operator types UPLOAD_API_KEY on the device, it is never bundled.
 */

/** What Configuración/Acerca de show as the "data folder": the browser keeps everything itself. */
export const DATA_ROOT_LABEL = 'Navegador (almacenamiento de la app)';

/** Public folio website. The PWA calls it only through its same-origin /api proxy. */
export const FOLIO_SITE_URL = 'https://website-flame-rho-35.vercel.app';

/** Files up to this size go as multipart to /api/upload (website body limit ~4.5 MB). */
export const SIMPLE_UPLOAD_LIMIT = 3_500_000;

/** Direct-to-Blob uploads above this size use multipart upload. */
export const MULTIPART_THRESHOLD = 8_000_000;

/** A direct-to-Blob upload is aborted after this base time plus the file at the minimum speed below. */
export const DIRECT_UPLOAD_BASE_MS = 120_000;

/** Slowest upload speed (bytes/s) still waited for before a direct upload is aborted. */
export const DIRECT_UPLOAD_MIN_BYTES_PER_S = 50_000;

/** Largest file the web build will publish (500 MiB). */
export const MAX_UPLOAD_BYTES = 500 * 1024 * 1024;

/** Abort a folio API request after this long. */
export const FETCH_TIMEOUT_MS = 60_000;

/** Upload-queue retry tick in the operator window. */
export const QUEUE_INTERVAL_MS = 60_000;

/** Event exports above this size are written as a folder instead of a zip. */
export const EXPORT_ZIP_MAX_BYTES = 1_800_000_000;

/** When true and offline with a known event folio, return the deterministic media folio + QR early. */
export const PREDICTIVE_QR = false;
