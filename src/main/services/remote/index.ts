import { IPC_CHANNELS } from '@shared/constants/ipc';
import type { LiveSessionState, LiveCommand } from '@shared/types/live';
import { broadcastLive, getLastLiveState } from '../../publicWindow';
import { hasContext, getContext } from '../../context';
import { RemoteBridge } from './RemoteBridge';

let bridge: RemoteBridge | null = null;

/** Lazily-built singleton wired to the app's live channel + branding. */
export function getRemoteBridge(): RemoteBridge {
  if (!bridge) {
    bridge = new RemoteBridge({
      getVenueName: () => (hasContext() ? getContext().settings.getBranding().venueName : 'MH Photo Booth'),
      getLastState: () => (getLastLiveState() as LiveSessionState | null) ?? null,
      onCommand: (command: LiveCommand) => broadcastLive(IPC_CHANNELS.live.commandChannel, command),
      onClientsChanged: () => void pushInfo()
    });
  }
  return bridge;
}

/** Broadcast fresh pairing/connection info to the renderer (Config screen). */
export async function pushInfo(): Promise<void> {
  if (!bridge) return;
  const info = await bridge.getInfo();
  broadcastLive(IPC_CHANNELS.remote.infoChannel, info);
}
