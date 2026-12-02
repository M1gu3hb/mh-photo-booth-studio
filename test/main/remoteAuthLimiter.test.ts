import { describe, it, expect } from 'vitest';
import { AuthLimiter } from '../../src/main/services/remote/AuthLimiter';

function makeLimiter() {
  const clock = { now: 1_000_000 };
  const limiter = new AuthLimiter({
    failures: 5,
    lockMs: 60_000,
    maxLockMs: 15 * 60_000,
    windowMs: 10 * 60_000,
    now: () => clock.now
  });
  return { clock, limiter };
}

describe('AuthLimiter', () => {
  it('locks an address for 60 s after 5 wrong PINs', () => {
    const { clock, limiter } = makeLimiter();
    for (let i = 0; i < 4; i += 1) {
      expect(limiter.recordFailure('192.168.1.20')).toEqual({ locked: false, retryAfterSec: 0 });
    }
    expect(limiter.isLocked('192.168.1.20')).toBe(false);
    expect(limiter.recordFailure('192.168.1.20')).toEqual({ locked: true, retryAfterSec: 60 });
    expect(limiter.isLocked('192.168.1.20')).toBe(true);
    expect(limiter.lockedCount()).toBe(1);

    clock.now += 59_000;
    expect(limiter.retryAfterSec('192.168.1.20')).toBe(1);
    clock.now += 1_000;
    expect(limiter.isLocked('192.168.1.20')).toBe(false);
  });

  it('doubles the lock on every further failure, up to 15 minutes', () => {
    const { clock, limiter } = makeLimiter();
    const ip = '10.0.0.7';
    for (let i = 0; i < 5; i += 1) limiter.recordFailure(ip);
    const expected = [120, 240, 480, 900, 900];
    for (const seconds of expected) {
      clock.now += limiter.retryAfterSec(ip) * 1000;
      expect(limiter.isLocked(ip)).toBe(false);
      expect(limiter.recordFailure(ip)).toEqual({ locked: true, retryAfterSec: seconds });
    }
  });

  it('keeps other addresses unaffected and forgets an address after a correct PIN', () => {
    const { limiter } = makeLimiter();
    for (let i = 0; i < 5; i += 1) limiter.recordFailure('192.168.1.20');
    expect(limiter.isLocked('192.168.1.21')).toBe(false);

    for (let i = 0; i < 4; i += 1) limiter.recordFailure('192.168.1.22');
    limiter.recordSuccess('192.168.1.22');
    expect(limiter.recordFailure('192.168.1.22').locked).toBe(false);
  });

  it('forgets an idle address after the window', () => {
    const { clock, limiter } = makeLimiter();
    for (let i = 0; i < 5; i += 1) limiter.recordFailure('192.168.1.30');
    clock.now += 11 * 60_000;
    // Lock expired and no failures for a whole window: back to 5 attempts.
    for (let i = 0; i < 4; i += 1) expect(limiter.recordFailure('192.168.1.30').locked).toBe(false);
  });

  it('counts failures of the whole LAN in a sliding 10-minute window', () => {
    const { clock, limiter } = makeLimiter();
    for (let i = 0; i < 12; i += 1) limiter.recordFailure(`192.168.1.${i + 40}`);
    expect(limiter.failuresInWindow()).toBe(12);
    clock.now += 5 * 60_000;
    for (let i = 0; i < 8; i += 1) limiter.recordFailure(`192.168.1.${i + 80}`);
    expect(limiter.failuresInWindow()).toBe(20);
    clock.now += 5 * 60_000 + 1;
    expect(limiter.failuresInWindow()).toBe(8);
    limiter.reset();
    expect(limiter.failuresInWindow()).toBe(0);
    expect(limiter.lockedCount()).toBe(0);
  });
});
