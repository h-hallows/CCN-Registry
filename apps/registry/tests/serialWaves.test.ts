/**
 * How many waves the console waits for, not how many statements it issues.
 *
 * WHY THIS IS A DIFFERENT TEST FROM `queryVolume`. That file counts statements and rows,
 * and it is right to: it caught a defect that issued the same three statements while one
 * of them returned the whole table. But statement count says nothing about LATENCY on
 * this architecture, and latency is what the operator feels.
 *
 * Every `consoleDb().query` is a `withRole` transaction: connect, BEGIN, SET LOCAL ROLE,
 * two `set_config`s, the statement, COMMIT. Six round trips per logical query. So four
 * reads awaited one after another cost twenty-four, and the same four in a `Promise.all`
 * cost six — the same statements, the same rows, a quarter of the waiting.
 *
 * `getToday` is where this matters most, because `app/(app)/layout.tsx` awaits it to
 * render one integer in the nav badge and that layout wraps all sixteen screens.
 *
 * MEASURED BY OVERLAP, which is the only honest way. A test that counts `await` keywords
 * in the source is a test about text; this one records when each statement starts and
 * finishes and asks how many were in flight together. A revert to sequential awaits
 * produces a maximum concurrency of one and fails here, whatever the source looks like.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { DbHandle } from '@h-hallows/core/db';
import { seededDb } from '@h-hallows/core/testing';

interface Span { sql: string; start: number; end: number }

const log = vi.hoisted(() => ({ spans: [] as { sql: string; start: number; end: number }[], on: false }));

vi.mock('@/lib/consoleDb', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/consoleDb')>();
  return {
    ...actual,
    consoleDb: async () => {
      const inner = await actual.consoleDb();
      const timed = async (
        run: (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>,
        sql: string,
        params?: unknown[],
      ) => {
        if (!log.on) return run(sql, params);
        const start = performance.now();
        try {
          return await run(sql, params);
        } finally {
          log.spans.push({ sql, start, end: performance.now() });
        }
      };
      return {
        query: (sql: string, params?: unknown[]) => timed(inner.query, sql, params),
        transaction: <T>(fn: (tx: { query: (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]> }) => Promise<T>) =>
          inner.transaction((tx) => fn({
            query: (sql: string, params?: unknown[]) =>
              timed((s, p) => tx.query(s, p), sql, params),
          } as never)),
      };
    },
  };
});

const TEST_CTX = { actor: 'waves@ccn.test', ip: null, userAgent: null };
let db: DbHandle;

beforeAll(async () => { db = await seededDb(); expect(db).toBeDefined(); });

/** The most statements that were in flight at the same moment. */
function peakConcurrency(spans: Span[]): number {
  const edges = spans
    .flatMap((s) => [{ at: s.start, d: 1 }, { at: s.end, d: -1 }])
    .sort((a, b) => a.at - b.at || a.d - b.d);
  let now = 0;
  let peak = 0;
  for (const e of edges) {
    now += e.d;
    peak = Math.max(peak, now);
  }
  return peak;
}

async function spansOf(fn: () => Promise<unknown>): Promise<Span[]> {
  log.spans = [];
  log.on = true;
  try {
    await fn();
  } finally {
    log.on = false;
  }
  return [...log.spans];
}

describe('the read behind every console screen', () => {
  it('issues its independent reads together, not one after another', async () => {
    const { getToday } = await import('@/lib/queries/today');
    const spans = await spansOf(() => getToday(TEST_CTX, new Date('2026-12-08T12:00:00Z')));

    // Non-vacuity: a mock that recorded nothing would make the assertion below pass.
    expect(spans.length, 'no statement was recorded, so this measures nothing')
      .toBeGreaterThan(3);

    /*
     * Three or more in flight. The wave is four — the roster standing plus three case
     * reads — and `rosterRows` fans out three of its own inside the first of those, so
     * the true peak is higher. Asserted at three rather than at the exact number so a
     * read legitimately added to or removed from the wave does not fail this, while a
     * revert to sequential awaits (peak of one) does.
     */
    expect(
      peakConcurrency(spans),
      'getToday serialised its reads again. Each one is a six-round-trip transaction, '
      + 'and this function is awaited by the layout on all sixteen console screens.',
    ).toBeGreaterThanOrEqual(3);
  });

  it('and the roster read behind it does the same', async () => {
    const { listProvidersWithStanding } = await import('@/lib/queries/providers');
    const spans = await spansOf(
      () => listProvidersWithStanding(TEST_CTX, new Date('2026-12-08T12:00:00Z')));
    expect(spans.length).toBeGreaterThan(2);
    expect(
      peakConcurrency(spans),
      'rosterRows serialised providers, credentials and history again',
    ).toBeGreaterThanOrEqual(2);
  });

  it('still records exactly one read of the roster and one of today', async () => {
    /*
     * The thing parallelising must not break. `rosterRows` is `cache()`d and writes one
     * audit row per request; moving the reads into a wave must not turn that into two,
     * because an audit trail saying the operator read the roster twice describes an
     * event that did not happen.
     */
    const { getToday } = await import('@/lib/queries/today');
    const spans = await spansOf(() => getToday(TEST_CTX, new Date('2026-12-08T13:00:00Z')));
    const inserts = spans.filter((s) => /INSERT INTO audit_log/i.test(s.sql));
    const entities = inserts.map((s) => s.sql);
    expect(entities.length, `expected two audit writes, got ${entities.length}`).toBe(2);
  });
});
