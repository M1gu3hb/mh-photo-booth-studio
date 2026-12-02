import type { ErrorModule, Result } from '@shared/types/result';
import type { ContextProvider, WebContext } from '../context';
import { run } from './run';

/**
 * Runs an API method body against the web context: awaits the database (a failed
 * open becomes the STORAGE_UNAVAILABLE Result), then flushes settings writes so a
 * mutating call only resolves once IndexedDB has them.
 */
export function call<T>(
  provide: ContextProvider,
  module: ErrorModule,
  body: (ctx: WebContext) => T | Promise<T>
): Promise<Result<T>> {
  return run(module, async () => {
    const ctx = await provide();
    const data = await body(ctx);
    await ctx.kv.flush();
    return data;
  });
}

/**
 * Like call(), for methods that first started something that needs the click's
 * user activation (a file picker, fullscreen). `started` was created synchronously
 * before this call; it is awaited together with the context so a rejection is
 * never left unhandled.
 */
export function callAfter<S, T>(
  started: Promise<S>,
  provide: ContextProvider,
  module: ErrorModule,
  body: (picked: S, ctx: WebContext) => T | Promise<T>
): Promise<Result<T>> {
  return run(module, async () => {
    const [picked, ctx] = await Promise.all([started, provide()]);
    const data = await body(picked, ctx);
    await ctx.kv.flush();
    return data;
  });
}
