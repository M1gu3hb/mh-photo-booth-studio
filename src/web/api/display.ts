import type { PhotoBoothApi } from '@shared/types/api';
import type { RemoteConnectionInfo } from '@shared/types/remote';
import { isSecondaryOperator } from '../display/operatorLock';
import { closePublic, isPublicOpen, openPublic } from '../display/publicWindow';
import { liveChannel } from '../live/channel';
import { notYetMethod } from './notYet';
import { run } from './run';

/**
 * display, live and remote (final spec §9). None of them needs the database, so they
 * do not wait for it: openPublic must reach window.open inside the click.
 */

export const REMOTE_MESSAGE = 'El control remoto por celular solo está en la app de escritorio.';

/** REMOTE_DEFAULT_PORT of src/main/services/remote/RemoteBridge.ts (a Node module the browser cannot import). */
const REMOTE_DEFAULT_PORT = 41890;

/** What the desktop RemoteBridge.getInfo answers while the LAN server is stopped. */
export const REMOTE_STOPPED: RemoteConnectionInfo = {
  running: false,
  port: REMOTE_DEFAULT_PORT,
  pin: null,
  addresses: [],
  primaryUrl: null,
  qrDataUrl: null,
  clients: 0
};

export function displayApi(): PhotoBoothApi['display'] {
  return {
    openPublic: () => run('app', async () => ({ open: await openPublic() })),
    closePublic: () => run('app', () => ({ open: closePublic() })),
    isPublicOpen: () => run('app', () => ({ open: isPublicOpen() }))
  };
}

/**
 * A second operator window (the app opened twice) neither publishes its state nor
 * obeys the public screen's commands: only the window holding the operator lock
 * drives the guests (see display/operatorLock.ts). The public screen never claims it.
 */
export function liveApi(): PhotoBoothApi['live'] {
  return {
    publishState: (state) =>
      run('app', () => {
        if (!isSecondaryOperator()) liveChannel().publishState(state);
        return { ok: true } as const;
      }),
    sendCommand: (command) =>
      run('app', () => {
        liveChannel().sendCommand(command);
        return { ok: true } as const;
      }),
    onState: (callback) => liveChannel().onState(callback),
    onCommand: (callback) =>
      liveChannel().onCommand((command) => {
        if (!isSecondaryOperator()) callback(command);
      })
  };
}

/** The phone remote needs a LAN server, which a browser cannot run. */
export function remoteApi(): PhotoBoothApi['remote'] {
  return {
    start: notYetMethod('remote', 'start', REMOTE_MESSAGE),
    stop: notYetMethod('remote', 'stop', REMOTE_MESSAGE),
    getInfo: () => run('remote', () => ({ ...REMOTE_STOPPED })),
    onInfo: () => () => undefined
  };
}
