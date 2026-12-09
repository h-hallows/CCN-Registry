/**
 * The readiness panel has to survive the outage it reports, and reach the one person who
 * needs it.
 *
 * THE DEFECT THIS FILE EXISTS FOR. `lib/schemaState.ts` is written with great care never
 * to throw, and says why: "both callers exist to report failure, and a reporter that
 * fails reports only that something is wrong." That contract was defeated one line above
 * the call site — `app/page.tsx` opened with `if (await getOperator()) redirect('/today')`,
 * and `getOperator()` opens a transaction, so it throws when the database is unreachable.
 * The page fell into `app/error.tsx` and rendered "Something went wrong."
 *
 * And the redirect was unconditional, so the panel was reachable only by somebody NOT
 * signed in. At 2am with the database down: every console screen errors, this page errors
 * too because the fourteen-day cookie is still valid, and the one page that would have
 * said "Configured, and it did not answer" is the page the operator cannot get to.
 *
 * These are source-level assertions rather than renders, deliberately. What is being
 * checked is the SHAPE of the control flow — that the probe is inside a try, and that the
 * redirect has a condition on it — and a render test would need an unreachable database
 * to distinguish the two versions, which is the one fixture a test suite cannot have.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { databaseLine } from '@/lib/deploymentLines';
import type { SchemaState } from '@/lib/schemaState';

const ROOT = join(import.meta.dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

describe('the front door does not need the thing it reports on', () => {
  const page = read('app/page.tsx');

  it('reads the session inside a try, so an unreachable database is reported not thrown', () => {
    expect(page, 'getOperator() is awaited unguarded; it throws on an unreachable database')
      .toMatch(/try\s*\{\s*signedIn\s*=\s*Boolean\(await getOperator\(\)\)/);
  });

  it('redirects a signed-in operator only when there is a console to send them to', () => {
    // An unconditional redirect is what made the panel unreachable by the one person
    // holding a session, which is every operator, always.
    expect(page).toMatch(/if \(signedIn && schema\.database === 'ok'/);
    expect(page, 'the redirect is unconditional again')
      .not.toMatch(/if \(await getOperator\(\)\) redirect/);
  });

  it('tells a signed-in operator why they are looking at this instead of /today', () => {
    expect(page).toMatch(/You are signed in\./);
  });
});

describe('the error boundary offers a second move', () => {
  const boundary = read('app/error.tsx');

  it('points at the readiness page and the JSON, not only at a retry', () => {
    /*
     * A retry button alone is a loop: if the database is down, trying again fails again,
     * and the operator has nothing else on the screen. Plain anchors, because this
     * renders when the router is already unhappy.
     */
    expect(boundary).toMatch(/href="\/"/);
    expect(boundary).toMatch(/href="\/api\/health"/);
  });
});

describe('every console screen says when the deployment is broken', () => {
  const layout = read('app/(app)/layout.tsx');

  it('reads the deployment state in the batch that was already running', () => {
    // Added to the existing Promise.all rather than awaited after it, so the banner
    // costs no extra round trip on every screen in the console.
    const batch = layout.slice(layout.indexOf('await Promise.all(['),
      layout.indexOf('const mailProblem'));
    expect(batch, 'schemaState() is not in the batched read').toContain('schemaState()');
  });

  it('shows the pending-migration count somewhere an operator looks', () => {
    /*
     * The quietest of the four: `schemaState` computes `pending`, `/api/health` reports
     * `pendingCount`, and no screen an operator uses ever showed it. Production sat four
     * migrations behind for a week with the drift reported to nobody in particular.
     */
    expect(layout).toMatch(/schema\.pending > 0/);
    expect(layout).toContain('databaseLine(schema)');
  });

  it('names the mail provider as the reason nobody can be sent a link', () => {
    expect(layout).toContain('mailMisconfiguration()');
    expect(layout).toMatch(/sign-in link/);
  });
});

describe('databaseLine branches on the schema, not only on the connection', () => {
  const state = (over: Partial<SchemaState>): SchemaState => ({
    database: 'ok', schema: 'applied', pending: 0, applied: 62, fingerprint: 'abc',
    ...over,
  } as SchemaState);

  it('does not say "schema current" over an absent schema', () => {
    // It did. An earlier version keyed off `database` alone and printed "Connected,
    // schema current" for a database with nothing in it.
    expect(databaseLine(state({ schema: 'absent' }))).not.toMatch(/current/i);
    expect(databaseLine(state({ schema: 'absent' }))).toMatch(/no schema/i);
  });

  it('does not tell somebody to migrate a database that is not answering', () => {
    const line = databaseLine(state({ database: 'unreachable', schema: 'unknown' }));
    expect(line).toMatch(/did not answer/i);
    expect(line, 'it sends the reader off to migrate a database that is down')
      .not.toMatch(/db:deploy|migration/i);
  });

  it('counts the drift when there is drift, and says nothing about it when there is none', () => {
    expect(databaseLine(state({ pending: 4 }))).toMatch(/4 migrations behind/);
    expect(databaseLine(state({ pending: 1 }))).toMatch(/1 migration behind/);
    expect(databaseLine(state({}))).toBe('Connected, schema current');
  });
});
