/**
 * The website's media folio rule (website/lib/folio.ts, frozen): the event folio
 * plus the first 8 alphanumerics of the media's client reference (the session or
 * video UUID), uppercased. Deterministic per media, so the PWA can know a photo's
 * folio before its upload finishes (PREDICTIVE_QR). folio.spec pins it to the
 * website's own function.
 */
export function mediaFolio(eventFolio: string, clientRef: string): string {
  const token = clientRef.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8).toUpperCase();
  const suffix = token || Math.random().toString(36).slice(2, 10).toUpperCase();
  return `${eventFolio}-${suffix}`;
}

/** Public page of a folio: always on the configured site host, whatever the API echoes. */
export function folioPageUrl(siteUrl: string, folio: string): string {
  return `${siteUrl}/f/${folio}`;
}
