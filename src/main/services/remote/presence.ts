import type { RemoteScreenKind, RemoteScreens } from '@shared/types/remote';

/**
 * Which operator screens are mounted right now (REM-09). Phone commands of a
 * kind are only delivered while a screen of that kind is mounted. Counted per
 * kind because dual mode mounts both screens and React StrictMode mounts twice.
 */
export class RemotePresence {
  private photo = 0;
  private video = 0;

  /** A screen mounted (`on`) or unmounted; never drops below zero. */
  set(kind: RemoteScreenKind, on: boolean): RemoteScreens {
    const delta = on ? 1 : -1;
    if (kind === 'photo') this.photo = Math.max(0, this.photo + delta);
    else this.video = Math.max(0, this.video + delta);
    return this.screens();
  }

  /** The operator document was replaced or crashed: nothing is mounted. */
  reset(): RemoteScreens {
    this.photo = 0;
    this.video = 0;
    return this.screens();
  }

  has(kind: RemoteScreenKind): boolean {
    return kind === 'photo' ? this.photo > 0 : this.video > 0;
  }

  screens(): RemoteScreens {
    return { photo: this.photo > 0, video: this.video > 0 };
  }
}

/**
 * webContents events after which the operator renderer has no mounted screen
 * and its unmount cleanups never ran: a new document (reload), a crash, or the
 * operator window was closed while the public window keeps the app running
 * ('destroyed': phones then hear "Abre Sesión de fotos en la PC" instead of a
 * stale session whose commands all end in "La PC no respondió").
 *
 * NOT 'did-start-loading': Electron fires it on every hash/pushState navigation
 * too, and the app uses a HashRouter, so it would race with the mount of the
 * screen being opened and wipe its presence ("Abre Sesión de fotos en la PC"
 * while Sesión is open). 'did-navigate' only fires for cross-document loads.
 */
export const RENDERER_RESET_EVENTS = ['did-navigate', 'render-process-gone', 'destroyed'] as const;

export interface RendererEventSource {
  on(event: string, listener: () => void): unknown;
}

/** Calls `reset` whenever the operator renderer is replaced or crashes. */
export function onOperatorRendererReset(contents: RendererEventSource, reset: () => void): void {
  for (const event of RENDERER_RESET_EVENTS) contents.on(event, reset);
}
