import type { LiveCommand, LiveSessionPhase, LiveSessionState } from '@shared/types/live';

/**
 * Operator ↔ public screen live link over BroadcastChannel 'pbs-live' (final spec §9),
 * the browser twin of the desktop broadcastLive (src/main/publicWindow.ts):
 * - 'state': the operator's session state; the last one is kept and replayed.
 * - 'command': start / print / finalize / retake from the public screen.
 * - 'hello' / 'bye': a public screen opened / closed; 'hello' gets the last state back.
 * - 'ping': an operator that just (re)loaded asks open public screens to say hello.
 * - 'close': the operator asks any public screen to close itself (e.g. after an F5
 *   lost the window reference).
 * Like the desktop broadcast, the sending window also hears its own state and
 * commands. Incoming messages are validated; anything malformed is ignored.
 */
export const LIVE_CHANNEL = 'pbs-live';

type LiveMessage =
  | { type: 'state'; state: LiveSessionState }
  | { type: 'command'; command: LiveCommand }
  | { type: 'hello' }
  | { type: 'bye' }
  | { type: 'ping' }
  | { type: 'close' };

export interface LiveChannel {
  publishState(state: LiveSessionState): void;
  sendCommand(command: LiveCommand): void;
  /** Also replays the last known state. Returns an unsubscribe function. */
  onState(callback: (state: LiveSessionState) => void): () => void;
  onCommand(callback: (command: LiveCommand) => void): () => void;
  /** Public screen: announce it opened (the operator answers with the last state). */
  announcePublic(): void;
  /** Public screen: announce it is closing. */
  leavePublic(): void;
  /** Operator: ask open public screens to announce themselves (after a reload). */
  pingPublic(): void;
  /** Operator: ask every public screen to close itself. */
  requestPublicClose(): void;
  onCloseRequest(callback: () => void): () => void;
  /** Operator: a public screen said hello and has not said bye. */
  publicPresent(): boolean;
  /**
   * Operator: forget that presence. A public screen that dies without 'bye' (a
   * crashed renderer) would otherwise count as open forever; one that is really
   * still open says hello again on the next ping.
   */
  forgetPublic(): void;
  /** Operator: called each time a public screen says hello. Returns an unsubscribe function. */
  onPublicHello(callback: () => void): () => void;
  close(): void;
}

/**
 * Exhaustive on purpose: a phase or command added to @shared/types/live breaks
 * typecheck:pwa here instead of being dropped silently by the public screen.
 */
const COMMANDS: Readonly<Record<LiveCommand, true>> = { start: true, print: true, finalize: true, retake: true };
const PHASES: Readonly<Record<LiveSessionPhase, true>> = {
  idle: true,
  countdown: true,
  capturing: true,
  flash: true,
  composing: true,
  review: true
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

export const isLiveCommand = (value: unknown): value is LiveCommand =>
  typeof value === 'string' && Object.prototype.hasOwnProperty.call(COMMANDS, value);

function isLiveState(value: unknown): value is LiveSessionState {
  return (
    isRecord(value) &&
    typeof value.phase === 'string' &&
    Object.prototype.hasOwnProperty.call(PHASES, value.phase) &&
    typeof value.photoIndex === 'number' &&
    typeof value.photoCount === 'number'
  );
}

function parse(data: unknown): LiveMessage | null {
  if (!isRecord(data)) return null;
  switch (data.type) {
    case 'state':
      return isLiveState(data.state) ? { type: 'state', state: data.state } : null;
    case 'command':
      return isLiveCommand(data.command) ? { type: 'command', command: data.command } : null;
    case 'hello':
    case 'bye':
    case 'ping':
    case 'close':
      return { type: data.type };
    default:
      return null;
  }
}

function openBroadcast(name: string): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  const channel = new BroadcastChannel(name);
  // Node (specs) only: do not keep the process alive for an idle channel.
  (channel as BroadcastChannel & { unref?: () => void }).unref?.();
  return channel;
}

/** Calls every listener; one failing listener never stops the others. */
function emit<T>(listeners: ReadonlySet<(value: T) => void>, value: T): void {
  for (const listener of [...listeners]) {
    try {
      listener(value);
    } catch {
      // A screen's handler error must not break the live link.
    }
  }
}

export function createLiveChannel(name: string = LIVE_CHANNEL): LiveChannel {
  const broadcast = openBroadcast(name);
  const stateListeners = new Set<(state: LiveSessionState) => void>();
  const commandListeners = new Set<(command: LiveCommand) => void>();
  const closeListeners = new Set<() => void>();
  const helloListeners = new Set<() => void>();
  let lastState: LiveSessionState | null = null;
  let publishedHere = false;
  let publicSeen = false;
  let announced = false;

  const post = (message: LiveMessage): void => broadcast?.postMessage(message);
  // Desktop IPC answers asynchronously; keep that for the sender's own listeners too.
  const later = (fn: () => void): void => queueMicrotask(fn);

  const receive = (message: LiveMessage): void => {
    if (message.type === 'state') {
      lastState = message.state;
      emit(stateListeners, message.state);
    } else if (message.type === 'command') {
      emit(commandListeners, message.command);
    } else if (message.type === 'hello') {
      publicSeen = true;
      emit(helloListeners, undefined);
      if (publishedHere && lastState) post({ type: 'state', state: lastState });
    } else if (message.type === 'bye') {
      publicSeen = false;
    } else if (message.type === 'ping') {
      if (announced) post({ type: 'hello' });
    } else {
      emit(closeListeners, undefined);
    }
  };

  if (broadcast) {
    broadcast.onmessage = (event: MessageEvent) => {
      const message = parse(event.data);
      if (message) receive(message);
    };
  }

  return {
    publishState(state) {
      lastState = state;
      publishedHere = true;
      post({ type: 'state', state });
      later(() => emit(stateListeners, state));
    },
    sendCommand(command) {
      if (!isLiveCommand(command)) return;
      post({ type: 'command', command });
      later(() => emit(commandListeners, command));
    },
    onState(callback) {
      stateListeners.add(callback);
      const known = lastState;
      if (known) later(() => stateListeners.has(callback) && callback(known));
      return () => void stateListeners.delete(callback);
    },
    onCommand(callback) {
      commandListeners.add(callback);
      return () => void commandListeners.delete(callback);
    },
    announcePublic() {
      announced = true;
      post({ type: 'hello' });
    },
    leavePublic() {
      announced = false;
      post({ type: 'bye' });
    },
    pingPublic: () => post({ type: 'ping' }),
    requestPublicClose: () => post({ type: 'close' }),
    onCloseRequest(callback) {
      const listener = (): void => callback();
      closeListeners.add(listener);
      return () => void closeListeners.delete(listener);
    },
    publicPresent: () => publicSeen,
    forgetPublic() {
      publicSeen = false;
    },
    onPublicHello(callback) {
      const listener = (): void => callback();
      helloListeners.add(listener);
      return () => void helloListeners.delete(listener);
    },
    close() {
      stateListeners.clear();
      commandListeners.clear();
      closeListeners.clear();
      helloListeners.clear();
      broadcast?.close();
    }
  };
}

let shared: LiveChannel | null = null;

/** This window's live channel (one per page, created on first use). */
export function liveChannel(): LiveChannel {
  shared ??= createLiveChannel();
  return shared;
}
