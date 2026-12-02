import { describe, expect, it } from 'vitest';
import type { PhotoBoothApi } from '@shared/types/api';
import type { Result } from '@shared/types/result';
import { NOT_YET, notYet } from '../api/notYet';
import { NO_DISPONIBLE_WEB } from '../api/unsupported';

/**
 * notYet(ns) is no longer used by the release build (every namespace is implemented),
 * but it stays the stopgap for a namespace another agent adds to api.ts: typecheck:pwa
 * fails until the web answers it, and notYet('<ns>') is the one-line answer. This file
 * runs in its own module registry, so the NOT_YET entries it adds never reach the
 * pinned list of contract.spec.ts.
 */
describe('notYet namespace fallback', () => {
  it('answers any method with the Spanish NO_DISPONIBLE_WEB Result and registers the namespace', async () => {
    const videos = notYet('videos') as unknown as Record<string, (...args: unknown[]) => Promise<Result<unknown>>>;
    expect(NOT_YET.has('videos.*')).toBe(true);
    for (const method of ['list', 'saveRecorded', 'anyFutureMethod']) {
      const result = await videos[method]('x');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toMatchObject({ code: NO_DISPONIBLE_WEB, module: 'camera' });
        expect(result.error.userMessage).toBe('Esta función no está disponible en la versión web.');
      }
    }
    expect(videos.list).toBe(videos.list);
  });

  it('subscriptions return a no-op unsubscribe and the namespace is never thenable', async () => {
    const live = notYet('live') as PhotoBoothApi['live'];
    const unsubscribe = live.onState(() => undefined);
    expect(typeof unsubscribe).toBe('function');
    expect(() => unsubscribe()).not.toThrow();
    expect((live as unknown as { then?: unknown }).then).toBeUndefined();
    await expect(Promise.resolve(live)).resolves.toBe(live);
  });
});
