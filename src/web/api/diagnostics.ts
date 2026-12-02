import type { PhotoBoothApi } from '@shared/types/api';
import type { ContextProvider } from '../context';
import { basicReport, buildDiagnosticsZip, diagnosticsFileName, type ReportSource } from '../diagnostics/diagnosticsExport';
import { saveFile } from '../files/pickers';
import { callAfter } from './call';
import { notYetMethod } from './notYet';

/**
 * diagnostics.* — export now; run (the live board with the web checks) arrives with
 * the PWA shell stage and then also feeds the exported report through `report`.
 */
export function diagnosticsApi(provide: ContextProvider, report: ReportSource = basicReport): PhotoBoothApi['diagnostics'] {
  return {
    run: notYetMethod('diagnostics', 'run'),
    export: () => {
      // The save dialog opens synchronously, inside the click's user activation.
      const saved = saveFile(diagnosticsFileName(), 'application/zip', async () =>
        buildDiagnosticsZip(await provide(), report)
      );
      return callAfter(saved, provide, 'diagnostics', (name) => name);
    }
  };
}
