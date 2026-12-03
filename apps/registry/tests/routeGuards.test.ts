/**
 * Every route of this console is either guarded or on a list that says why it is not.
 *
 * WHAT THIS IS FOR. The console's authentication boundary is opt-in: there is no
 * `middleware.ts` anywhere in the repository, and each of the nineteen pages under
 * `app/(app)/`, plus the two route handlers that serve files, calls `requireOperator()`
 * itself. `app/(app)/layout.tsx` calls it again. Checked from outside against the
 * deployment, coverage is total — every protected URL returns an opaque redirect to
 * `/login` with no body, no partial render and no leaked counts.
 *
 * That is defence in depth today and a trapdoor tomorrow. An opt-in guard with no
 * backstop means the first page added under `(app)` that forgets the call ships
 * unprotected, serves real registry data to the public internet, and nothing — not a
 * type, not a test, not a framework default — says a word. The boundary would still be
 * "correct, tested and green" everywhere it had been written, which is this project's
 * signature failure and the reason its controls are rules rather than instances.
 *
 * WHY A TEST RATHER THAN MIDDLEWARE. Middleware would make the default deny, which is
 * the stronger shape, and it cannot do it honestly here: sessions live in the database,
 * middleware cannot reach the database, so the most it could check is that some cookie
 * is present. A guard that admits anybody holding any cookie, sitting in front of pages
 * that would otherwise be open, is a control that looks like the real thing — and this
 * file exists because of what happens when a control looks like the real thing. A test
 * refuses the unguarded page before it is deployed rather than after, and the guards
 * stay where they are, where they also supply the audit context every query needs.
 *
 * So the allow-list below is the whole of the public surface of this console, and adding
 * to it is a deliberate act with a reason attached.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { app } from './paths';

const APP_DIR = app('app');

/**
 * The routes that answer without a session, and why each one may.
 *
 * A key is a path relative to `app/`. The value is read by nobody and is the point: a
 * line added here without a reason somebody was willing to write down is the line this
 * list exists to make somebody write down.
 */
const UNAUTHENTICATED: Record<string, string> = {
  'page.tsx':
    'Redirects to /today, which redirects to /login. It reads nothing and renders'
    + ' nothing.',
  'login/page.tsx':
    'The sign-in form. Necessarily reachable; it must not disclose whether an address is'
    + ' on file, which is asserted in auth.test.ts.',
  'login/verify/route.ts':
    'Consumes a magic link. The token is the credential, and consumeMagicLink validates'
    + ' its hash, its expiry, that it is unconsumed, and that its user is an operator'
    + ' who is not disabled.',
  'api/health/route.ts':
    'Readiness. A broken database breaks sign-in, so an authenticated health check'
    + ' could never report the problem it exists to report. It publishes counts and a'
    + ' fingerprint, never migration names, record counts or environment variables.',
};

/** Boundaries, not routes: they render in the root layout, outside any guard. */
const UNAUTHENTICATED_BOUNDARIES = ['not-found.tsx', 'error.tsx'];

const GUARD = 'requireOperator(';

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return walk(full);
    return [full];
  });
}

const routeFiles = walk(APP_DIR)
  .filter((f) => /(?:^|\/)(?:page\.tsx|route\.ts)$/.test(f))
  .map((f) => relative(APP_DIR, f))
  .sort();

/**
 * The predicate, named and exported to itself so that the planted case below tests the
 * same function the sweep uses. A source-level check is the right shape here: the
 * question is whether the call is written in the file at all, and a file that does not
 * contain it cannot be making it.
 */
function isGuarded(source: string): boolean {
  return source.includes(GUARD);
}

describe('every route is guarded or deliberately public', () => {
  it('found the routes at all', () => {
    // A walker that silently matches nothing would make every assertion below vacuous.
    expect(routeFiles.length).toBeGreaterThan(20);
    expect(routeFiles).toContain('login/page.tsx');
    expect(routeFiles).toContain(join('(app)', 'today', 'page.tsx'));
  });

  it('no route serves without requireOperator unless it is on the list', () => {
    const unguarded = routeFiles.filter((f) => {
      if (f in UNAUTHENTICATED) return false;
      return !isGuarded(readFileSync(join(APP_DIR, f), 'utf8'));
    });

    expect(unguarded, 'These routes call no guard and are not on the unauthenticated'
      + ' list, so they answer anybody. Either call requireOperator() or add the route'
      + ' to UNAUTHENTICATED in this file with the reason it may be public.').toEqual([]);
  });

  it('the allow-list has no stale entries', () => {
    // A renamed or deleted public route would otherwise leave a permission behind,
    // ready to apply to whatever is given that path next.
    for (const route of Object.keys(UNAUTHENTICATED)) {
      expect(routeFiles, `${route} is on the unauthenticated list and does not exist`)
        .toContain(route);
    }
  });

  it('every reason on the list is a sentence somebody wrote', () => {
    for (const [route, reason] of Object.entries(UNAUTHENTICATED)) {
      expect(reason.length, `${route} needs a reason, not a placeholder`)
        .toBeGreaterThan(40);
    }
  });

  it('nothing public reads the query layer', () => {
    /*
     * The guards also carry the audit context: `requireOperator` returns the `ctx` that
     * every query-layer call takes, so no read or write is recorded without an actor. A
     * public route that imported `lib/queries` would therefore be both unauthenticated
     * and unattributable, and the second of those is the harder one to notice.
     */
    const public_ = [...Object.keys(UNAUTHENTICATED), ...UNAUTHENTICATED_BOUNDARIES];
    for (const route of public_) {
      const source = readFileSync(join(APP_DIR, route), 'utf8');
      expect(source, `${route} answers without a session and must not read the registry`)
        .not.toContain('@/lib/queries');
    }
  });

  it('the boundaries exist and render no data', () => {
    for (const file of UNAUTHENTICATED_BOUNDARIES) {
      const source = readFileSync(join(APP_DIR, file), 'utf8');
      expect(source.length).toBeGreaterThan(0);
      expect(source).not.toContain(GUARD);
    }
  });

  it('detects a route that has dropped its guard', () => {
    /*
     * The planted case. Without it, a predicate that had stopped matching — a guard
     * renamed, the string changed — would report every route as compliant and the sweep
     * above would pass by doing nothing at all.
     */
    const guarded = readFileSync(join(APP_DIR, '(app)', 'today', 'page.tsx'), 'utf8');
    expect(isGuarded(guarded)).toBe(true);
    expect(isGuarded(guarded.replace(/requireOperator\(/g, 'noGuardHere('))).toBe(false);
  });
});
