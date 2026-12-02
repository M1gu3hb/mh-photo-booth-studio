import { IPC_CHANNELS } from '@shared/constants/ipc';
import type { RemoteConnectionInfo } from '@shared/types/remote';
import { handle } from './handle';
import { getRemoteBridge } from '../services/remote';
import { REMOTE_DEFAULT_PORT } from '../services/remote/RemoteBridge';

/** Phone-remote LAN server control (Fase B). */
export function registerRemoteHandlers(): void {
  handle(IPC_CHANNELS.remote.start, 'remote', (port: unknown): Promise<RemoteConnectionInfo> => {
    const p = typeof port === 'number' && port > 0 ? port : REMOTE_DEFAULT_PORT;
    return getRemoteBridge().start(p);
  });

  handle(IPC_CHANNELS.remote.stop, 'remote', (): { running: false } => {
    getRemoteBridge().stop();
    return { running: false };
  });

  handle(IPC_CHANNELS.remote.getInfo, 'remote', (): Promise<RemoteConnectionInfo> =>
    getRemoteBridge().getInfo()
  );
}
