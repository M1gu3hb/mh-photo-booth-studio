import { useEffect, useRef } from 'react';
import type { LiveSessionState } from '@shared/types/live';
import { idleLiveState } from '@shared/lib/liveState';

/**
 * Broadcasts SessionScreen's live state (public view + phone) whenever it
 * really changes, and again when `epoch` changes (the phone presence came back
 * and main had dropped the photo state). When Sesión closes it publishes an
 * idle state (REM-09), so neither the public view nor the phone keeps showing a
 * countdown or the previous guest's QR while the operator is elsewhere.
 */
export function useLiveStatePublisher(state: LiveSessionState, epoch: unknown = null): void {
  const json = JSON.stringify(state);
  const lastRef = useRef(state);
  useEffect(() => {
    lastRef.current = state;
  });

  useEffect(() => {
    void window.photoBooth.live.publishState(lastRef.current).catch(() => undefined);
  }, [json, epoch]);

  useEffect(
    () => () => {
      void window.photoBooth.live.publishState(idleLiveState(lastRef.current)).catch(() => undefined);
    },
    []
  );
}
