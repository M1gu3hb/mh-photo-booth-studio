/** Web-gallery integration contracts (software ↔ mh-photo-booth-web). */

export interface WebConfig {
  /** Public site URL, e.g. https://website-flame-rho-35.vercel.app */
  siteUrl: string;
  /** API key sent as x-api-key when creating events / uploading. */
  apiKey: string;
}

export interface WebConnectionStatus {
  configured: boolean;
  reachable: boolean;
  siteUrl: string;
  message: string;
}

/** Result of publishing one media item to the web. */
export interface WebPublishResult {
  uploadId: string;
  folio: string;
  pageUrl: string;
  mediaUrl: string;
  /** QR (data URL) pointing at pageUrl — ready to show/scan. */
  qrDataUrl: string;
}

/** Outcome of "Reintentar pendientes". */
export interface WebRetryResult {
  /** Media items really re-sent to the web. */
  retried: number;
  /** Of those, how many ended published. */
  succeeded: number;
  /** Media left alone because they are uploading right now. */
  inFlight: number;
  /**
   * Media whose stale rows were only cleared, with no upload: already published
   * by a later upload, or the session/video no longer exists (Repetir sesión).
   */
  cleaned: number;
  /** Media not tried because the run stopped at the first connection failure. */
  skippedOffline: number;
}

/** Live upload activity of an event (main-process registry), for the Web screen. */
export interface WebUploadActivity {
  /** Uploads running right now (guest QR uploads, videos, a retry). */
  inFlight: number;
  /** "Reintentar pendientes" is running for this event. */
  retrying: boolean;
}

export interface EventFolioResult {
  eventFolio: string;
  pageUrl: string;
  qrDataUrl: string;
}
