/**
 * Live session state broadcast from the operator window to the public-display
 * window (Fase 14). Kept small and serializable so it travels over IPC cheaply.
 */
export type LiveSessionPhase = 'idle' | 'countdown' | 'capturing' | 'flash' | 'composing' | 'review';

/**
 * Print state of the CURRENT session, so the public view / phone can show
 * "Imprimiendo…" / "Ya se imprimió" and stop offering Imprimir:
 * idle = not printed yet; printing = in flight; sent = reached the Windows
 * printer queue; saved = only saved as an image (no printer); failed.
 */
export type LivePrintStatus = 'idle' | 'printing' | 'sent' | 'saved' | 'failed';

/**
 * Web publish (folio + QR) state of the CURRENT session: idle = not publishing
 * (or the event does not publish); uploading = in flight; done = QR ready; failed.
 */
export type LivePublishStatus = 'idle' | 'uploading' | 'done' | 'failed';

export interface LiveSessionState {
  phase: LiveSessionPhase;
  /** 0-based index of the photo being captured. */
  photoIndex: number;
  photoCount: number;
  countdown: number | null;
  poseText: string;
  autoMode: boolean;
  eventName: string;
  /** Web publish result for the finished session (QR to scan), else null. */
  qrDataUrl: string | null;
  folio: string | null;
  /** Web publish state of the session in review (the QR can arrive late or fail). */
  publishStatus: LivePublishStatus;
  /** Auto mode variant: show the QR screen instead of print/next buttons. */
  qrInsteadOfPrint: boolean;
  /** Print state of the current session (guest 'print' works once per session). */
  printStatus: LivePrintStatus;
  /** Device the photo session is using (dual mode) so the public view mirrors it. */
  cameraDeviceId: string | null;
  /** Horizontal-flip (mirror) state of the photo camera, so the public view matches. */
  mirrored: boolean;
  /** Camera rotation (0/90/180/270) so the public view matches what's captured. */
  rotation: number;
  /** Camera zoom (≥1, center crop) so the public view matches what's captured. */
  zoom: number;
}

/** Commands the public window sends back to the operator (auto mode). */
export type LiveCommand = 'start' | 'print' | 'finalize' | 'retake';
