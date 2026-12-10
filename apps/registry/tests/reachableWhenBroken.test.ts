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

/**
 * The same file with its comments gone.
 *
 * Every assertion here that asks "is this call in the blocking part" has to read code
 * and not prose, because the comment explaining why a call MOVED names that call — and a
 * rule that cannot tell its own explanation from a violation gets satisfied by deleting
 * the explanation.
 */
const code = (rel: string) => read(rel)
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
  .replace(/^\s*\/\/.*$/gm, '');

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

  it('sends the shell before either of them, behind its own boundary', () => {
    /*
     * THIS ASSERTION USED TO SAY SOMETHING ELSE AND WOULD STILL HAVE PASSED, which is
     * why it is written out again rather than adjusted. It read "reads the deployment
     * state in the batch that was already running" and checked that `schemaState()`
     * appeared between the layout's first `Promise.all([` and its `const mailProblem`.
     * Both strings still exist — in two different streamed components — so the slice was
     * non-empty and the test was green while describing a shape the file no longer had.
     *
     * What is true now: the layout awaits the guard and nothing else, and both the nav
     * counts and the readiness banner are behind `Suspense`. `getToday` is the roster,
     * every live credential and three case queries, and a layout that has not resolved
     * cannot flush — so time-to-first-byte on all sixteen screens was the whole Today
     * computation, for one integer in a badge.
     */
    expect(layout, 'the layout renders no Suspense boundary').toContain('<Suspense');
    expect(layout, 'the nav counts are not streamed').toContain('<NavWithCounts />');
    expect(layout, 'the readiness banner is not streamed')
      .toContain('<DeploymentBanner />');

    // And the expensive reads are inside those components rather than in the layout's
    // own body — asserted by position, because that is the thing that decides the flush.
    const bare = code('app/(app)/layout.tsx');
    const body = bare.slice(
      bare.indexOf('export default async function AppLayout'),
      bare.indexOf('async function NavWithCounts'));
    expect(body.length, 'the layout body was not found').toBeGreaterThan(200);
    expect(body, 'getToday is back in the blocking part of the layout')
      .not.toContain('getToday(');
    expect(body, 'schemaState is back in the blocking part of the layout')
      .not.toContain('schemaState()');
  });

  it('keeps the guard blocking, because it redirects', () => {
    /*
     * The one part of this that must not stream. `requireOperator()` redirects, so a
     * shell sent before it resolves is a shell sent to somebody who may not see it.
     */
    const bare = code('app/(app)/layout.tsx');
    const body = bare.slice(
      bare.indexOf('export default async function AppLayout'),
      bare.indexOf('async function NavWithCounts'));
    expect(body, 'requireOperator is no longer awaited in the layout body')
      .toMatch(/await requireOperator\(\)/);
    expect(body.indexOf('await requireOperator()'), 'the guard is not the first await')
      .toBeLessThan(body.indexOf('return ('));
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

/**
 * One number, one meaning — the Cover badge on /match.
 *
 * `/today`'s thin-bench bucket counts ELIGIBLE alternates, and `lib/queries/alternates.ts`
 * states the reason: "a credential lapses after the fact; that is the entire reason
 * /today counts eligible alternates rather than recorded ones."
 *
 * The badge counted RECORDED ones and turned green at two. So a case with two alternates
 * recorded, one of whom had since lapsed, showed a green "2 of 2 recorded" here while
 * /today still listed the case as thin and the case page said "1 of 2 alternates
 * currently eligible". Three statements of one fact, and the reassuring one appeared in
 * exactly the case the bucket exists for — the only place in this console that told the
 * operator they were finished while a household was still one illness from a service
 * failure.
 *
 * Asserted on the source, because what is being checked is which quantity the colour is
 * computed from, and a render test would need a fixture whose credential lapses between
 * two reads.
 */
describe('the Cover badge counts what /today counts', () => {
  const page = () => read('app/(app)/match/[caseId]/page.tsx')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/^\s*\/\/.*$/gm, '');

  it('derives an eligible count rather than reusing the recorded one', () => {
    expect(page(), 'the eligible figure is gone, so the badge is back to counting rows')
      .toMatch(/const eligibleStanding =/);
  });

  it('tones on eligible, not on recorded', () => {
    /*
     * The specific regression: `standing.length >= THIN_BENCH_TARGET ? ok : critical`.
     * Green must never be decided by how many rows were recorded.
     */
    expect(page(), 'the badge colour is decided by the recorded count again')
      .not.toMatch(/standing\.length\s*>=\s*THIN_BENCH_TARGET/);
    expect(page()).toMatch(/eligibleStanding\s*>=\s*THIN_BENCH_TARGET/);
  });

  it('still shows both numbers, because the operator needs both', () => {
    // "2 recorded · 1 eligible of 2" — the first says what was done, the second what it
    // is worth. Dropping either sends them to another screen to find out.
    expect(page()).toMatch(/\{standing\.length\} recorded/);
    expect(page()).toMatch(/\{eligibleStanding\} eligible/);
  });
});

/**
 * The console is operable from a keyboard.
 *
 * It had no `:focus-visible` rule anywhere, so focus fell back to the user agent's own
 * ring — which Tailwind's preflight strips from buttons, and which on the links and rows
 * that make up most of this interface sat at whatever contrast the browser chose against
 * a cream page. An operator working a queue from the keyboard could not see where they
 * were. WCAG 2.4.7.
 */
describe('keyboard focus is visible', () => {
  const css = () => read('app/globals.css');

  it('defines a focus ring at all', () => {
    expect(css(), 'the console had none; this is the regression that matters')
      .toMatch(/:focus-visible\s*\{[^}]*outline:/);
  });

  it('uses the accent, which is toned for both themes', () => {
    const rule = css().match(/^:focus-visible\s*\{[^}]*\}/m)?.[0] ?? '';
    expect(rule).toContain('var(--color-accent)');
    // Offset, or the ring sits on the element's own border and reads as a thick edge.
    expect(rule).toMatch(/outline-offset:\s*2px/);
  });

  it('does not use :focus, which rings a mouse click too', () => {
    expect(css()).not.toMatch(/^:focus\s*\{/m);
  });
});
