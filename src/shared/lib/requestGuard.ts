/**
 * Stale-result guard for async work tied to "the session on screen": only the
 * LATEST request may apply its result. A late upload of guest A can then never
 * paint its QR/folio onto guest B's screen (REN-02 / WEB-V01).
 */
export interface RequestGuard {
  /** Starts a request and returns its token; every older token becomes stale. */
  begin(): number;
  /** True while `token` is the latest request and nothing invalidated it since. */
  isCurrent(token: number): boolean;
  /** Makes every in-flight request stale (new session, finalize, repeat…). */
  invalidate(): void;
}

export function createRequestGuard(): RequestGuard {
  let latest = 0;
  return {
    begin: () => {
      latest += 1;
      return latest;
    },
    isCurrent: (token) => token === latest,
    invalidate: () => {
      latest += 1;
    }
  };
}
