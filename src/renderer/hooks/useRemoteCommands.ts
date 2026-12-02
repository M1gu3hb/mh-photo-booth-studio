import { useEffect, useRef, type MutableRefObject } from 'react';
import type { RemoteNoticeTone, RemoteScreenKind, RemoteVideoStateInput } from '@shared/types/remote';
import {
  answerRemoteCommand,
  problemNotice,
  type PcProblem,
  type RemoteCommandHandler
} from '@renderer/lib/remote/remoteCommands';

/**
 * Phone remote, operator side (DEC-022). Works in MANUAL and automatic mode
 * alike (REM-02): the phone is the operator, it never goes through the public
 * view's `live:command`.
 *
 * - Subscribes ONCE to `remote:command` and runs the latest handler from
 *   `handlerRef` (the screen refreshes it on every render, like commandRef).
 * - Ignores the other family ('photo.*' vs 'video.*'): in dual mode both
 *   screens are mounted and each answers its own commands.
 * - Acks every command of its family: ok, the rejection reason, or an error.
 * - Presence: while `present` (the screen is mounted AND can work: event,
 *   template / videos on) main delivers commands of this family; when it turns
 *   false or the screen unmounts, the phone hears "Abre … en la PC".
 *
 * Call it BEFORE the hook that publishes the screen's state: main drops a
 * screen's state when its presence goes off, so the state is re-sent after the
 * presence comes back (both effects run in declaration order).
 *
 * IPC failures here are deliberately not surfaced: main answers an un-acked
 * command with "La PC no respondió" after 3 s, which is the operator-facing
 * outcome; a toast on the PC for that would only distract during the event.
 */
export function useRemoteCommands(
  kind: RemoteScreenKind,
  handlerRef: MutableRefObject<RemoteCommandHandler>,
  present: boolean
): void {
  const presentRef = useRef(present);
  useEffect(() => {
    presentRef.current = present;
  }, [present]);

  useEffect(() => {
    const remote = window.photoBooth.remote;
    const ack = (id: string, ok: boolean, reason?: string): void => {
      void remote.ack(id, ok, reason).catch(() => undefined);
    };
    return remote.onCommand((envelope) => {
      answerRemoteCommand(envelope, kind, presentRef.current, (command) => handlerRef.current(command), ack);
    });
  }, [kind, handlerRef]);

  useEffect(() => {
    if (!present) return;
    const remote = window.photoBooth.remote;
    void remote.setPresence(kind, true).catch(() => undefined);
    return () => {
      void remote.setPresence(kind, false).catch(() => undefined);
    };
  }, [kind, present]);
}

/** Mirrors a PC result toast on the phones (dropped by main when the remote is off). */
export function sendRemoteNotice(tone: RemoteNoticeTone, text: string): void {
  void window.photoBooth.remote.notice(tone, text).catch(() => undefined);
}

/**
 * Tells the phones once per new error shown on the PC (a new object each time
 * the screen sets one), so a failure after an accepted phone command is never
 * silent there.
 */
export function useRemoteProblemNotice(problem: PcProblem | null): void {
  useEffect(() => {
    if (!problem) return;
    const notice = problemNotice(problem);
    sendRemoteNotice(notice.tone, notice.text);
  }, [problem]);
}

/**
 * Publishes the Videos screen state for the phones while the screen is
 * present, whenever it changes (and again when presence comes back, since main
 * dropped it). Main validates it field by field and dedupes.
 */
export function useRemoteVideoState(state: RemoteVideoStateInput, present: boolean): void {
  const json = JSON.stringify(state);
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  });
  useEffect(() => {
    if (!present) return;
    void window.photoBooth.remote.publishVideoState(stateRef.current).catch(() => undefined);
  }, [json, present]);
}
