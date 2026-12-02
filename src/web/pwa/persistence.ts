import { hideBanner, showActionBanner } from './banner';
import { watchAdminRoute } from './routes';

export const PERSIST_BANNER_ID = 'pbs-persist';
export const NOT_PERSISTENT_TEXT = 'El almacenamiento no es persistente: instala la app y exporta el evento';

/**
 * Asks the browser to keep this origin's data (final spec §4): without it Chrome may
 * evict IndexedDB — the photos — under disk pressure. Chrome grants it to installed
 * apps without a prompt. null when the browser has no Storage API.
 */
export async function requestPersistence(): Promise<boolean | null> {
  try {
    if (await navigator.storage.persisted()) return true;
    return await navigator.storage.persist();
  } catch {
    return null;
  }
}

/** Asks at boot and when the app is installed; warns on admin screens while it is not granted. */
export function startPersistence(): void {
  let persistent: boolean | null = null;
  let admin = true;
  let dismissed = false;

  const render = (): void => {
    if (persistent === false && admin && !dismissed) {
      showActionBanner(PERSIST_BANNER_ID, NOT_PERSISTENT_TEXT, { label: 'Entendido', onClick: dismiss }, 'warn');
    } else {
      hideBanner(PERSIST_BANNER_ID);
    }
  };
  function dismiss(): void {
    dismissed = true;
    render();
  }
  const ask = (): void => {
    void requestPersistence().then((granted) => {
      persistent = granted;
      render();
    });
  };

  watchAdminRoute((isAdmin) => {
    admin = isAdmin;
    render();
  });
  window.addEventListener('appinstalled', () => {
    dismissed = false;
    ask();
  });
  ask();
}
