import type { DiagnosticsReport } from '@shared/types/diagnostics';
import { appInfo } from '../api/core';
import { DATA_ROOT_LABEL } from '../config';
import type { WebContext } from '../context';
import { logStoreIdle } from '../logging/logStore';
import { readRingLog, type RingLogEntry } from '../logging/ringLog';
import { CHROME_PRINTER } from '../print/printService';
import { zipInMemory } from '../zip/zipWriter';

/**
 * diagnostics.export for the browser: diagnostics_<date>.zip with diagnostics.json
 * (the report + the build id) and logs.json (the persisted error ring: timestamp,
 * code, module and userMessage only — never photos, names, keys or folios).
 */

/** Produces the report written to diagnostics.json. */
export type ReportSource = (ctx: WebContext) => Promise<DiagnosticsReport>;

async function storageEstimate(): Promise<{ free: number; total: number }> {
  try {
    const estimate = await navigator.storage.estimate();
    const total = estimate.quota ?? 0;
    return { free: Math.max(0, total - (estimate.usage ?? 0)), total };
  } catch {
    return { free: 0, total: 0 };
  }
}

const logLine = (entry: RingLogEntry): string => `${entry.timestamp} [${entry.module}] ${entry.code}: ${entry.userMessage}`;

/**
 * The report fields the export can fill on its own. The board's live checks come
 * with diagnostics.run (S5), which replaces this source.
 */
export const basicReport: ReportSource = async (ctx) => {
  const info = appInfo();
  const [disk, events, templates, sessions] = await Promise.all([
    storageEstimate(),
    ctx.db.countFromIndex('events', 'status', 'active'),
    ctx.db.getAll('templates').then((rows) => rows.filter((row) => row.isArchived === 0).length),
    ctx.db.count('sessions')
  ]);
  const camera = ctx.settings.getCameraConfig();
  return {
    generatedAt: new Date().toISOString(),
    version: info.version,
    platform: info.platform,
    environment: info.environment,
    dataRoot: DATA_ROOT_LABEL,
    diskFreeBytes: disk.free,
    diskTotalBytes: disk.total,
    counts: { events, templates, sessions },
    printers: [CHROME_PRINTER.displayName],
    cameraLabel: camera.label ?? (camera.kind === 'mock' ? 'Simulada' : 'Predeterminada'),
    checks: [],
    recentErrors: readRingLog().slice(-10).reverse().map(logLine)
  };
};

/** diagnostics_<YYYY-MM-DD>.zip, as the desktop save dialog names it. */
export const diagnosticsFileName = (now = new Date()): string => `diagnostics_${now.toISOString().slice(0, 10)}.zip`;

export async function buildDiagnosticsZip(ctx: WebContext, report: ReportSource = basicReport): Promise<Blob> {
  await logStoreIdle();
  const diagnostics = { ...(await report(ctx)), buildId: __PBS_BUILD_ID__ };
  return zipInMemory([
    ['diagnostics.json', JSON.stringify(diagnostics, null, 2)],
    ['logs.json', JSON.stringify(readRingLog(), null, 2)]
  ]);
}
