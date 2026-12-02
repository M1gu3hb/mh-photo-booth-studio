import { powerSaveBlocker } from 'electron';
import { IPC_CHANNELS } from '@shared/constants/ipc';
import { REMOTE_CLOSE, REMOTE_DEFAULT_PORT } from '@shared/constants/remote';
import type { RemoteConnectionInfo, RemoteScreenKind } from '@shared/types/remote';
import { sendToOperator } from '../../operatorWindow';
import { logInfo } from '../logging/logger';
import { hasContext, getContext } from '../../context';
import { makeRemoteDispatch } from './dispatch';
import { RemoteBridge } from './RemoteBridge';
import { RemotePresence } from './presence';

/**
 * Phone-remote wiring (DEC-022): the RemoteBridge singleton, operator-screen
 * presence, command delivery to the OPERATOR window only (`remote:command`,
 * independent of auto mode and of the public view's `live:command`) and the
 * power-save blocker while the server runs.
 */
let bridge: RemoteBridge | null = null;
let blockerId: number | null = null;
const presence = new RemotePresence();
const dispatchCommand = makeRemoteDispatch(presence, sendToOperator);

/** Lazily-built singleton wired to the operator window + branding. */
export function getRemoteBridge(): RemoteBridge {
  if (!bridge) {
    bridge = new RemoteBridge({
      getVenueName: () => (hasContext() ? getContext().settings.getBranding().venueName : 'MH Photo Booth'),
      onCommand: dispatchCommand,
      onClientsChanged: () => void pushInfo(),
      onSecurityAlert: (alert) => sendToOperator(IPC_CHANNELS.remote.alertChannel, alert)
    });
    bridge.setScreens(presence.screens());
  }
  return bridge;
}

/** Sends fresh pairing/connection info to the operator window (never the public one). */
export async function pushInfo(): Promise<void> {
  if (!bridge) return;
  try {
    const info = await bridge.getInfo();
    sendToOperator(IPC_CHANNELS.remote.infoChannel, info);
  } catch (err) {
    // Called fire-and-forget from socket events: never an unhandled rejection.
    logInfo('remote', `No se pudo actualizar la tarjeta del control remoto: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Port from the renderer: an integer in 1024–65535, else the default. */
export function normalizePort(port: unknown): number {
  return typeof port === 'number' && Number.isInteger(port) && port >= 1024 && port <= 65535
    ? port
    : REMOTE_DEFAULT_PORT;
}

function releaseBlocker(): void {
  if (blockerId === null) return;
  if (powerSaveBlocker.isStarted(blockerId)) powerSaveBlocker.stop(blockerId);
  blockerId = null;
}

export async function startRemote(port: unknown): Promise<RemoteConnectionInfo> {
  const remote = getRemoteBridge();
  const info = await remote.start(normalizePort(port));
  // A stop that overlapped this start may already have stopped the server.
  if (blockerId === null && remote.isRunning()) blockerId = powerSaveBlocker.start('prevent-app-suspension');
  return info;
}

/** Stops the server (4010 to every phone; 1001 when the app quits) and frees the port. */
export async function stopRemote(code: number = REMOTE_CLOSE.serverStopped): Promise<void> {
  releaseBlocker();
  if (bridge) await bridge.stop(code);
  // A start that was in flight resumed before the stop finished and may have
  // taken the blocker meanwhile: the server is off now, so let the PC sleep.
  if (!bridge?.isRunning()) releaseBlocker();
}

/** An operator screen mounted/unmounted. Its state stops reaching phones when gone. */
export function setRemotePresence(kind: RemoteScreenKind, on: boolean): void {
  getRemoteBridge().setScreens(presence.set(kind, on));
}

/** The operator renderer reloaded or crashed: no screen is mounted any more. */
export function resetRemotePresence(): void {
  const screens = presence.reset();
  if (bridge) bridge.setScreens(screens);
}

/** Operator LiveSessionState → reduced phone state (projection + dedupe in the bridge). */
export function updateRemotePhoto(state: unknown): void {
  getRemoteBridge().updatePhoto(state);
}
