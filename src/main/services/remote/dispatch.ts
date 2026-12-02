import { IPC_CHANNELS } from '@shared/constants/ipc';
import { REMOTE_REASONS } from '@shared/constants/remote';
import { remoteCommandKind, screenMissingReason } from '@shared/remote/decide';
import type { RemoteCommandEnvelope, RemoteScreenKind } from '@shared/types/remote';
import type { RemoteDispatch } from './ClientHub';

/** Sends to the OPERATOR window only; false when there is none (see operatorWindow.ts). */
export type OperatorSender = (channel: string, payload: unknown) => boolean;

export interface PresenceReader {
  has(kind: RemoteScreenKind): boolean;
}

/**
 * Delivery of an accepted phone command (REM-09): only while the screen that
 * owns it is mounted ("Abre Sesión de fotos en la PC" otherwise), and only on
 * `remote:command` to the operator window — never to the public view.
 */
export function makeRemoteDispatch(
  presence: PresenceReader,
  sendToOperator: OperatorSender
): (command: RemoteCommandEnvelope) => RemoteDispatch {
  return (command) => {
    const kind = remoteCommandKind(command.command);
    if (!presence.has(kind)) return { delivered: false, reason: screenMissingReason(kind) };
    if (!sendToOperator(IPC_CHANNELS.remote.commandChannel, command)) {
      return { delivered: false, reason: REMOTE_REASONS.noResponse };
    }
    return { delivered: true };
  };
}
