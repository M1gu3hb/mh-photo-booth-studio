import type { PhotoBoothApi } from '@shared/types/api';
import type { ErrorModule, Result } from '@shared/types/result';
import { run } from './run';
import { unsupportedError } from './unsupported';

export type Namespace = keyof PhotoBoothApi;

/** Error module per namespace, matching the desktop IPC handlers (src/main/ipc/*.handlers.ts). */
export const NAMESPACE_MODULE: Record<Namespace, ErrorModule> = {
  app: 'app',
  settings: 'settings',
  storage: 'storage',
  db: 'database',
  events: 'event',
  templates: 'template',
  printTemplates: 'print',
  sessions: 'camera',
  camera: 'camera',
  qr: 'qr',
  print: 'print',
  history: 'storage',
  diagnostics: 'diagnostics',
  branding: 'settings',
  license: 'app',
  backup: 'storage',
  web: 'app',
  videos: 'camera',
  videoTemplates: 'template',
  display: 'app',
  live: 'app',
  remote: 'remote'
};

const registry = new Set<string>();

/**
 * API surface still answered by the NO_DISPONIBLE_WEB fallback: 'ns.*' is a whole
 * namespace, 'ns.method' a single method. Filled while createWebApi() runs; the
 * contract spec pins it, and at release it may only hold remote.start/stop and
 * storage.pickDataRoot/setDataRoot.
 */
export const NOT_YET: ReadonlySet<string> = registry;

const SUBSCRIPTION = /^on[A-Z]/;
const noop = (): void => undefined;

function unsupportedCall(module: ErrorModule, userMessage?: string): () => Promise<Result<never>> {
  return () =>
    run(module, () => {
      throw unsupportedError(module, userMessage);
    });
}

/**
 * Placeholder namespace: every method resolves to the Spanish NO_DISPONIBLE_WEB
 * Result (never throws), and every on* subscription returns a no-op unsubscribe.
 * 'then' is hidden so the namespace is never mistaken for a thenable.
 */
export function notYet<K extends Namespace>(ns: K): PhotoBoothApi[K] {
  registry.add(`${ns}.*`);
  const module = NAMESPACE_MODULE[ns];
  const methods = new Map<string, unknown>();
  const methodFor = (name: string): unknown => {
    let fn = methods.get(name);
    if (!fn) {
      fn = SUBSCRIPTION.test(name) ? () => noop : unsupportedCall(module);
      methods.set(name, fn);
    }
    return fn;
  };
  const isMethodName = (prop: string | symbol): prop is string => typeof prop === 'string' && prop !== 'then';
  return new Proxy(
    {},
    {
      get: (_target, prop) => (isMethodName(prop) ? methodFor(prop) : undefined),
      has: (_target, prop) => isMethodName(prop)
    }
  ) as PhotoBoothApi[K];
}

/**
 * One method of an otherwise implemented namespace that the web build does not offer.
 * `userMessage` replaces the generic text with a more specific one (the phone remote).
 */
export function notYetMethod<K extends Namespace, M extends keyof PhotoBoothApi[K] & string>(
  ns: K,
  method: M,
  userMessage?: string
): PhotoBoothApi[K][M] {
  registry.add(`${ns}.${method}`);
  return unsupportedCall(NAMESPACE_MODULE[ns], userMessage) as PhotoBoothApi[K][M];
}
