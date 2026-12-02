/**
 * Failed-PIN bookkeeping for the phone remote (REM-04 / INFRA-11).
 *
 * Per LAN address: `failures` wrong PINs → locked for `lockMs`. Once an address
 * has been locked, every further wrong PIN locks it again for twice as long,
 * up to `maxLockMs`. A correct PIN, or `windowMs` without failures, forgets the
 * address. A global counter keeps the failures of the last `windowMs` so the
 * operator can be warned of a brute-force attempt from several addresses.
 * The clock is injectable (`now`) so tests can move time forward.
 */
export interface AuthLimiterOptions {
  failures: number;
  lockMs: number;
  maxLockMs: number;
  windowMs: number;
  now: () => number;
}

export interface FailureOutcome {
  locked: boolean;
  /** Seconds until the address may try again (0 when not locked). */
  retryAfterSec: number;
}

interface AddressRecord {
  failures: number;
  /** How many times this address has been locked (drives the doubling). */
  locks: number;
  lockedUntil: number;
  lastFailure: number;
}

/** Upper bound of tracked addresses (a /24 LAN has at most 254). */
const MAX_TRACKED = 512;

export class AuthLimiter {
  private readonly records = new Map<string, AddressRecord>();
  private recentFailures: number[] = [];

  constructor(private readonly opts: AuthLimiterOptions) {}

  isLocked(address: string): boolean {
    return this.retryAfterSec(address) > 0;
  }

  retryAfterSec(address: string): number {
    const rec = this.fresh(address);
    if (!rec) return 0;
    const left = rec.lockedUntil - this.opts.now();
    return left > 0 ? Math.ceil(left / 1000) : 0;
  }

  recordFailure(address: string): FailureOutcome {
    const now = this.opts.now();
    this.recentFailures.push(now);
    this.pruneGlobal(now);

    const rec = this.fresh(address) ?? { failures: 0, locks: 0, lockedUntil: 0, lastFailure: now };
    rec.failures += 1;
    rec.lastFailure = now;
    // First lock after `failures` attempts; after that, a single failure re-locks.
    const threshold = rec.locks === 0 ? this.opts.failures : 1;
    if (rec.failures >= threshold) {
      const duration = Math.min(this.opts.maxLockMs, this.opts.lockMs * 2 ** rec.locks);
      rec.locks += 1;
      rec.failures = 0;
      rec.lockedUntil = now + duration;
    }
    this.records.set(address, rec);
    this.pruneRecords(now);
    return { locked: rec.lockedUntil > now, retryAfterSec: this.retryAfterSec(address) };
  }

  recordSuccess(address: string): void {
    this.records.delete(address);
  }

  /** Failed PINs from every address inside the window. */
  failuresInWindow(): number {
    this.pruneGlobal(this.opts.now());
    return this.recentFailures.length;
  }

  lockedCount(): number {
    const now = this.opts.now();
    let count = 0;
    for (const rec of this.records.values()) if (rec.lockedUntil > now) count += 1;
    return count;
  }

  reset(): void {
    this.records.clear();
    this.recentFailures = [];
  }

  /** The record of `address`, forgotten after a whole window with no failure and no lock. */
  private fresh(address: string): AddressRecord | null {
    const rec = this.records.get(address);
    if (!rec) return null;
    const now = this.opts.now();
    if (now - Math.max(rec.lastFailure, rec.lockedUntil) >= this.opts.windowMs) {
      this.records.delete(address);
      return null;
    }
    return rec;
  }

  private pruneGlobal(now: number): void {
    const from = now - this.opts.windowMs;
    const oldest = this.recentFailures[0];
    if (oldest !== undefined && oldest <= from) {
      this.recentFailures = this.recentFailures.filter((t) => t > from);
    }
  }

  private pruneRecords(now: number): void {
    if (this.records.size <= MAX_TRACKED) return;
    for (const [address, rec] of this.records) {
      if (rec.lockedUntil <= now) this.records.delete(address);
      if (this.records.size <= MAX_TRACKED) return;
    }
  }
}
