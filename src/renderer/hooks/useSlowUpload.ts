import { useEffect, useState } from 'react';
import { GUEST_FINALIZE_GRACE_MS } from '@shared/lib/livePublish';
import type { LivePublishStatus } from '@shared/types/live';

/**
 * Public view: true once the upload on screen has run for the guest grace
 * period (GUEST_FINALIZE_GRACE_MS). Counted from when THIS window saw it start,
 * which is never earlier than the operator's own clock, so the guest's
 * "Siguiente" never shows before the operator screen would accept it.
 */
export function useSlowUpload(publishStatus: LivePublishStatus): boolean {
  const uploading = publishStatus === 'uploading';
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    setSlow(false);
    if (!uploading) return;
    const timer = setTimeout(() => setSlow(true), GUEST_FINALIZE_GRACE_MS);
    return () => clearTimeout(timer);
  }, [uploading]);

  return uploading && slow;
}
