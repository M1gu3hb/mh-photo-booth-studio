import type { PhotoBoothApi } from '@shared/types/api';
import type { ContextProvider } from '../context';
import { buildDiagnosticsZip, diagnosticsFileName, type ReportSource } from '../diagnostics/diagnosticsExport';
import { runWebDiagnostics } from '../diagnostics/webDiagnostics';
import { saveFile } from '../files/pickers';
import { call, callAfter } from './call';

/** diagnostics.* — the live board with the web checks (final spec §5) and its .zip export. */
export function diagnosticsApi(
  provide: ContextProvider,
  report: ReportSource = (ctx) => runWebDiagnostics(ctx)
): PhotoBoothApi['diagnostics'] {
  return {
    run: () => call(provide, 'diagnostics', report),
    export: () => {
      // The save dialog opens synchronously, inside the click's user activation.
      const saved = saveFile(diagnosticsFileName(), 'application/zip', async () =>
        buildDiagnosticsZip(await provide(), report)
      );
      return callAfter(saved, provide, 'diagnostics', (name) => name);
    }
  };
}
