import { createRequestGuard } from './requestGuard';

/** One web publish of the session on screen: what to send and how to describe it. */
export interface PublishTicket {
  token: number;
  sessionId: string;
  /**
   * Repeat publish of this session (Repetir foto, Reintentar): upload again
   * instead of reusing a copy the main process already has.
   */
  force: boolean;
  /**
   * This session was already published OK: the new upload REPLACES it under the
   * same folio (the operator is told the page may lag behind).
   */
  replacing: boolean;
}

export interface PublishTracker {
  /** Starts a publish; every older ticket becomes stale. */
  begin(sessionId: string): PublishTicket;
  /**
   * Records how a publish ended. Returns false when the ticket is stale (a newer
   * publish, another session, finalize…): its result must not touch the screen.
   */
  settle(ticket: PublishTicket, ok: boolean): boolean;
  /** Forgets the session on screen; publishes still running become stale. */
  reset(): void;
}

/**
 * Per-screen web publish state machine (REN-02 / WEB-V01), kept free of React
 * so it can be tested: only the latest publish of the session on screen may
 * set the QR/folio, and "already published" is remembered only after a
 * publish really succeeded (a retry after a failure is not a replacement).
 */
export function createPublishTracker(): PublishTracker {
  const guard = createRequestGuard();
  let startedFor: string | null = null;
  let publishedFor: string | null = null;

  return {
    begin(sessionId) {
      const ticket: PublishTicket = {
        token: guard.begin(),
        sessionId,
        force: startedFor === sessionId,
        replacing: publishedFor === sessionId
      };
      startedFor = sessionId;
      return ticket;
    },
    settle(ticket, ok) {
      if (!guard.isCurrent(ticket.token)) return false;
      if (ok) publishedFor = ticket.sessionId;
      return true;
    },
    reset() {
      guard.invalidate();
      startedFor = null;
      publishedFor = null;
    }
  };
}
