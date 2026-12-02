import { watchAdminRoute } from './routes';

/**
 * Small status pill on admin screens (final spec §10): connection, uploads still
 * waiting for the folio website, and free browser storage. Never on guest screens.
 */

export interface PillData {
  online: boolean;
  /** Media not yet on the website; null when unknown (storage not open yet). */
  pending: number | null;
  /** Free bytes of the origin's quota; null when the browser does not tell. */
  freeBytes: number | null;
}

export interface PillItem {
  text: string;
  warn: boolean;
}

const GB = 1024 ** 3;
const LOW_SPACE_BYTES = 2 * GB;
const REFRESH_MS = 30_000;
const PILL_ID = 'pbs-status-pill';

export function pillItems({ online, pending, freeBytes }: PillData): PillItem[] {
  const items: PillItem[] = [{ text: online ? 'En línea' : 'Sin conexión', warn: !online }];
  if (pending !== null) {
    items.push(
      pending === 0
        ? { text: 'Sin subidas pendientes', warn: false }
        : { text: `${pending} ${pending === 1 ? 'subida pendiente' : 'subidas pendientes'}`, warn: true }
    );
  }
  if (freeBytes !== null) {
    items.push({ text: `${(freeBytes / GB).toFixed(1)} GB libres`, warn: freeBytes < LOW_SPACE_BYTES });
  }
  return items;
}

function render(pill: HTMLElement, data: PillData): void {
  const items = pillItems(data).map((item, index) => {
    const span = document.createElement('span');
    span.className = `pbs-pill__item${item.warn ? ' pbs-pill__item--warn' : ''}`;
    if (index === 0) {
      const dot = document.createElement('span');
      dot.className = `pbs-pill__dot${data.online ? '' : ' pbs-pill__dot--offline'}`;
      dot.setAttribute('aria-hidden', 'true');
      span.append(dot);
    }
    span.append(item.text);
    return span;
  });
  pill.replaceChildren(...items);
}

export interface PillSources {
  pending: () => Promise<number>;
  freeBytes: () => Promise<number | null>;
}

/** Mounts the pill and keeps it fresh (network changes, every 30 s, when shown again). */
export function startStatusPill(sources: PillSources): void {
  const pill = document.createElement('div');
  pill.id = PILL_ID;
  pill.className = 'pbs-pill';
  pill.setAttribute('role', 'status');
  pill.setAttribute('aria-label', 'Estado de la app');
  document.body.appendChild(pill);

  const refresh = async (): Promise<void> => {
    if (pill.hidden) return;
    const [pending, freeBytes] = await Promise.all([
      sources.pending().catch(() => null),
      sources.freeBytes().catch(() => null)
    ]);
    render(pill, { online: navigator.onLine, pending, freeBytes });
  };

  watchAdminRoute((isAdmin) => {
    pill.hidden = !isAdmin;
    void refresh();
  });
  window.addEventListener('online', () => void refresh());
  window.addEventListener('offline', () => void refresh());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void refresh();
  });
  window.setInterval(() => void refresh(), REFRESH_MS);
}
