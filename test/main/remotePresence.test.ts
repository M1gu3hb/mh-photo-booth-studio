import { EventEmitter } from 'node:events';
import { describe, it, expect } from 'vitest';
import {
  RENDERER_RESET_EVENTS,
  RemotePresence,
  onOperatorRendererReset
} from '../../src/main/services/remote/presence';

describe('RemotePresence', () => {
  it('counts mounts per kind (dual mode and StrictMode double mounts)', () => {
    const presence = new RemotePresence();
    expect(presence.screens()).toEqual({ photo: false, video: false });
    presence.set('photo', true);
    presence.set('photo', true); // StrictMode mounts twice
    expect(presence.set('photo', false)).toEqual({ photo: true, video: false });
    expect(presence.has('photo')).toBe(true);
    expect(presence.set('video', true)).toEqual({ photo: true, video: true });
    expect(presence.set('photo', false)).toEqual({ photo: false, video: true });
    expect(presence.has('photo')).toBe(false);
    expect(presence.has('video')).toBe(true);
  });

  it('never drops below zero and resets everything', () => {
    const presence = new RemotePresence();
    presence.set('video', false);
    presence.set('video', false);
    expect(presence.set('video', true)).toEqual({ photo: false, video: true });
    presence.set('photo', true);
    expect(presence.reset()).toEqual({ photo: false, video: false });
    expect(presence.has('video')).toBe(false);
  });
});

describe('onOperatorRendererReset', () => {
  function watch(): { contents: EventEmitter; resets: () => number } {
    const contents = new EventEmitter();
    let count = 0;
    onOperatorRendererReset(contents, () => {
      count += 1;
    });
    return { contents, resets: () => count };
  }

  it('resets presence on a reload (new document) and on a renderer crash', () => {
    const { contents, resets } = watch();
    contents.emit('did-navigate');
    expect(resets()).toBe(1);
    contents.emit('render-process-gone');
    expect(resets()).toBe(2);
  });

  it('resets presence when the operator window is closed and its webContents destroyed', () => {
    const { contents, resets } = watch();
    contents.emit('destroyed');
    expect(resets()).toBe(1);
  });

  it('ignores HashRouter navigations, which also fire did-start-loading in Electron', () => {
    const { contents, resets } = watch();
    // Observed in Electron 33: location.hash / pushState emit these three.
    contents.emit('did-start-loading');
    contents.emit('did-navigate-in-page');
    contents.emit('did-stop-loading');
    contents.emit('did-finish-load');
    expect(resets()).toBe(0);
    expect(RENDERER_RESET_EVENTS).not.toContain('did-start-loading');
  });
});
