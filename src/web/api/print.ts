import type { PhotoBoothApi } from '@shared/types/api';
import type { ContextProvider } from '../context';
import { asPrintRequest, asSettingsPatch, asTestRequest, requirePrintArg } from '../print/printRequest';
import { call } from './call';

/** print.* — port of src/main/ipc/print.handlers.ts over WebPrintService and the real SettingsService. */
export function printApi(provide: ContextProvider): PhotoBoothApi['print'] {
  return {
    getSettings: () => call(provide, 'print', (ctx) => ctx.settings.getPrintSettings()),
    setSettings: (patch) => call(provide, 'print', (ctx) => ctx.settings.setPrintSettings(asSettingsPatch(patch))),
    printTest: (request) => call(provide, 'print', (ctx) => ctx.print.printTest(asTestRequest(request))),
    listPrinters: () => call(provide, 'print', (ctx) => ctx.print.listPrinters()),
    // The browser cannot look printers up: any named printer means "Chrome's printer".
    test: (name) =>
      call(provide, 'print', () => {
        requirePrintArg(name, 'printerName');
        return true;
      }),
    print: (request) => call(provide, 'print', (ctx) => ctx.print.print(asPrintRequest(request))),
    retry: (jobId) => call(provide, 'print', (ctx) => ctx.print.retry(requirePrintArg(jobId, 'jobId'))),
    listJobs: (eventId) => call(provide, 'print', (ctx) => ctx.print.listJobs(requirePrintArg(eventId, 'eventId')))
  };
}
