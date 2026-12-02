import type { PhotoBoothApi } from '@shared/types/api';
import type { ContextProvider } from '../context';
import { requireSessionArg } from '../services/settingsRules';
import { call } from './call';

/**
 * qr.* — port of the QR part of src/main/ipc/sessions.handlers.ts. (sessions and
 * history join this module in a later stage.)
 */
export function qrApi(provide: ContextProvider): PhotoBoothApi['qr'] {
  return {
    validate: (url) => call(provide, 'qr', (ctx) => (typeof url === 'string' ? ctx.qr.validate(url) : false)),
    ensureForEvent: (eventId) =>
      call(provide, 'qr', (ctx) => ctx.qr.ensureForEvent(requireSessionArg(eventId, 'eventId')))
  };
}
