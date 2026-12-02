import { REMOTE_COMMANDS, REMOTE_REASONS } from '@shared/constants/remote';
import type { LivePrintStatus } from '@shared/types/live';
import type { RemoteCommandName, RemoteScreenKind } from '@shared/types/remote';

/**
 * Pure acceptance rules for phone commands (DEC-022). The operator renderer
 * answers every `remote:command` with the decision as its ack: `ok` means
 * "accepted and running"; the progress then shows up in the phone's state.
 */
export type RemoteDecision = { ok: true } | { ok: false; reason: string };

/** Photo session screen (Sesión / Modo evento / Modo doble) at command time. */
export interface PhotoCommandContext {
  mode: 'setup' | 'capturing' | 'composing' | 'review';
  cameraReady: boolean;
  /** A start is already in flight, or a confirmed "Repetir sesión" is deleting. */
  busy: boolean;
  /** The composed final exists (review). */
  hasComposed: boolean;
  /** A print of this session is in flight. */
  printing: boolean;
  /** Print state of the CURRENT session: a remote print happens at most once. */
  printStatus: LivePrintStatus;
  /**
   * The PC shows a capture/compose error that only the operator can resolve
   * there (Reintentar foto / Cancelar sesión / Repetir).
   */
  needsAttention?: boolean;
}

/** Videos screen (or the video half of dual mode) at command time. */
export interface VideoCommandContext {
  /** Videos are enabled for the active event. */
  available: boolean;
  streamReady: boolean;
  recording: boolean;
  saving: boolean;
}

const OK: RemoteDecision = { ok: true };

function reject(reason: string): RemoteDecision {
  return { ok: false, reason };
}

export function isRemoteCommand(value: unknown): value is RemoteCommandName {
  return typeof value === 'string' && (REMOTE_COMMANDS as readonly string[]).includes(value);
}

/** 'photo.*' commands belong to the photo screen, 'video.*' to the video one. */
export function remoteCommandKind(command: RemoteCommandName): RemoteScreenKind {
  return command.startsWith('video.') ? 'video' : 'photo';
}

/** Ack reason when the screen that owns `kind` is not open on the PC. */
export function screenMissingReason(kind: RemoteScreenKind): string {
  return kind === 'video' ? REMOTE_REASONS.videoScreenMissing : REMOTE_REASONS.photoScreenMissing;
}

const PRINT_DONE_REASON: Record<Exclude<LivePrintStatus, 'idle'>, string> = {
  printing: 'Ya se está imprimiendo',
  sent: 'Esta foto ya se mandó a imprimir',
  saved: 'Esta foto ya se guardó para imprimir',
  failed: 'La impresión falló; reimprime desde la PC'
};

/** A session stopped on an error at the PC: the phone cannot fix it, the operator must. */
export const PHOTO_NEEDS_ATTENTION = 'La PC necesita atención. Revisa la pantalla de la PC.';
const PHOTO_BUSY = 'Espera, la PC está ocupada';

/** The usual refusal, or "go to the PC" when a session is stuck on an error there. */
function blocked(ctx: PhotoCommandContext, reason: string): RemoteDecision {
  return reject(ctx.needsAttention && ctx.mode !== 'setup' ? PHOTO_NEEDS_ATTENTION : reason);
}

export function decidePhotoCommand(command: RemoteCommandName, ctx: PhotoCommandContext): RemoteDecision {
  switch (command) {
    case 'photo.start':
      if (ctx.busy) return reject('Ya hay una sesión en curso');
      if (ctx.mode !== 'setup' && ctx.mode !== 'review') return blocked(ctx, 'Ya hay una sesión en curso');
      if (!ctx.cameraReady) return reject('La cámara no está lista');
      return OK;
    case 'photo.print':
      // A new session is starting from review: the sheet on screen is the previous guest's.
      if (ctx.busy) return reject(PHOTO_BUSY);
      if (ctx.mode !== 'review' || !ctx.hasComposed) return blocked(ctx, 'No hay foto para imprimir');
      if (ctx.printing) return reject(PRINT_DONE_REASON.printing);
      if (ctx.printStatus !== 'idle') return reject(PRINT_DONE_REASON[ctx.printStatus]);
      return OK;
    case 'photo.next':
      if (ctx.mode !== 'review') return blocked(ctx, 'No hay sesión que terminar');
      if (ctx.busy) return reject(PHOTO_BUSY);
      return OK;
    default:
      return reject(REMOTE_REASONS.invalidCommand);
  }
}

export function decideVideoCommand(command: RemoteCommandName, ctx: VideoCommandContext): RemoteDecision {
  switch (command) {
    case 'video.start':
      if (!ctx.available) return reject(REMOTE_REASONS.videoScreenMissing);
      if (ctx.recording) return reject('Ya se está grabando');
      if (ctx.saving) return reject('Guardando el video anterior');
      if (!ctx.streamReady) return reject('La cámara de video no está lista');
      return OK;
    case 'video.stop':
      if (!ctx.recording) return reject('No se está grabando');
      return OK;
    default:
      return reject(REMOTE_REASONS.invalidCommand);
  }
}
