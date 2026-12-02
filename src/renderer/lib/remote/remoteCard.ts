import { REMOTE_DEFAULT_PORT, REMOTE_LIMITS } from '@shared/constants/remote';
import type { RemoteConnectionInfo, RemoteEndpoint } from '@shared/types/remote';

/** Pure texts/choices of Configuración → Control remoto (unit tested). */

export interface RemoteWarning {
  tone: 'warning' | 'danger';
  text: string;
}

export function phonesLabel(count: number): string {
  if (count <= 0) return 'Ningún teléfono conectado';
  return count === 1 ? '1 teléfono conectado' : `${count} teléfonos conectados`;
}

/** The address the operator picked (if it still exists), else the best one. */
export function pickEndpoint(endpoints: readonly RemoteEndpoint[], ip: string | null): RemoteEndpoint | null {
  return endpoints.find((e) => e.ip === ip) ?? endpoints[0] ?? null;
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Problems worth showing while the server runs (none while it is off). */
export function remoteWarnings(info: RemoteConnectionInfo): RemoteWarning[] {
  if (!info.running) return [];
  const warnings: RemoteWarning[] = [];
  if (info.addresses.length === 0) {
    warnings.push({
      tone: 'danger',
      text: 'No se detectó una red Wi-Fi o cable. Conecta la PC a la misma red que el teléfono.'
    });
  }
  const attempts = plural(info.failedAttempts10min, 'intento', 'intentos');
  if (info.lockedAddresses > 0) {
    warnings.push({
      tone: 'danger',
      text:
        `${plural(info.lockedAddresses, 'equipo bloqueado', 'equipos bloqueados')} por PIN incorrecto ` +
        `(${attempts} en 10 min). Si no fuiste tú, alguien en la red está probando PINs: ` +
        'pulsa Desactivar y vuelve a activar para cambiar el PIN.'
    });
  } else if (info.failedAttempts10min > 0) {
    warnings.push({ tone: 'warning', text: `${plural(info.failedAttempts10min, 'intento', 'intentos')} de PIN incorrecto en los últimos 10 minutos.` });
  }
  if (info.clients >= REMOTE_LIMITS.maxAuthedClients) {
    warnings.push({
      tone: 'warning',
      text: `Ya está el máximo de ${REMOTE_LIMITS.maxAuthedClients} teléfonos. Cierra la página en uno para conectar otro.`
    });
  }
  return warnings;
}

export interface RemoteStartErrorView {
  title: string;
  action: string;
  /**
   * The port itself was the problem (another program or a second copy of the
   * app holds it, or Windows reserved it for Hyper-V/WSL): another port works.
   */
  canTryOtherPort: boolean;
}

const PORT_ERROR_CODES: readonly string[] = ['REMOTE_PORT_BUSY', 'REMOTE_PORT_DENIED'];

/** A failed Activar stays on the card (not only a toast) with what to do. */
export function remoteStartError(error: { code: string; userMessage: string; action: string }): RemoteStartErrorView {
  return { title: error.userMessage, action: error.action, canTryOtherPort: PORT_ERROR_CODES.includes(error.code) };
}

/**
 * Ports tried by «Probar otro puerto», far apart so a range Windows reserved
 * around the default one is left behind. The phone gets the port in the QR.
 */
export const REMOTE_FALLBACK_PORTS: readonly number[] = [41891, 42890, 43890, 39890, 45890];

/** The port for the n-th «Probar otro puerto» (0-based; cycles through the list). */
export function fallbackPort(attempt: number): number {
  const n = REMOTE_FALLBACK_PORTS.length;
  const index = ((Math.trunc(attempt) % n) + n) % n;
  return REMOTE_FALLBACK_PORTS[index] ?? REMOTE_DEFAULT_PORT;
}
