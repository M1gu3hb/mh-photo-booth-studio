import type { WebRetryResult } from '@shared/types/web';

function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : `${n} ${many}`;
}

/**
 * Toast text for "Reintentar pendientes" (MAIN-04): what was re-sent, what was
 * only cleared (no upload), what was still uploading and what was left because
 * the connection dropped.
 */
export function webRetrySummary(result: WebRetryResult): string {
  const parts = [
    result.retried === 0
      ? 'No había subidas para reintentar'
      : `${result.succeeded}/${result.retried} subidas completadas`
  ];
  if (result.cleaned > 0) {
    parts.push(plural(result.cleaned, '1 registro viejo se limpió', 'registros viejos se limpiaron'));
  }
  if (result.inFlight > 0) {
    parts.push(
      plural(result.inFlight, '1 seguía subiéndose (no se tocó)', 'seguían subiéndose (no se tocaron)')
    );
  }
  if (result.skippedOffline > 0) {
    parts.push(
      plural(
        result.skippedOffline,
        '1 quedó pendiente: revisa el internet y reintenta',
        'quedaron pendientes: revisa el internet y reintenta'
      )
    );
  }
  return parts.join(' · ');
}
