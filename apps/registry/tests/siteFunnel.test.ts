/**
 * The public site's funnel, read by the console — work order 04 T71.
 *
 * THE RISK THIS FILE IS ABOUT IS NOT A WRONG NUMBER, it is a number that is right and
 * read wrongly. Every figure on that screen has a plausible wrong reading that costs
 * money to act on, so the assertions are as much about what the screen refuses to print
 * as about what it computes.
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DbHandle } from '@h-hallows/core/db';
import { seededDb, TEST_CTX } from '@h-hallows/core/testing';
import { MIN_FUNNEL_SAMPLE } from '@h-hallows/core/domain';
import { siteFunnel, WINDOW_DAYS } from '@/lib/queries/siteFunnel';

let db: DbHandle;

beforeAll(async () => { db = await seededDb(); });

beforeEach(async () => {
  /*
   * The row guard refuses a DELETE inside ninety days and TRUNCATE outright, which is
   * the point of it — so the fixture is cleared as the owner with the trigger disabled
   * for the statement, the same way other append-only tables are reset in this suite.
   */
  await db.query(`ALTER TABLE site_events DISABLE TRIGGER trg_site_event_is_a_fact`);
  await db.query(`DELETE FROM site_events`);
  await db.query(`ALTER TABLE site_events ENABLE TRIGGER trg_site_event_is_a_fact`);
});

/** One visit's worth of events, at an offset in days from now. */
async function event(
  name: string, visit: string, opts: { field?: string; daysAgo?: number } = {},
): Promise<void> {
  await db.query(
    `INSERT INTO site_events (name, path, visit, field, at)
     VALUES ($1::site_event_name, '/enquire', $2, $3, now() - ($4 || ' days')::interval)`,
    [name, visit, opts.field ?? null, String(opts.daysAgo ?? 0)],
  );
}

const hex = (n: number) => n.toString(16).padStart(16, '0');

describe('the headline refuses to exist below the sample floor', () => {
  it('reports counts and no percentage from a handful of visits', async () => {
    for (let i = 0; i < 10; i += 1) await event('inquiry_started', hex(i));
    await event('inquiry_submitted', hex(0));

    const result = await siteFunnel(TEST_CTX);
    expect(result.counts.started).toBe(10);
    expect(result.counts.submitted).toBe(1);
    expect(result.conversion.known).toBe(false);
    expect(result.conversion).not.toHaveProperty('percent');
    expect(result.comparable).toBe(false);
  });

  /*
   * The specific lie: one submission in ten starts is "10%", a number somebody would
   * put in a deck. The floor is the only thing standing between that figure and a
   * decision made on it.
   */
  it('divides once the floor is reached, and uses starts as the denominator', async () => {
    for (let i = 0; i < MIN_FUNNEL_SAMPLE; i += 1) await event('inquiry_started', hex(i));
    for (let i = 0; i < 5; i += 1) await event('inquiry_submitted', hex(i));

    const result = await siteFunnel(TEST_CTX);
    expect(result.conversion).toEqual({ known: true, percent: 20, of: MIN_FUNNEL_SAMPLE });
  });
});

describe('a submission with no start is reported and not folded in', () => {
  it('counts it separately, because it is the no-JavaScript path working', async () => {
    for (let i = 0; i < MIN_FUNNEL_SAMPLE; i += 1) await event('inquiry_started', hex(i));
    for (let i = 0; i < 4; i += 1) await event('inquiry_submitted', hex(i));
    // A visit that never recorded a start: the form posted natively to its real action.
    await event('inquiry_submitted', hex(900));

    const result = await siteFunnel(TEST_CTX);
    expect(result.submittedWithoutStart).toBe(1);
    /*
     * And the rate is unchanged by it. Folding it in would make the denominator and the
     * numerator describe different populations, which is how a funnel starts flattering
     * itself.
     */
    expect(result.conversion).toMatchObject({ of: MIN_FUNNEL_SAMPLE });
  });

  it('does not count a start that happened later in the same visit', async () => {
    /*
     * Ordering matters: the start must precede the submission. Somebody who sends one
     * enquiry natively and then begins a second one in the same tab has one orphan
     * submission, not none.
     */
    await event('inquiry_submitted', hex(1), { daysAgo: 2 });
    await event('inquiry_started', hex(1), { daysAgo: 1 });
    expect((await siteFunnel(TEST_CTX)).submittedWithoutStart).toBe(1);
  });
});

describe('where people stop', () => {
  it('orders fields by count and folds anything unrecognised into unknown', async () => {
    for (const field of ['phone', 'phone', 'phone', 'message', 'message']) {
      await event('inquiry_abandoned', hex(Math.random() * 1e9 | 0), { field });
    }
    await event('inquiry_abandoned', hex(77));

    const result = await siteFunnel(TEST_CTX);
    expect(result.abandonment).toEqual([
      { field: 'phone', count: 3 },
      { field: 'message', count: 2 },
      { field: 'unknown', count: 1 },
    ]);
  });
});

describe('the window is the one the database can honour', () => {
  it('ignores events older than the retention floor', async () => {
    await event('inquiry_started', hex(1), { daysAgo: WINDOW_DAYS + 5 });
    await event('inquiry_started', hex(2), { daysAgo: 1 });

    const result = await siteFunnel(TEST_CTX);
    expect(result.counts.started).toBe(1);
    expect(result.visits).toBe(1);
  });
});

describe('what the table will not accept, proved at the database', () => {
  /*
   * These are core's rules and core tests them in isolation; they are re-proved here
   * against the same handle the console reads through, because a CHECK that exists in a
   * migration and not in the deployed database is the failure this screen would show as
   * a plausible number.
   */
  it('refuses a path carrying a query string', async () => {
    await expect(db.query(
      `INSERT INTO site_events (name, path, visit)
       VALUES ('phone_tapped', '/enquire?utm_term=hospice+nurse', $1)`, [hex(1)],
    )).rejects.toThrow();
  });

  it('refuses an event name that is not one of the eight', async () => {
    await expect(db.query(
      `INSERT INTO site_events (name, path, visit)
       VALUES ('page_view', '/', $1)`, [hex(1)],
    )).rejects.toThrow();
  });

  it('refuses to edit an event, because it is a fact about a moment', async () => {
    await event('phone_tapped', hex(1));
    await expect(db.query(`UPDATE site_events SET path = '/'`)).rejects.toThrow(/not edited/);
  });

  it('refuses to delete a recent one, because that is how a figure gets improved', async () => {
    await event('inquiry_abandoned', hex(1));
    await expect(db.query(`DELETE FROM site_events`))
      .rejects.toThrow(/ninety days/);
  });
});

describe('the console reads it and the public role cannot', () => {
  it('has no SELECT for ccn_app', async () => {
    const [row] = await db.query<{ can: boolean }>(
      `SELECT has_table_privilege('ccn_app', 'site_events', 'SELECT') AS can`);
    expect(row!.can).toBe(false);
  });

  it('has INSERT for ccn_app, which is how the front door writes one', async () => {
    const [row] = await db.query<{ can: boolean }>(
      `SELECT has_table_privilege('ccn_app', 'site_events', 'INSERT') AS can`);
    expect(row!.can).toBe(true);
  });

  /*
   * The matcher must not see it either. `ccn_match` exists to run the shortlist screen
   * with as little reach as possible, and a funnel is not part of that screen.
   */
  it('gives the matcher nothing at all', async () => {
    const [row] = await db.query<{ s: boolean; i: boolean }>(
      `SELECT has_table_privilege('ccn_match', 'site_events', 'SELECT') AS s,
              has_table_privilege('ccn_match', 'site_events', 'INSERT') AS i`);
    expect(row).toEqual({ s: false, i: false });
  });
});

describe('the interpretation notes are on the screen, not in a wiki', () => {
  const source = (): string => readFileSync(
    join(new URL('..', import.meta.url).pathname, 'components/SiteFunnel.tsx'), 'utf8',
  );

  it('renders the cost-page note beside the cost-page figure', () => {
    const text = source();
    expect(text).toContain('COST_PAGE_NOTE');
    expect(text).toContain('PHONE_NOTE');
  });

  /*
   * The negative that matters: no percentage anywhere near the per-field abandonment
   * table. Eleven fields splitting an already small number means the ORDER is the
   * finding and a share column would be noise dressed as precision.
   */
  it('prints no share column on the abandonment table', () => {
    /*
     * THE ROWS, NOT THE PARAGRAPH UNDER THEM — and the first version of this failed on
     * its own explanation, which is the trap INVARIANTS.md names: a rule that cannot
     * tell its own explanation from a violation gets satisfied by deleting the
     * explanation. The footnote says "a percentage per field would be noise dressed as
     * precision", and a sweep for /percent/ over the whole section matched that
     * sentence. Deleting the sentence would have made the test pass and the screen
     * worse.
     *
     * So the assertion is on the `<tbody>` — the cells that render — where a share
     * column would actually appear.
     */
    const text = source();
    const body = text.slice(
      text.indexOf('<tbody>', text.indexOf('Last field reached')),
      text.indexOf('</tbody>', text.indexOf('Last field reached')),
    );
    expect(body).toMatch(/\{count\}/);
    expect(body, 'a share column has appeared on the abandonment table')
      .not.toMatch(/%|percent|toFixed|\/\s*total/i);
  });
});
