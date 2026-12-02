import { useCallback, useEffect, useRef, useState } from 'react';
import { createPublishTracker } from '@shared/lib/publishTracker';
import type { LivePublishStatus } from '@shared/types/live';

/** Web publish (folio + QR) progress for the session in review (Fase 17). */
export interface PublishState {
  status: LivePublishStatus;
  folio: string | null;
  pageUrl: string | null;
  qrDataUrl: string | null;
  message: string | null;
  /** Date.now() when the running upload started (null unless 'uploading'). */
  uploadingSince: number | null;
}

export const IDLE_PUBLISH: PublishState = {
  status: 'idle',
  folio: null,
  pageUrl: null,
  qrDataUrl: null,
  message: null,
  uploadingSince: null
};

/** Operator copy when a published photo is replaced (Repetir foto). */
const REPLACING_MESSAGE = 'Subiendo la foto nueva con el mismo folio…';
/**
 * The web overwrites the same folio record, which its CDN may keep serving for
 * a while — say so instead of promising an instant update.
 */
const REPLACED_MESSAGE =
  'Foto actualizada con el mismo folio. La página puede tardar unos minutos en mostrar la versión nueva.';

interface UseSessionPublish {
  state: PublishState;
  /** Uploads the session final. Re-publishing the same session uploads it again. */
  publish: (sessionId: string) => Promise<void>;
  /** Forgets the session on screen: an upload still running can no longer touch the UI. */
  reset: () => void;
}

/**
 * SessionScreen web publish with a stale-result guard (REN-02 / WEB-V01): only
 * the latest publish of the session on screen may set the QR/folio, so a slow
 * upload of the previous guest never lands on the next guest's screen. The
 * decisions live in createPublishTracker (unit-tested).
 *
 * `prewarmEventId`: when set, the event's web folio is created ahead of the
 * first guest, so POST /api/event is not part of anyone's QR wait. Errors are
 * ignored — the publish itself creates the folio if it is still missing.
 */
export function useSessionPublish(prewarmEventId: string | null = null): UseSessionPublish {
  const [state, setState] = useState<PublishState>(IDLE_PUBLISH);
  const trackerRef = useRef(createPublishTracker());

  useEffect(() => {
    if (!prewarmEventId) return;
    void window.photoBooth.web.getConfig().then((cfg) => {
      if (cfg.ok && cfg.data.siteUrl) void window.photoBooth.web.ensureEventFolio(prewarmEventId);
    });
  }, [prewarmEventId]);

  const reset = useCallback(() => {
    trackerRef.current.reset();
    setState(IDLE_PUBLISH);
  }, []);

  const publish = useCallback(async (sessionId: string) => {
    const ticket = trackerRef.current.begin(sessionId);
    setState({
      ...IDLE_PUBLISH,
      status: 'uploading',
      message: ticket.replacing ? REPLACING_MESSAGE : null,
      uploadingSince: Date.now()
    });
    const res = await window.photoBooth.web.publishSessionFinal(sessionId, ticket.force);
    // Another session (or a newer upload of this one) owns the screen now.
    if (!trackerRef.current.settle(ticket, res.ok)) return;
    if (res.ok) {
      setState({
        status: 'done',
        folio: res.data.folio,
        pageUrl: res.data.pageUrl,
        qrDataUrl: res.data.qrDataUrl,
        message: ticket.replacing ? REPLACED_MESSAGE : null,
        uploadingSince: null
      });
    } else {
      setState({ ...IDLE_PUBLISH, status: 'failed', message: res.error.userMessage });
    }
  }, []);

  return { state, publish, reset };
}
