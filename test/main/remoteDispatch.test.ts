import { describe, it, expect } from 'vitest';
import { makeRemoteDispatch } from '../../src/main/services/remote/dispatch';
import { RemotePresence } from '../../src/main/services/remote/presence';
import { IPC_CHANNELS } from '../../src/shared/constants/ipc';

interface Sent {
  channel: string;
  payload: unknown;
}

function setup(operatorAlive = true): {
  presence: RemotePresence;
  sent: Sent[];
  dispatch: ReturnType<typeof makeRemoteDispatch>;
} {
  const presence = new RemotePresence();
  const sent: Sent[] = [];
  const dispatch = makeRemoteDispatch(presence, (channel, payload) => {
    if (!operatorAlive) return false;
    sent.push({ channel, payload });
    return true;
  });
  return { presence, sent, dispatch };
}

describe('makeRemoteDispatch (REM-09)', () => {
  it('refuses a command whose screen is not open, without sending anything', () => {
    const { sent, dispatch } = setup();
    expect(dispatch({ id: 'r1', command: 'photo.start' })).toEqual({
      delivered: false,
      reason: 'Abre Sesión de fotos en la PC'
    });
    expect(dispatch({ id: 'r2', command: 'video.start' })).toEqual({
      delivered: false,
      reason: 'Abre Videos en la PC'
    });
    expect(sent).toEqual([]);
  });

  it('delivers once, on remote:command to the operator sender only, while the screen is open', () => {
    const { presence, sent, dispatch } = setup();
    presence.set('photo', true);
    expect(dispatch({ id: 'r3', command: 'photo.print' })).toEqual({ delivered: true });
    expect(sent).toEqual([{ channel: IPC_CHANNELS.remote.commandChannel, payload: { id: 'r3', command: 'photo.print' } }]);
    // The photo screen does not open the video commands.
    expect(dispatch({ id: 'r4', command: 'video.stop' }).delivered).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it('answers "La PC no respondió" when there is no operator window to deliver to', () => {
    const { presence, dispatch } = setup(false);
    presence.set('video', true);
    expect(dispatch({ id: 'r5', command: 'video.start' })).toEqual({
      delivered: false,
      reason: 'La PC no respondió'
    });
  });
});
