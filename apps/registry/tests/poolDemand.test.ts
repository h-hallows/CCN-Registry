/**
 * How many pooled connections one page view actually wants.
 *
 * WHY THIS IS A TEST AND NOT A NUMBER IN A COMMENT. `poolLimits` in core justifies
 * `max: 16` with "one console page view opens up to sixteen concurrent transactions",
 * measured when every screen's panels went out in a `Promise.all` and each panel's query
 * took a connection for the length of a transaction. That number was right when it was
 * written and nothing has recomputed it since — and the work that followed moved it in
 * BOTH directions: the layout's reads went from one at a time to a wave, while
 * `/cases/[caseId]` went from twenty concurrent connections to three.
 *
 * Saturation here is the worst-shaped failure this codebase has had. `poolLimits`
 * records it: with `connectionTimeoutMillis` unset, `pg` waited forever, so a saturated
 * pool presented as a page that never finished — no error, no log line, nothing in the
 * audit trail. The timeout is 10 seconds now, so it fails loudly, but a page that fails
 * loudly at 2am is still a page that failed.
 *
 * So the ceiling is pinned against the measured demand rather than against anybody's
 * recollection of it. A future fan-out that would exhaust the pool fails here.
 *
 * MEASURED AT THE JAVASCRIPT BOUNDARY, deliberately. The embedded driver these tests run
 * against takes `max: 1` and serialises internally, so counting its connections would
 * measure the driver. What decides pool demand is how many `withRole` transactions are
 * in flight at once, and that is the same number whichever driver is underneath.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { DbHandle } from '@h-hallows/core/db';
import { poolLimits } from '@h-hallows/core/db';
import { seededDb } from '@h-hallows/core/testing';

const log = vi.hoisted(() => ({
  spans: [] as { start: number; end: number }[],
  on: false,
}));

/*
 * Counted per TRANSACTION, not per statement. `withRole` holds one connection for the
 * whole transaction — BEGIN, the role switch, the set_configs, the statement, COMMIT —
 * so two statements inside one callback are one connection, and two separate
 * `consoleDb().query` calls are two.
 */
vi.mock('@/lib/consoleDb', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/consoleDb')>();
  return {
    ...actual,
    consoleDb: async () => {
      const inner = await actual.consoleDb();
      const held = async <T>(run: () => Promise<T>): Promise<T> => {
        if (!log.on) return run();
        const start = performance.now();
        try {
          return await run();
        } finally {
          log.spans.push({ start, end: performance.now() });
        }
      };
      return {
        query: (sql: string, params?: unknown[]) => held(() => inner.query(sql, params)),
        transaction: <T>(fn: never) => held(() => inner.transaction(fn)),
      };
    },
  };
});

const CTX = { actor: 'pool@ccn.test', ip: null, userAgent: null };
let db: DbHandle;

beforeAll(async () => { db = await seededDb(); expect(db).toBeDefined(); });

/** The most connections held at the same moment. */
function peak(spans: { start: number; end: number }[]): number {
  const edges = spans
    .flatMap((s) => [{ at: s.start, d: 1 }, { at: s.end, d: -1 }])
    .sort((a, b) => a.at - b.at || a.d - b.d);
  let now = 0;
  let most = 0;
  for (const e of edges) {
    now += e.d;
    most = Math.max(most, now);
  }
  return most;
}

async function demandOf(fn: () => Promise<unknown>): Promise<number> {
  log.spans = [];
  log.on = true;
  try {
    await fn();
  } finally {
    log.on = false;
  }
  expect(log.spans.length, 'nothing was issued, so this measures nothing')
    .toBeGreaterThan(0);
  return peak(log.spans);
}

describe('what one page view asks of the pool', () => {
  const today = new Date('2026-12-09T12:00:00Z');

  it('the signed-in layout, which runs on all sixteen screens', async () => {
    const { getToday } = await import('@/lib/queries/today');
    const { queueCounts } = await import('@/lib/queries/queues');
    const { schemaState } = await import('@/lib/schemaState');

    const demand = await demandOf(() => Promise.all([
      // NavWithCounts
      Promise.all([getToday(CTX, today), queueCounts()]),
      // DeploymentBanner, which streams beside it
      schemaState(),
    ]));

    // eslint-disable-next-line no-console
    console.log(`[pool] layout peak: ${demand}`);
    expect(demand, 'the layout alone wants more than half the pool').toBeLessThanOrEqual(8);
  });

  it('the densest page, which renders beside it', async () => {
    /*
     * `/cases/[caseId]` fans out ten reads, one of which used to expand to one call per
     * provider. Measured here through the batched read, which is the change that made
     * the arithmetic worth redoing.
     */
    const { getProvidersWithStanding } = await import('@/lib/queries/providers');
    const [row] = await db.query<{ id: string }>(
      `SELECT id::text AS id FROM providers WHERE deleted_at IS NULL
        ORDER BY created_at, id LIMIT 5`);
    expect(row).toBeDefined();
    const ids = (await db.query<{ id: string }>(
      `SELECT id::text AS id FROM providers WHERE deleted_at IS NULL
        ORDER BY created_at, id LIMIT 5`)).map((r) => r.id);

    const demand = await demandOf(() => getProvidersWithStanding(CTX, ids, today));
    // eslint-disable-next-line no-console
    console.log(`[pool] primary + four alternates peak: ${demand}`);
    expect(demand, 'reading five providers wants a connection each again')
      .toBeLessThanOrEqual(4);
  });

  it('and the two together stay inside the ceiling, with room', async () => {
    /*
     * THE NUMBER THAT DECIDES THE CEILING, and it is the layout AND the page, because
     * Next renders them concurrently. One page view's demand is the sum, so measuring
     * either alone understates it — and the densest screen is the one to measure.
     */
    const { getToday } = await import('@/lib/queries/today');
    const { queueCounts } = await import('@/lib/queries/queues');
    const { schemaState } = await import('@/lib/schemaState');
    const { getProvidersWithStanding } = await import('@/lib/queries/providers');
    const { benchesFor, feedbackForCase } = await import('@/lib/queries/bench');
    const { consentsFor } = await import('@/lib/queries/consent');
    const { measureForCase } = await import('@/lib/queries/measure');

    const [kase] = await db.query<{ id: string; household_id: string }>(
      `SELECT c.id::text AS id, c.household_id::text AS household_id FROM cases c
        WHERE c.deleted_at IS NULL ORDER BY c.created_at, c.id LIMIT 1`);
    const ids = (await db.query<{ id: string }>(
      `SELECT id::text AS id FROM providers WHERE deleted_at IS NULL
        ORDER BY created_at, id LIMIT 5`)).map((r) => r.id);

    const demand = await demandOf(() => Promise.all([
      // The layout, streaming beside the page.
      Promise.all([getToday(CTX, today), queueCounts()]),
      schemaState(),
      // The page's own fan-out, with the reads that take only a case or a household.
      benchesFor(CTX, kase!.id),
      feedbackForCase(CTX, kase!.id),
      consentsFor(CTX, kase!.household_id),
      measureForCase(CTX, kase!.id),
      getProvidersWithStanding(CTX, ids, today),
    ]));

    const { max } = poolLimits({} as NodeJS.ProcessEnv, 'app') as { max: number };
    // eslint-disable-next-line no-console
    console.log(`[pool] one page view peak: ${demand} against a ceiling of ${max}`);

    /*
     * THE MEASUREMENT, AND WHAT IT DECIDED.
     *
     * This came out at sixteen against a ceiling of sixteen — and that is with FIVE of
     * this page's ten reads simulated. The real screen also reads portal users, the
     * case's documents, the posted fee maximum and the review-request state, so one page
     * view on the densest screen asks for more than the pool holds.
     *
     * That is a queue rather than an error: the seventeenth transaction waits for the
     * first to finish, and these finish in milliseconds. It becomes an error only when
     * the queue outlasts `connectionTimeoutMillis`, which is ten seconds. For one or two
     * operators it will not. The margin is nil, though, and `poolLimits` records what
     * saturation used to look like before the timeout existed: a page that never
     * finished, no error, no log line, nothing in the audit trail.
     *
     * RAISING `DATABASE_POOL_MAX` IS THE WRONG LEVER AND THAT IS THE FINDING. This pool
     * is per serverless instance, and concurrency on Vercel comes from the NUMBER of
     * instances rather than the size of each one's pool — so `max` multiplies by
     * instance count at the pooler, which has connection limits of its own that this
     * deployment does not own and cannot see. Doubling it to buy headroom for one screen
     * spends a shared budget to fix a local problem, and the symptom when that budget
     * runs out appears on every other request instead of this one.
     *
     * So the ceiling stays at sixteen and the lever is demand, which is what the work
     * above pulled: the layout from eleven to eight by composing four count queries into
     * one statement, and this page's provider reads from twenty concurrent connections
     * to three.
     *
     * THE ASSERTION IS A RATCHET, NOT A TARGET. It pins the number where measurement put
     * it so that the next fan-out which pushes it up fails here, in CI, rather than at
     * two in the morning on somebody's shift. Lower it when demand comes down; raising
     * it is the thing this test exists to make somebody argue for.
     */
    const MEASURED = 16;
    expect(
      demand,
      'one page view wants more of the pool than it did. Shrink a fan-out rather than '
      + 'raising DATABASE_POOL_MAX: this pool is per serverless instance, so max '
      + 'multiplies by instance count at the pooler and buys headroom with a budget '
      + 'this deployment does not own.',
    ).toBeLessThanOrEqual(MEASURED);

    // And the ceiling has not been quietly raised to make the line above pass.
    expect(max, 'DATABASE_POOL_MAX moved; the comment above says why that is the wrong '
      + 'lever, so this is here to make the change deliberate').toBe(16);
  });
});
