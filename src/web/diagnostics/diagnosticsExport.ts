import type { DiagnosticsReport } from '@shared/types/diagnostics';
import type { WebContext } from '../context';
import { logStoreIdle } from '../logging/logStore';
import { readRingLog } from '../logging/ringLog';
import { zipInMemory } from '../zip/zipWriter';
import { runWebDiagnostics } from './webDiagnostics';

/**
 * diagnostics.export for the browser: diagnostics_<date>.zip with diagnostics.json
 * (the diagnostics.run report + the build id) and logs.json (the persisted error
 * ring: timestamp, code, module and userMessage only — never photos, names, keys or folios).
 */

/** Produces the report written to diagnostics.json. */
export type ReportSource = (ctx: WebContext) => Promise<DiagnosticsReport>;

/** diagnostics_<YYYY-MM-DD>.zip, as the desktop save dialog names it. */
export const diagnosticsFileName = (now = new Date()): string => `diagnostics_${now.toISOString().slice(0, 10)}.zip`;

export async function buildDiagnosticsZip(
  ctx: WebContext,
  report: ReportSource = (context) => runWebDiagnostics(context)
): Promise<Blob> {
  await logStoreIdle();
  const diagnostics = { ...(await report(ctx)), buildId: __PBS_BUILD_ID__ };
  return zipInMemory([
    ['diagnostics.json', JSON.stringify(diagnostics, null, 2)],
    ['logs.json', JSON.stringify(readRingLog(), null, 2)]
  ]);
}
