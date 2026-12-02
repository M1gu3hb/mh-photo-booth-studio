import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

interface HeaderRule {
  source: string;
  headers: { key: string; value: string }[];
}

/**
 * Vercel's `/:path*` does NOT match the root `/`, so the page the guest opens
 * (https://<host>/) shipped without CSP / Permissions-Policy / X-Frame-Options.
 * The security block must use `/(.*)`, which also covers the root.
 */
describe('vercel.json security headers', () => {
  const config = JSON.parse(readFileSync(resolve('src/web/public/vercel.json'), 'utf8')) as {
    headers: HeaderRule[];
  };
  const securityRule = config.headers.find((rule) =>
    rule.headers.some((h) => h.key === 'Content-Security-Policy')
  );

  it('has one rule with the CSP', () => {
    expect(securityRule).toBeDefined();
  });

  it('applies that rule to the root page too (source "/(.*)", not "/:path*")', () => {
    expect(securityRule?.source).toBe('/(.*)');
  });

  it('keeps Permissions-Policy, X-Frame-Options and nosniff in the same rule', () => {
    const keys = securityRule?.headers.map((h) => h.key) ?? [];
    expect(keys).toEqual(
      expect.arrayContaining(['Permissions-Policy', 'X-Frame-Options', 'X-Content-Type-Options', 'Referrer-Policy'])
    );
  });
});
