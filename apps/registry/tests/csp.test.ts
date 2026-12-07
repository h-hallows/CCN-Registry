/**
 * The console sends a content security policy, and every screen is nonced.
 *
 * WHAT WAS MISSING. Nothing in this repository said what may execute on a page.
 * `next.config.ts` set `Referrer-Policy`, `X-Content-Type-Options` and
 * `X-Frame-Options` — the three headers that do not constrain script — and HSTS came
 * from Vercel rather than from code.
 *
 * WHY THE CONSOLE IS SIMPLER THAN THE PUBLIC SITE. Every screen here reads a cookie and
 * a row, so every screen is rendered per request and the nonce reaches all of them.
 * There is no prerendered page to get wrong, which is the failure the sibling
 * application had to be measured for: a nonce makes `'unsafe-inline'` inert, and a
 * prerendered page's HTML carries no nonce, so it renders perfectly and does nothing.
 * `@h-hallows/core/csp` holds that measurement.
 *
 * What this file asserts is that the console's own eighteen screens are in the strict
 * list, read off the navigation the layout renders rather than from a list kept here —
 * the same rule as `tests/pageFanOut.test.tsx`, for the same reason: a nineteenth screen
 * added next year must not be the one that is exempt.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { contentSecurityPolicy, cspNonce, rendersPerRequest } from '@h-hallows/core/csp';

const APP = join(import.meta.dirname, '..');

describe('the middleware', () => {
  const src = readFileSync(join(APP, 'middleware.ts'), 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*(\/\/|\*).*$/gm, '');

  it('sends the policy on the response and on the request', () => {
    expect(src).toMatch(/headers\.set\('content-security-policy', policy\)/);
    expect(src).toMatch(/response\.headers\.set\('content-security-policy', policy\)/);
  });

  it('decides nothing about who may see a screen', () => {
    /*
     * One job. Authorisation here is `requireOperator()` at the top of every page and
     * `consoleDb()` around every query. A middleware that also decided access would be
     * a second answer to the same question, on the edge runtime, for a set of routes
     * defined by a matcher one typo away from exempting a screen.
     */
    for (const forbidden of ['requireOperator', 'getOperator', 'cookies(', 'redirect(']) {
      expect(code, `middleware.ts does ${forbidden}`).not.toContain(forbidden);
    }
  });
});

describe('every screen in the navigation is nonced', () => {
  /** The nav the layout renders, which is the list of screens an operator can reach. */
  function navPaths(): string[] {
    const layout = readFileSync(join(APP, 'app/(app)/layout.tsx'), 'utf8');
    const nav = layout.slice(layout.indexOf('const NAV = ['), layout.indexOf(']', layout.indexOf('const NAV = [')));
    return [...nav.matchAll(/href: '([^']+)'/g)].map((m) => m[1]!);
  }

  it('finds the navigation, so an empty list cannot pass', () => {
    expect(navPaths().length).toBeGreaterThan(12);
  });

  it('has every one of them in the per-request list', () => {
    const missing = navPaths().filter((path) => !rendersPerRequest(path));
    expect(
      missing,
      'a console screen would be served the prerendered policy, which has no nonce. '
      + 'Every screen here reads a cookie and a row, so every one is rendered per '
      + 'request and belongs in core\'s PER_REQUEST_PREFIXES.',
    ).toEqual([]);
  });

  it('covers the pages under a screen as well', () => {
    // `/cases/[caseId]`, `/roster/[providerId]`, `/match/[caseId]` and the rest.
    for (const path of ['/cases/abc', '/roster/abc', '/match/abc', '/partners/abc']) {
      expect(rendersPerRequest(path), path).toBe(true);
    }
  });

  it('covers the sign-in page, which is where the token arrives', () => {
    expect(rendersPerRequest('/login')).toBe(true);
    expect(rendersPerRequest('/api/health')).toBe(true);
  });
});

describe('the policy', () => {
  it('refuses a form that posts anywhere but here', () => {
    /*
     * The console's write surface is forms posting server actions, and its sign-in page
     * emails a working token. An injected `form-action` on either is the whole of it.
     */
    const policy = contentSecurityPolicy({ nonce: cspNonce() });
    expect(policy).toContain(`form-action 'self'`);
    expect(policy).toContain(`base-uri 'self'`);
    expect(policy).toContain(`frame-ancestors 'none'`);
    expect(policy).not.toContain('unsafe-eval');
  });
});
