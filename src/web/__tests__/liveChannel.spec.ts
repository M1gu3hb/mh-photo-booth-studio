import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveCommand, LiveSessionState } from '@shared/types/live';
import { createLiveChannel, type LiveChannel } from '../live/channel';

/**
 * Operator ↔ public screen over BroadcastChannel 'pbs-live' (final spec §9): two
 * channel objects stand for the two windows. Like the desktop broadcast, a window
 * also hears its own messages; a late public screen gets the last state.
 */

const STATE: LiveSessionState = {
  phase: 'countdown',
  photoIndex: 1,
  photoCount: 3,
  countdown: 2,
  poseText: 'Sonrían',
  autoMode: true,
  eventName: 'Boda',
  qrDataUrl: 'data:image/png;base64,AAAA',
  folio: 'F-1',
  publishStatus: 'done',
  qrInsteadOfPrint: false,
  printStatus: 'idle',
  cameraDeviceId: null,
  mirrored: true,
  rotation: 0,
  zoom: 1
};

describe('live channel', () => {
  let name: string;
  let operator: LiveChannel;
  let screen: LiveChannel;
  const opened: LiveChannel[] = [];
  const open = (): LiveChannel => {
    const channel = createLiveChannel(name);
    opened.push(channel);
    return channel;
  };

  beforeEach(() => {
    name = `pbs-live-test-${randomUUID()}`;
    operator = open();
    screen = open();
  });

  afterEach(() => {
    for (const channel of opened.splice(0)) channel.close();
  });

  it('carries the operator state to the public screen, and to the operator itself like the desktop broadcast', async () => {
    const onScreen = vi.fn();
    const onOperator = vi.fn();
    screen.onState(onScreen);
    operator.onState(onOperator);
    operator.publishState(STATE);
    await vi.waitFor(() => expect(onScreen).toHaveBeenCalledWith(STATE));
    await vi.waitFor(() => expect(onOperator).toHaveBeenCalledWith(STATE));
    expect(onScreen).toHaveBeenCalledTimes(1);
  });

  it('carries public-screen commands to the operator', async () => {
    const onCommand = vi.fn();
    operator.onCommand(onCommand);
    const commands: LiveCommand[] = ['start', 'print', 'finalize', 'retake'];
    for (const command of commands) screen.sendCommand(command);
    await vi.waitFor(() => expect(onCommand.mock.calls.map(([c]) => c)).toEqual(commands));
  });

  it('replays the last state to a public screen that opens later (hello → last state)', async () => {
    operator.publishState(STATE);
    const late = open();
    const onLate = vi.fn();
    late.announcePublic();
    late.onState(onLate);
    await vi.waitFor(() => expect(onLate).toHaveBeenCalledWith(STATE));
  });

  it('replays the last known state to a subscriber that attaches after it arrived', async () => {
    const first = vi.fn();
    screen.onState(first);
    operator.publishState(STATE);
    await vi.waitFor(() => expect(first).toHaveBeenCalled());
    const second = vi.fn();
    screen.onState(second);
    await vi.waitFor(() => expect(second).toHaveBeenCalledWith(STATE));
  });

  it('stops delivering after unsubscribe', async () => {
    const onState = vi.fn();
    const onCommand = vi.fn();
    const stopState = screen.onState(onState);
    const stopCommand = operator.onCommand(onCommand);
    stopState();
    stopCommand();
    operator.publishState(STATE);
    screen.sendCommand('start');
    const probe = vi.fn();
    screen.onState(probe);
    await vi.waitFor(() => expect(probe).toHaveBeenCalled());
    expect(onState).not.toHaveBeenCalled();
    expect(onCommand).not.toHaveBeenCalled();
  });

  it('ignores malformed messages from the channel', async () => {
    const onState = vi.fn();
    const onCommand = vi.fn();
    operator.onCommand(onCommand);
    screen.onState(onState);
    const raw = new BroadcastChannel(name);
    for (const junk of [null, 'start', { type: 'command', command: 'format-disk' }, { type: 'state', state: 'x' }, { type: 'state' }]) {
      raw.postMessage(junk);
    }
    raw.close();
    operator.publishState(STATE);
    await vi.waitFor(() => expect(onState).toHaveBeenCalledWith(STATE));
    expect(onState).toHaveBeenCalledTimes(1);
    expect(onCommand).not.toHaveBeenCalled();
  });

  it('tracks whether a public screen is open and can ask it to close', async () => {
    expect(operator.publicPresent()).toBe(false);
    screen.announcePublic();
    await vi.waitFor(() => expect(operator.publicPresent()).toBe(true));
    const onClose = vi.fn();
    screen.onCloseRequest(onClose);
    operator.requestPublicClose();
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    screen.leavePublic();
    await vi.waitFor(() => expect(operator.publicPresent()).toBe(false));
  });

  it('forgets a public screen that never said bye; one that is still open answers the next ping', async () => {
    screen.announcePublic();
    await vi.waitFor(() => expect(operator.publicPresent()).toBe(true));
    operator.forgetPublic();
    expect(operator.publicPresent()).toBe(false);
    operator.pingPublic();
    await vi.waitFor(() => expect(operator.publicPresent()).toBe(true));
  });

  it('carries every session phase to the public screen', async () => {
    const phases: LiveSessionState['phase'][] = ['idle', 'countdown', 'capturing', 'flash', 'composing', 'review'];
    const seen: string[] = [];
    screen.onState((state) => seen.push(state.phase));
    for (const phase of phases) operator.publishState({ ...STATE, phase });
    await vi.waitFor(() => expect(seen).toEqual(phases));
  });

  it('an operator that reloads finds the public screen that is already open (ping → hello)', async () => {
    screen.announcePublic();
    const reloaded = open();
    expect(reloaded.publicPresent()).toBe(false);
    reloaded.pingPublic();
    await vi.waitFor(() => expect(reloaded.publicPresent()).toBe(true));
  });
});
