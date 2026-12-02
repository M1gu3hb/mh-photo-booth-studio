import { IPC_CHANNELS } from '@shared/constants/ipc';
import { AppError } from '@shared/errors/appError';
import type { RemoteConnectionInfo, RemoteScreenKind } from '@shared/types/remote';
import { handleOperator } from './handle';
import {
  getRemoteBridge,
  setRemotePresence,
  startRemote,
  stopRemote
} from '../services/remote';
import { isCommandId } from '../services/remote/protocol';

function badPayload(channel: string): AppError {
  return new AppError({
    code: 'REMOTE_BAD_PAYLOAD',
    message: `Invalid payload on ${channel}`,
    userMessage: 'El control remoto recibió datos no válidos.',
    action: 'Vuelve a abrir la pantalla. Si continúa, reinicia la app.',
    module: 'remote',
    severity: 'low'
  });
}

function isScreenKind(value: unknown): value is RemoteScreenKind {
  return value === 'photo' || value === 'video';
}

/**
 * Phone-remote IPC (DEC-022). Every channel is operator-window only
 * (`handleOperator`): the public window can neither start/stop the server nor
 * read the PIN nor answer commands (R7). Payloads are validated here; the
 * bridge re-validates what reaches the phones.
 */
export function registerRemoteHandlers(): void {
  handleOperator(IPC_CHANNELS.remote.start, 'remote', (port: unknown): Promise<RemoteConnectionInfo> =>
    startRemote(port)
  );

  handleOperator(IPC_CHANNELS.remote.stop, 'remote', async (): Promise<{ running: false }> => {
    await stopRemote();
    return { running: false };
  });

  handleOperator(IPC_CHANNELS.remote.getInfo, 'remote', (): Promise<RemoteConnectionInfo> =>
    getRemoteBridge().getInfo()
  );

  handleOperator(IPC_CHANNELS.remote.ack, 'remote', (id: unknown, ok: unknown, reason: unknown): { ok: true } => {
    if (!isCommandId(id) || typeof ok !== 'boolean') throw badPayload(IPC_CHANNELS.remote.ack);
    // An unknown/expired id is ignored: the phone already got "La PC no respondió".
    getRemoteBridge().ack(id, ok, reason);
    return { ok: true };
  });

  handleOperator(IPC_CHANNELS.remote.setPresence, 'remote', (kind: unknown, on: unknown): { ok: true } => {
    if (!isScreenKind(kind) || typeof on !== 'boolean') throw badPayload(IPC_CHANNELS.remote.setPresence);
    setRemotePresence(kind, on);
    return { ok: true };
  });

  handleOperator(IPC_CHANNELS.remote.publishVideoState, 'remote', (state: unknown): { ok: true } => {
    if (!getRemoteBridge().updateVideo(state)) throw badPayload(IPC_CHANNELS.remote.publishVideoState);
    return { ok: true };
  });

  handleOperator(IPC_CHANNELS.remote.notice, 'remote', (tone: unknown, text: unknown): { ok: true } => {
    // Dropped silently when the server is off or the text is empty.
    getRemoteBridge().notice(tone, text);
    return { ok: true };
  });
}
