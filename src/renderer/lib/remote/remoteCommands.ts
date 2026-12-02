import {
  isRemoteCommand,
  remoteCommandKind,
  screenMissingReason,
  type PhotoCommandContext,
  type RemoteDecision
} from '@shared/remote/decide';
import type { LivePrintStatus } from '@shared/types/live';
import type {
  RemoteCommandEnvelope,
  RemoteCommandName,
  RemoteNoticeTone,
  RemoteScreenKind,
  RemoteVideoStateInput
} from '@shared/types/remote';
import type { PrintToast } from '../print/printOutcome';

/**
 * Pure renderer-side rules of the phone remote (DEC-022). The hooks
 * (useRemoteCommands) only wire these to `window.photoBooth.remote`.
 */

/**
 * Decides AND starts one phone command, synchronously: it returns the decision
 * at once and leaves long work (capture, print, recording) running, because
 * main answers "La PC no respondió" if the ack takes more than 3 s.
 */
export type RemoteCommandHandler = (command: RemoteCommandName) => RemoteDecision;
export type RemoteAckFn = (id: string, ok: boolean, reason?: string) => void;
export type RemoteAnswer = 'ignored' | 'accepted' | 'rejected';

/** Ack reason when the screen's own handler crashed (never a silent timeout). */
export const REMOTE_HANDLER_FAILED = 'La PC no pudo hacerlo. Revisa la pantalla de la PC.';

/** Longest notice main forwards to the phones (protocol.ts caps it too). */
export const REMOTE_NOTICE_MAX = 140;

function isEnvelope(value: unknown): value is RemoteCommandEnvelope {
  if (typeof value !== 'object' || value === null) return false;
  const { id, command } = value as Record<string, unknown>;
  return typeof id === 'string' && id.length > 0 && isRemoteCommand(command);
}

/**
 * Answers one `remote:command` for the screen of `kind`. Commands of the other
 * family are left to the other screen (dual mode mounts both); a screen that is
 * mounted but cannot work (no event, no template, videos off) says which screen
 * to open; otherwise the handler's decision is the ack.
 */
export function answerRemoteCommand(
  envelope: RemoteCommandEnvelope,
  kind: RemoteScreenKind,
  present: boolean,
  handler: RemoteCommandHandler,
  ack: RemoteAckFn
): RemoteAnswer {
  if (!isEnvelope(envelope) || remoteCommandKind(envelope.command) !== kind) return 'ignored';
  if (!present) {
    ack(envelope.id, false, screenMissingReason(kind));
    return 'rejected';
  }
  let decision: RemoteDecision;
  try {
    decision = handler(envelope.command);
  } catch {
    decision = { ok: false, reason: REMOTE_HANDLER_FAILED };
  }
  if (decision.ok) {
    ack(envelope.id, true);
    return 'accepted';
  }
  ack(envelope.id, false, decision.reason);
  return 'rejected';
}

/** SessionScreen values at command time; refs are read synchronously (REM-12). */
export interface PhotoCommandInput {
  mode: PhotoCommandContext['mode'];
  cameraReady: boolean;
  /** startSession is running (ref, set before any await). */
  starting: boolean;
  /** A confirmed "Repetir sesión" is deleting. */
  repeating: boolean;
  /** sessions.start is pending (state). */
  working: boolean;
  hasComposed: boolean;
  /** A print of this screen is in flight (ref, set before any await). */
  printingNow: boolean;
  /** Shared print hook state. */
  isPrinting: boolean;
  printStatus: LivePrintStatus;
  /** A capture or compose error is on the PC screen. */
  hasError: boolean;
}

export function photoCommandContext(input: PhotoCommandInput): PhotoCommandContext {
  return {
    mode: input.mode,
    cameraReady: input.cameraReady,
    busy: input.starting || input.repeating || input.working,
    hasComposed: input.hasComposed,
    printing: input.printingNow || input.isPrinting,
    printStatus: input.printStatus,
    needsAttention: input.hasError
  };
}

/** What the operator sees on the PC when a session stops on an error. */
export interface PcProblem {
  userMessage: string;
  action: string;
}

/**
 * A capture/compose failure after the phone's command was already acked ok:
 * the phone hears it too, so whoever holds it walks to the PC instead of
 * staring at a frozen countdown.
 */
export function problemNotice(problem: PcProblem): { tone: RemoteNoticeTone; text: string } {
  return { tone: 'danger', text: noticeText(`En la PC: ${problem.userMessage}`, problem.action) };
}

/** Toast title (+ message when both fit) as one phone notice line. */
export function noticeText(title: string, message = '', max: number = REMOTE_NOTICE_MAX): string {
  const head = title.trim();
  const body = message.trim();
  if (body.length > 0) {
    const joiner = /[.!?…]$/.test(head) ? ' ' : '. ';
    const both = `${head}${joiner}${body}`;
    if (both.length <= max) return both;
  }
  return head.slice(0, max);
}

/** The PC's print toast, mirrored on the phone (same honest wording). */
export function printNotice(toast: Pick<PrintToast, 'tone' | 'title' | 'message'>): {
  tone: RemoteNoticeTone;
  text: string;
} {
  return { tone: toast.tone, text: noticeText(toast.title, toast.message) };
}

/** Folio + QR of the last video recorded at this station. */
export interface RemoteVideoGuest {
  folio: string;
  qrDataUrl: string;
}

export interface RemoteVideoInput {
  eventId: string | null;
  videosEnabled: boolean;
  eventName: string;
  streamReady: boolean;
  recording: boolean;
  elapsedSec: number;
  saving: boolean;
  publishing: boolean;
  guest: RemoteVideoGuest | null;
}

/** VideosScreen → the state main mirrors on the phones (main re-validates it). */
export function buildRemoteVideoState(input: RemoteVideoInput): RemoteVideoStateInput {
  return {
    available: input.videosEnabled && input.eventId !== null,
    streamReady: input.streamReady,
    recording: input.recording,
    elapsedSec: Math.max(0, Math.round(input.elapsedSec)),
    saving: input.saving,
    publishing: input.publishing,
    eventName: input.eventName,
    folio: input.guest?.folio ?? null,
    qrDataUrl: input.guest?.qrDataUrl ?? null
  };
}
