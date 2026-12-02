import type { DiagnosticsCheck, DiagnosticsReport } from '@shared/types/diagnostics';
import { appInfo } from '../api/core';
import { DATA_ROOT_LABEL } from '../config';
import type { WebContext } from '../context';
import { readRingLog, type RingLogEntry } from '../logging/ringLog';
import { CHROME_PRINTER } from '../print/printService';
import { NOT_PERSISTENT_TEXT } from '../pwa/persistence';
import { pendingUploadCount } from '../web/pendingUploads';
import { browserProbes, type WebProbes } from './probes';

export type { WebProbes } from './probes';

/**
 * diagnostics.run for the browser (final spec §5): the desktop DiagnosticsReport
 * shape with the checks that matter in a PWA. No PII: no event names in errors,
 * never the API key. Every probe may fail (another browser): the check then warns.
 */

const GB = 1024 ** 3;
/** Below this the operator is warned (about 130 sessions at 8–15 MB each). */
export const FREE_SPACE_OK_BYTES = 2 * GB;
const FREE_SPACE_MIN_BYTES = 0.2 * GB;

const gb = (bytes: number): string => `${(bytes / GB).toFixed(1)} GB`;
const logLine = (entry: RingLogEntry): string => `${entry.timestamp} [${entry.module}] ${entry.code}: ${entry.userMessage}`;

function spaceCheck(free: number, total: number, known: boolean): DiagnosticsCheck {
  const status = !known ? 'warn' : free > FREE_SPACE_OK_BYTES ? 'ok' : free > FREE_SPACE_MIN_BYTES ? 'warn' : 'error';
  const detail = known ? `${gb(free)} libres de ${gb(total)}` : 'El navegador no informa el espacio.';
  return { key: 'space', label: 'Espacio libre', status, detail };
}

function cameraCheck(kind: string, permission: PermissionState | null, label: string): DiagnosticsCheck {
  const base = { key: 'camera', label: 'Permiso de cámara' };
  if (kind === 'mock') return { ...base, status: 'warn', detail: 'Cámara simulada (mock): no usa la cámara real.' };
  if (permission === 'granted') return { ...base, status: 'ok', detail: `Permitida · ${label}` };
  if (permission === 'denied') {
    return { ...base, status: 'error', detail: 'Bloqueada: permite la cámara en el candado junto a la dirección y recarga.' };
  }
  return { ...base, status: 'warn', detail: 'Se pedirá al abrir la cámara: elige "Permitir siempre".' };
}

/**
 * The public screen lands on the TV only with the 'window-management' permission;
 * the browser asks for it the first time Modo evento opens that screen, so this row
 * tells the operator to grant it during setup, not in front of the guests.
 */
function screensCheck(permission: PermissionState | null): DiagnosticsCheck {
  const base = { key: 'screens', label: 'Pantalla del público en la TV' };
  if (permission === 'granted') return { ...base, status: 'ok', detail: 'Permitido: se abre sola en la segunda pantalla.' };
  if (permission === 'denied') {
    return { ...base, status: 'warn', detail: 'Bloqueado: se abrirá en esta pantalla y habrá que arrastrarla a la TV. Permite "Administrar ventanas" en el candado junto a la dirección.' };
  }
  if (permission === 'prompt') {
    return { ...base, status: 'warn', detail: 'Sin permiso aún: si usarás una TV, conéctala, entra una vez al Modo evento antes del evento y elige Permitir.' };
  }
  return { ...base, status: 'warn', detail: 'Este navegador no la coloca en la TV: arrástrala a mano (usa Chrome o Edge).' };
}

function printerCheck(ctx: WebContext): DiagnosticsCheck {
  const settings = ctx.settings.getPrintSettings();
  const base = { key: 'printer', label: 'Impresora' };
  if (settings.method !== 'windows' || !settings.printerName?.trim()) {
    return { ...base, status: 'warn', detail: 'Solo se guarda la hoja como imagen (no se imprime). Elige la impresora en Configuración → Impresora.' };
  }
  return { ...base, status: 'ok', detail: `${CHROME_PRINTER.displayName} · Chrome pide confirmar salvo con --kiosk-printing` };
}

async function eventCheck(ctx: WebContext): Promise<DiagnosticsCheck> {
  const active = await ctx.events.getActive();
  const base = { key: 'event', label: 'Evento activo' };
  if (!active) return { ...base, status: 'warn', detail: 'Sin evento activo' };
  return active.templateId
    ? { ...base, status: 'ok', detail: active.name }
    : { ...base, status: 'warn', detail: `${active.name} · falta plantilla` };
}

function webCheck(ctx: WebContext): DiagnosticsCheck {
  const { siteUrl, apiKey } = ctx.web.getConfig();
  const base = { key: 'web', label: 'Página web' };
  if (!siteUrl) return { ...base, status: 'warn', detail: 'Sin configurar (Página web).' };
  const host = siteUrl.replace(/^https?:\/\//, '');
  return apiKey
    ? { ...base, status: 'ok', detail: `Configurada · ${host}` }
    : { ...base, status: 'warn', detail: `Falta la clave UPLOAD_API_KEY · ${host}` };
}

function uploadsCheck(pending: number): DiagnosticsCheck {
  return pending === 0
    ? { key: 'uploads', label: 'Subidas pendientes', status: 'ok', detail: 'Ninguna' }
    : { key: 'uploads', label: 'Subidas pendientes', status: 'warn', detail: `${pending} pendiente(s): se suben solas al haber internet.` };
}

/** The configured camera's label from the device list, else the saved one. */
function cameraLabelOf(ctx: WebContext, inputs: Array<{ deviceId: string; label: string }>): string {
  const camera = ctx.settings.getCameraConfig();
  if (camera.kind === 'mock') return 'Simulada';
  const device = inputs.find((input) => input.deviceId === camera.deviceId) ?? (camera.deviceId ? undefined : inputs[0]);
  return device?.label || camera.label || 'Predeterminada';
}

async function counts(ctx: WebContext): Promise<DiagnosticsReport['counts']> {
  const [events, templates, sessions] = await Promise.all([
    ctx.db.countFromIndex('events', 'status', 'active'),
    ctx.db.getAll('templates').then((rows) => rows.filter((row) => row.isArchived === 0).length),
    ctx.db.count('sessions')
  ]);
  return { events, templates, sessions };
}

export async function runWebDiagnostics(ctx: WebContext, probes: WebProbes = browserProbes): Promise<DiagnosticsReport> {
  const info = appInfo();
  const [estimate, persisted, permission, screens, inputs, offlineReady, pending, event, totals] = await Promise.all([
    probes.estimate(),
    probes.persisted(),
    probes.cameraPermission(),
    probes.screenPermission(),
    probes.videoInputs(),
    probes.offlineReady(),
    pendingUploadCount(ctx.db),
    eventCheck(ctx),
    counts(ctx)
  ]);
  const total = estimate?.quota ?? 0;
  const free = Math.max(0, total - (estimate?.usage ?? 0));
  const cameraLabel = cameraLabelOf(ctx, inputs);
  const online = probes.online();
  const checks: DiagnosticsCheck[] = [
    { key: 'build', label: 'Versión de la app', status: 'ok', detail: `${info.version} · ${__PBS_BUILD_ID__}` },
    persisted
      ? { key: 'persist', label: 'Almacenamiento persistente', status: 'ok', detail: 'Activado: el navegador no borrará los datos.' }
      : { key: 'persist', label: 'Almacenamiento persistente', status: 'warn', detail: NOT_PERSISTENT_TEXT },
    spaceCheck(free, total, estimate !== null),
    offlineReady
      ? { key: 'offline', label: 'Modo sin conexión', status: 'ok', detail: 'Listo: la app abre sin internet.' }
      : { key: 'offline', label: 'Modo sin conexión', status: 'warn', detail: 'Aún no: abre la app una vez con internet y recarga.' },
    online
      ? { key: 'online', label: 'Conexión', status: 'ok', detail: 'Con internet' }
      : { key: 'online', label: 'Conexión', status: 'warn', detail: 'Sin internet: las fotos se guardan y se suben después.' },
    cameraCheck(ctx.settings.getCameraConfig().kind, permission, cameraLabel),
    screensCheck(screens),
    printerCheck(ctx),
    event,
    webCheck(ctx),
    uploadsCheck(pending)
  ];
  return {
    generatedAt: new Date().toISOString(),
    version: info.version,
    platform: info.platform,
    environment: info.environment,
    dataRoot: DATA_ROOT_LABEL,
    diskFreeBytes: free,
    diskTotalBytes: total,
    counts: totals,
    printers: [CHROME_PRINTER.displayName],
    cameraLabel,
    checks,
    recentErrors: readRingLog().slice(-10).reverse().map(logLine)
  };
}
