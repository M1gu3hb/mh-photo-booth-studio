import type { PhotoBoothApi } from '@shared/types/api';
import type { ErrorModule } from '@shared/types/result';
import { run } from './run';
import { unsupportedError } from './unsupported';

type Namespace = keyof PhotoBoothApi;

/** Error module per namespace, matching the desktop IPC handlers (src/main/ipc/*.handlers.ts). */
const NAMESPACE_MODULE: Record<Namespace, ErrorModule> = {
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
 * namespace, 'ns.method' a single method. Filled by createWebApi(); the contract
 * spec checks it, and at release it may only hold remote.* and storage.pick/setDataRoot.
 */
export const NOT_YET: ReadonlySet<string> = registry;

const SUBSCRIPTION = /^on[A-Z]/;
const noop = (): void => undefined;

/**
 * Placeholder namespace: every method resolves to the Spanish NO_DISPONIBLE_WEB
 * Result (never throws), and every on* subscription returns a no-op unsubscribe.
 * 'then' is hidden so the namespace is never mistaken for a thenable.
 */
function notYet<K extends Namespace>(ns: K): PhotoBoothApi[K] {
  registry.add(`${ns}.*`);
  const module = NAMESPACE_MODULE[ns];
  const methods = new Map<string, unknown>();
  const methodFor = (name: string): unknown => {
    let fn = methods.get(name);
    if (!fn) {
      fn = SUBSCRIPTION.test(name)
        ? () => noop
        : () =>
            run(module, () => {
              throw unsupportedError(module);
            });
      methods.set(name, fn);
    }
    return fn;
  };
  const isMethodName = (prop: string | symbol): prop is string =>
    typeof prop === 'string' && prop !== 'then';
  return new Proxy(
    {},
    {
      get: (_target, prop) => (isMethodName(prop) ? methodFor(prop) : undefined),
      has: (_target, prop) => isMethodName(prop)
    }
  ) as PhotoBoothApi[K];
}

/**
 * Builds the browser implementation of window.photoBooth. `satisfies` makes
 * typecheck:pwa fail as soon as src/shared/types/api.ts gains a namespace (or an
 * implemented namespace gains a method) that the web build does not provide.
 */
export function createWebApi(): PhotoBoothApi {
  return {
    app: notYet('app'),
    settings: notYet('settings'),
    storage: notYet('storage'),
    db: notYet('db'),
    events: notYet('events'),
    templates: notYet('templates'),
    printTemplates: notYet('printTemplates'),
    sessions: notYet('sessions'),
    camera: notYet('camera'),
    qr: notYet('qr'),
    print: notYet('print'),
    history: notYet('history'),
    diagnostics: notYet('diagnostics'),
    branding: notYet('branding'),
    license: notYet('license'),
    backup: notYet('backup'),
    web: notYet('web'),
    videos: notYet('videos'),
    videoTemplates: notYet('videoTemplates'),
    display: notYet('display'),
    live: notYet('live'),
    remote: notYet('remote')
  } satisfies PhotoBoothApi;
}
