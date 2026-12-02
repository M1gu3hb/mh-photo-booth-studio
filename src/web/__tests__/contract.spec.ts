import { describe, expect, it } from 'vitest';
import { IPC_CHANNELS } from '@shared/constants/ipc';
import type { Result } from '@shared/types/result';
import { createWebApi, NOT_YET } from '../api/createWebApi';
import { NO_DISPONIBLE_WEB, unsupportedError } from '../api/unsupported';

type Namespace = Record<string, unknown>;
type LooseApi = Record<string, Namespace>;

/** Push-only subscriptions in PhotoBoothApi that have no IPC invoke channel. */
const SUBSCRIPTIONS: Record<string, readonly string[]> = {
  live: ['onState', 'onCommand'],
  remote: ['onInfo', 'onCommand', 'onAlert']
};

/**
 * Pinned NOT_YET registry. A notYet namespace answers ANY method name, so neither
 * `satisfies PhotoBoothApi` nor the method check below can see a method missing
 * from it: implementing a namespace (or leaving one on the fallback) must show up
 * as an edit here. This is the RELEASE list (stage 6): only the phone remote's
 * start/stop and the desktop data-root picker remain. remote.getInfo answers the
 * stopped shape, the remote subscriptions are no-ops and ack/setPresence/
 * publishVideoState/notice succeed silently, as the desktop does with the remote off
 * (final spec §9).
 */
const EXPECTED_NOT_YET = ['storage.pickDataRoot', 'storage.setDataRoot', 'remote.start', 'remote.stop'];

/** Every invokable `[namespace, method]` pair (event `*Channel` keys are push channels, not methods). */
function invokableMethods(): Array<[string, string]> {
  return Object.entries(IPC_CHANNELS).flatMap(([ns, methods]) =>
    Object.keys(methods)
      .filter((method) => !method.endsWith('Channel'))
      .map((method): [string, string] => [ns, method])
  );
}

function looseApi(): LooseApi {
  return createWebApi() as unknown as LooseApi;
}

/** Expands a NOT_YET entry ('ns.*' or 'ns.method') into its invokable methods. */
function expandEntry(entry: string): Array<[string, string]> {
  const [ns, method] = entry.split('.');
  if (method !== '*') return [[ns, method]];
  return invokableMethods().filter(([candidate]) => candidate === ns);
}

describe('web API contract', () => {
  it('has exactly the namespaces of IPC_CHANNELS', () => {
    expect(Object.keys(looseApi()).sort()).toEqual(Object.keys(IPC_CHANNELS).sort());
  });

  it('exposes every non-channel IPC method as a function', () => {
    const api = looseApi();
    const missing = invokableMethods()
      .filter(([ns, method]) => typeof api[ns]?.[method] !== 'function')
      .map(([ns, method]) => `${ns}.${method}`);
    expect(missing).toEqual([]);
  });

  it('subscriptions return unsubscribe functions', () => {
    const api = looseApi();
    for (const [ns, methods] of Object.entries(SUBSCRIPTIONS)) {
      for (const method of methods) {
        const subscribe = api[ns][method] as (cb: () => void) => unknown;
        const unsubscribe = subscribe(() => undefined);
        expect(typeof unsubscribe, `${ns}.${method}`).toBe('function');
        expect(() => (unsubscribe as () => void)()).not.toThrow();
      }
    }
  });

  it('namespaces are not thenable (awaiting one must not hang)', async () => {
    const api = looseApi();
    for (const ns of Object.keys(api)) {
      expect(api[ns].then, ns).toBeUndefined();
      await expect(Promise.resolve(api[ns])).resolves.toBe(api[ns]);
    }
  });

  it('NOT_YET only names real namespaces or methods', () => {
    createWebApi();
    const known = new Set(invokableMethods().map(([ns, method]) => `${ns}.${method}`));
    const namespaces = new Set(Object.keys(IPC_CHANNELS));
    const stale = [...NOT_YET].filter((entry) => {
      const [ns, method] = entry.split('.');
      return method === '*' ? !namespaces.has(ns) : !known.has(entry);
    });
    expect(stale).toEqual([]);
  });

  it('NOT_YET is exactly the pinned list (implementing a namespace is a visible spec change)', () => {
    createWebApi();
    expect([...NOT_YET].sort()).toEqual([...EXPECTED_NOT_YET].sort());
  });

  it('implemented namespaces are real objects that do not answer made-up methods', () => {
    const api = looseApi();
    const implemented = Object.keys(api).filter((ns) => !NOT_YET.has(`${ns}.*`));
    for (const ns of implemented) {
      expect(api[ns].__noSuchMethod__, ns).toBeUndefined();
    }
  });

  it('every NOT_YET method resolves to the Spanish NO_DISPONIBLE_WEB Result instead of throwing', async () => {
    const api = looseApi();
    const entries = [...NOT_YET];
    expect(entries.length).toBeGreaterThan(0);
    for (const [ns, method] of entries.flatMap(expandEntry)) {
      const call = api[ns][method] as (...args: unknown[]) => Promise<Result<unknown>>;
      const result = await call();
      expect(result.ok, `${ns}.${method}`).toBe(false);
      if (result.ok) continue;
      expect(result.error.code).toBe(NO_DISPONIBLE_WEB);
      expect(result.error.userMessage.length, `${ns}.${method}`).toBeGreaterThan(0);
      expect(result.error.action.length, `${ns}.${method}`).toBeGreaterThan(0);
    }
  });

  it('the default unsupported error carries the spec Spanish texts', () => {
    const payload = unsupportedError('app').toPayload();
    expect(payload).toMatchObject({
      code: 'NO_DISPONIBLE_WEB',
      userMessage: 'Esta función no está disponible en la versión web.',
      action: 'Úsala en la app de escritorio.',
      module: 'app'
    });
  });

  it('keeps method identity stable across reads', () => {
    const api = looseApi();
    expect(api.events.list).toBe(api.events.list);
  });
});
