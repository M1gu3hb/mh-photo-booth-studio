import { REMOTE_DEFAULT_PORT } from '@shared/constants/remote';
import { AppError } from '@shared/errors/appError';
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

/**
 * What the desktop RemoteBridge.getInfo answers while the LAN server is stopped
 * (a browser sees no LAN addresses, so those lists are empty).
 */
export const REMOTE_STOPPED: RemoteConnectionInfo = {
  running: false,
  port: REMOTE_DEFAULT_PORT,
  pin: null,
  addresses: [],
  endpoints: [],
  primaryUrl: null,
  qrDataUrl: null,
  clients: 0,
  failedAttempts10min: 0,
  lockedAddresses: 0
};

/** isCommandId of src/main/services/remote/protocol.ts (that file is not on the import fence's allow-list). */
const COMMAND_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** isPlainObject of the same file: toVideoState refuses anything else (REMOTE_BAD_PAYLOAD). */
const isPlainObject = (value: unknown): boolean => typeof value === 'object' && value !== null && !Array.isArray(value);

/** badPayload of src/main/ipc/remote.handlers.ts. */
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

const accepted = { ok: true } as const;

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

/**
 * The phone remote needs a LAN server, which a browser cannot run: start/stop
 * explain that, and everything else behaves like the desktop with the remote off
 * (no phone ever connects, so no command or alert arrives; acks, presence, video
 * state and notices are accepted and dropped). ack, setPresence and publishVideoState
 * keep the desktop payload checks (the desktop validates the video state even with the
 * remote off); notice never fails on the desktop either.
 */
export function remoteApi(): PhotoBoothApi['remote'] {
  return {
    start: notYetMethod('remote', 'start', REMOTE_MESSAGE),
    stop: notYetMethod('remote', 'stop', REMOTE_MESSAGE),
    getInfo: () => run('remote', () => ({ ...REMOTE_STOPPED })),
    onInfo: () => () => undefined,
    onCommand: () => () => undefined,
    onAlert: () => () => undefined,
    ack: (id, ok) =>
      run('remote', () => {
        if (typeof id !== 'string' || !COMMAND_ID_RE.test(id) || typeof ok !== 'boolean') throw badPayload('remote:ack');
        return accepted;
      }),
    setPresence: (kind, on) =>
      run('remote', () => {
        if ((kind !== 'photo' && kind !== 'video') || typeof on !== 'boolean') throw badPayload('remote:setPresence');
        return accepted;
      }),
    publishVideoState: (state) =>
      run('remote', () => {
        if (!isPlainObject(state)) throw badPayload('remote:publishVideoState');
        return accepted;
      }),
    notice: () => run('remote', () => accepted)
  };
}
