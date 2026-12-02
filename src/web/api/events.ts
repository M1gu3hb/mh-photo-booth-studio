import type { PhotoBoothApi } from '@shared/types/api';
import type { ContextProvider } from '../context';
import { asEventInput, requireEventId } from '../services/eventRules';
import { call } from './call';

/** events.* — port of src/main/ipc/events.handlers.ts over WebEventsService. */
export function eventsApi(provide: ContextProvider): PhotoBoothApi['events'] {
  return {
    create: (raw) => call(provide, 'event', (ctx) => ctx.events.create(asEventInput(raw))),
    update: (idRaw, raw) =>
      call(provide, 'event', (ctx) => {
        const id = requireEventId(idRaw, 'id');
        return ctx.events.update(id, asEventInput(raw));
      }),
    archive: (idRaw) => call(provide, 'event', (ctx) => ctx.events.archive(requireEventId(idRaw, 'id'))),
    list: () => call(provide, 'event', (ctx) => ctx.events.list()),
    getActive: () => call(provide, 'event', (ctx) => ctx.events.getActive()),
    setActive: (idRaw) => call(provide, 'event', (ctx) => ctx.events.setActive(requireEventId(idRaw, 'id'))),
    markReady: (idRaw) =>
      call(provide, 'event', (ctx) => {
        ctx.events.markReady(requireEventId(idRaw, 'id'));
        return true;
      }),
    isReady: (idRaw) => call(provide, 'event', (ctx) => ctx.events.isReady(requireEventId(idRaw, 'id')))
  };
}
