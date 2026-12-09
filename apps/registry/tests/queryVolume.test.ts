/**
 * What a read COSTS, asserted as a rule rather than measured once by hand.
 *
 * WHAT THIS CLOSES. `getProviderWithStanding` answered "one provider by id" by loading
 * every provider, every live credential and the engagement history of the whole
 * `referrals` × `cases` join, and then calling `.find()` on the result. A case screen
 * names a primary and up to four alternates, so one render did that five times —
 * fifteen statements and five full scans of `credentials` to describe five rows. Nothing
 * failed, because the answer was always correct; it was correct and it did not scale,
 * and no test in any of the three repositories could see the difference between the two.
 *
 * WHY THE ASSERTION IS SHAPED THIS WAY. A test that pinned a statement count would pass
 * for the old implementation on a seed with one provider, and that is exactly the seed a
 * reviewer runs. So the rule is about GROWTH: the statements a single-provider read
 * issues must not change when the roster gets ten more people in it. An implementation
 * that reads the whole table cannot satisfy that, whatever the count happens to be.
 *
 * The second rule is about SHAPE, and it is the one that names the defect in words: a
 * read of one provider may not issue an unscoped statement against `providers` or
 * `credentials`. That catches the regression on the first run after someone reaches for
 * `listProvidersWithStanding` again because it was already there — which is how the
 * original was written.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { DbHandle } from '@h-hallows/core/db';
import { seededDb } from '@h-hallows/core/testing';

/**
 * Every statement the query layer issues, in order, and HOW MANY ROWS each brought
 * back. The row count is the part that matters: see the growth test below, which passed
 * against the defect when it counted statements, because the old implementation issued
 * the same three — one of them returning the whole table.
 */
const log = vi.hoisted(() => ({ sql: [] as string[], rows: 0, on: false }));

vi.mock('@/lib/consoleDb', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/consoleDb')>();
  return {
    ...actual,
    consoleDb: async () => {
      const inner = await actual.consoleDb();
      return {
        query: async (sql: string, params?: unknown[]) => {
          const res = await inner.query(sql, params);
          if (log.on) { log.sql.push(sql); log.rows += res.length; }
          return res;
        },
        /*
         * A transaction's inner statements are counted too, because `audit` and
         * `auditRead` run inside one and a read that logs four times is still four
         * round trips. The wrapper is on `tx.query` rather than on the transaction so
         * the shape assertions see the real SQL.
         */
        transaction: <T>(fn: (tx: { query: (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]> }) => Promise<T>) =>
          inner.transaction((tx) => fn({
            query: async (sql: string, params?: unknown[]) => {
              const res = await tx.query(sql, params);
              if (log.on) { log.sql.push(sql); log.rows += res.length; }
              return res;
            },
          } as never)),
      };
    },
  };
});

const TEST_CTX = { actor: 'volume@ccn.test', ip: null, userAgent: null };

let db: DbHandle;
let providerId: string;

/** Runs `fn` and returns the statements it issued and the rows they brought back. */
async function costOf(fn: () => Promise<unknown>): Promise<{ sql: string[]; rows: number }> {
  log.sql = [];
  log.rows = 0;
  log.on = true;
  try {
    await fn();
  } finally {
    log.on = false;
  }
  return { sql: [...log.sql], rows: log.rows };
}

beforeAll(async () => {
  db = await seededDb();
  const [p] = await db.query<{ id: string }>(
    `SELECT id FROM providers WHERE deleted_at IS NULL ORDER BY created_at, id LIMIT 1`);
  providerId = p!.id;
});

describe('reading one provider', () => {
  it('issues no statement that reads the whole roster', async () => {
    const { getProviderWithStanding } = await import('@/lib/queries/providers');
    const { sql } = await costOf(() => getProviderWithStanding(TEST_CTX, providerId));

    expect(sql.length).toBeGreaterThan(0);
    for (const s of sql) {
      /*
       * Named by table, not by matching the statement text, so a rewritten query is
       * still covered. Either the statement is scoped to the providers asked for or it
       * is not a statement about providers at all — the audit insert is the third kind.
       *
       * TWO SPELLINGS OF SCOPED, and the second was added when the single-provider read
       * became a thin wrapper over `getProvidersWithStanding`. `= ANY($1::uuid[])` is
       * scoped to an explicit id list, which is the same guarantee as `= $1` and is what
       * lets one statement answer for a primary and four alternates. What this rule
       * forbids is a read with NO id predicate at all — loading the roster and calling
       * `.find()`, which is the defect it was written for.
       */
      const scopedToIds = /\bp?\.?id = \$1\b|\bp?\.?id = ANY\(\$1/;
      if (/\bFROM providers\b/i.test(s)) {
        expect(s, `unscoped read of providers:\n${s}`).toMatch(scopedToIds);
      }
      if (/\bFROM credentials\b/i.test(s)) {
        expect(s, `unscoped read of credentials:\n${s}`)
          .toMatch(/provider_id = \$1|provider_id = ANY\(\$1/);
      }
      if (/\bFROM referrals\b/i.test(s)) {
        expect(s, `unscoped read of the engagement history:\n${s}`)
          .toMatch(/r\.provider_id = \$1|r\.provider_id = ANY\(\$1/);
      }
    }
  });

  it('costs the same with ten more providers on the roster', async () => {
    const { getProviderWithStanding } = await import('@/lib/queries/providers');
    const before = await costOf(() => getProviderWithStanding(TEST_CTX, providerId));

    for (let i = 0; i < 10; i += 1) {
      await db.query(
        `INSERT INTO providers (full_name, type, status, areas)
         VALUES ($1, 'companion', 'active', ARRAY['Beverly Hills'])`,
        [`Volume Filler ${i}`],
      );
    }

    const after = await costOf(() => getProviderWithStanding(TEST_CTX, providerId));

    /*
     * ROWS, not statements, and that distinction was measured rather than reasoned.
     * This test first asserted the statement COUNT, and it passed against the defect:
     * loading the roster and calling `.find()` is also three statements. The count was
     * identical and the work was not, which is the whole shape of this finding.
     */
    expect(after.rows).toBe(before.rows);
    expect(after.sql.length).toBe(before.sql.length);

    // And it still answers the question it was asked.
    const standing = await getProviderWithStanding(TEST_CTX, providerId);
    expect(standing?.provider.id).toBe(providerId);
  });

  it('records one read of that provider, and no read of the roster', async () => {
    const { getProviderWithStanding } = await import('@/lib/queries/providers');
    const [before] = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM audit_log
        WHERE entity = 'provider' AND entity_id IS NULL AND actor = $1`,
      [TEST_CTX.actor],
    );

    await getProviderWithStanding(TEST_CTX, providerId);

    const [after] = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM audit_log
        WHERE entity = 'provider' AND entity_id IS NULL AND actor = $1`,
      [TEST_CTX.actor],
    );
    /*
     * The old implementation logged BOTH — a roster read, because it genuinely read the
     * roster, and then a read of the one provider. The log is what somebody reads months
     * later to work out who looked at whom, so an entry saying the operator read every
     * provider on the roster when they opened one case screen describes something that
     * did not happen.
     */
    expect(after!.n).toBe(before!.n);

    const [mine] = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM audit_log
        WHERE entity = 'provider' AND entity_id = $1 AND actor = $2`,
      [providerId, TEST_CTX.actor],
    );
    expect(mine!.n).toBeGreaterThan(0);
  });
});

describe('a case screen reading its primary and its alternates', () => {
  /**
   * `/cases/[caseId]` names a primary and up to four alternates, and called the
   * single-provider read once for each: three statements plus an audit write, each one a
   * `withRole` transaction of six round trips. Five providers was twenty transactions,
   * about a hundred and twenty round trips, and twenty pooled connections for five rows
   * — against a ceiling of sixteen, on the densest screen in the console.
   *
   * The `Promise.all` over the alternates was already there and was right. It is what
   * turned a latency problem into a connection-exhaustion one.
   */
  async function someProviders(n: number): Promise<string[]> {
    const rows = await db.query<{ id: string }>(
      `SELECT id::text AS id FROM providers WHERE deleted_at IS NULL
        ORDER BY created_at, id LIMIT $1`, [n]);
    expect(rows.length, `fewer than ${n} providers in the seed`).toBe(n);
    return rows.map((r) => r.id);
  }

  it('costs the same statements for five providers as for one', async () => {
    const { getProvidersWithStanding } = await import('@/lib/queries/providers');
    const oneId = await someProviders(1);
    const fiveIds = await someProviders(5);
    const one = await costOf(() => getProvidersWithStanding(TEST_CTX, oneId));
    const five = await costOf(() => getProvidersWithStanding(TEST_CTX, fiveIds));
    expect(one.sql.length, 'nothing was issued, so this measures nothing')
      .toBeGreaterThan(2);
    expect(
      five.sql.length,
      'reading five providers issued more statements than reading one',
    ).toBe(one.sql.length);
  });

  it('writes one audit row per provider, which batching must not trade away', async () => {
    /*
     * THE PART THAT IS NOT A PERFORMANCE QUESTION. Each provider used to get its own
     * `auditRead(ctx, 'provider', id)`. A batched read that recorded one row for the
     * screen would have lost the per-subject trail, and § 3.8 is "who looked at this
     * record" — a row saying the operator looked at a screen does not answer it.
     */
    const { getProvidersWithStanding } = await import('@/lib/queries/providers');
    const ids = await someProviders(5);
    const actor = 'volume-batch@ccn.test';
    await getProvidersWithStanding({ ...TEST_CTX, actor }, ids);

    const rows = await db.query<{ entity_id: string }>(
      `SELECT entity_id::text AS entity_id FROM audit_log
        WHERE actor = $1 AND entity = 'provider' AND action = 'read'
        ORDER BY entity_id`, [actor]);
    expect(rows.map((r) => r.entity_id).sort()).toEqual([...ids].sort());
  });

  it('records nothing for an id that does not resolve', async () => {
    /*
     * The old path returned null before its audit write, so a dangling
     * `alternateProviderIds` entry was never recorded as a read of something that is not
     * there. That has to survive: an audit row naming a provider who does not exist is a
     * trail that invents an event.
     */
    const { getProvidersWithStanding } = await import('@/lib/queries/providers');
    const actor = 'volume-missing@ccn.test';
    const ghost = '00000000-0000-4000-8000-00000000dead';
    const found = await getProvidersWithStanding({ ...TEST_CTX, actor }, [ghost]);
    expect(found.size, 'a provider that does not exist was shaped anyway').toBe(0);

    const [n] = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM audit_log WHERE actor = $1`, [actor]);
    expect(n!.n, 'a read was recorded against a provider that does not exist').toBe(0);
  });
});

describe('screening several cases', () => {
  /**
   * `screenCase` reads the WHOLE roster and the WHOLE credentials table — correctly, because
   * the question it answers is "who on the roster clears this case's filters". The defect
   * was asking it once per case in a loop, from `standingOn`, which
   * `saveProviderFields` calls TWICE per save (the before/after diff is what produces
   * the "no longer clears the filters" note and the `casesNoLongerCleared` audit field,
   * so both calls are load-bearing).
   *
   * A provider standing on five live cases therefore cost 2 × (1 + 4×5) = 42 statements
   * on one connection inside one transaction, ten of them full reads of `providers`, to
   * answer a question about one provider — and inside a `tx`, so no amount of
   * `Promise.all` would have helped.
   */
  async function liveCaseIds(n: number): Promise<string[]> {
    const rows = await db.query<{ id: string }>(
      `SELECT c.id::text AS id FROM cases c
        WHERE c.deleted_at IS NULL AND c.status <> 'ended'
        ORDER BY c.created_at, c.id LIMIT $1`, [n]);
    expect(rows.length, `fewer than ${n} live cases in the seed`).toBe(n);
    return rows.map((r) => r.id);
  }

  it('costs the same statements for four cases as for one', async () => {
    const { screenCases } = await import('@/lib/queries/match');
    const { consoleDb } = await import('@/lib/consoleDb');

    const one = await liveCaseIds(1);
    const four = await liveCaseIds(4);

    const costOne = await costOf(async () => {
      const { transaction } = await consoleDb();
      await transaction((tx) => screenCases(tx as never, one));
    });
    const costFour = await costOf(async () => {
      const { transaction } = await consoleDb();
      await transaction((tx) => screenCases(tx as never, four));
    });

    // Non-vacuity: a function that issued nothing would satisfy the equality below.
    expect(costOne.sql.length, 'screenCases issued no statement').toBeGreaterThan(2);

    /*
     * STATEMENTS, and that is the opposite of the sibling test above. There the count
     * was identical and the work was not; here the work is identical — the roster is
     * read once either way — and it was the count that used to grow with N.
     */
    expect(
      costFour.sql.length,
      'screening four cases issued more statements than screening one, so something '
      + 'went back to reading the roster per case',
    ).toBe(costOne.sql.length);
  });

  it('gives each case the same answer it gives alone', async () => {
    /*
     * The answer has to survive the batching, or this is a faster wrong answer. Each
     * case's shortlist must be identical whether it was screened on its own or in a
     * batch of four — which is also what proves the per-household history is still
     * per-household rather than smeared across the batch.
     */
    const { screenCase, screenCases } = await import('@/lib/queries/match');
    const { consoleDb } = await import('@/lib/consoleDb');
    const { transaction } = await consoleDb();
    const ids = await liveCaseIds(4);

    const batched = await transaction((tx) => screenCases(tx as never, ids));
    for (const id of ids) {
      const alone = await transaction((tx) => screenCase(tx as never, id));
      const inBatch = batched.get(id);
      expect(inBatch, `case ${id} is missing from the batch`).toBeDefined();
      expect(inBatch!.eligible.map((e) => e.providerId))
        .toEqual(alone!.eligible.map((e) => e.providerId));
      expect(inBatch!.excluded.map((e) => `${e.providerId}:${e.exclusion.detail}`))
        .toEqual(alone!.excluded.map((e) => `${e.providerId}:${e.exclusion.detail}`));
    }
  });

  it('and the save path asks for them together rather than one at a time', async () => {
    /*
     * `standingOn` is module-private and stays that way — exporting it to make this
     * assertion would widen the module's surface for a test's convenience. What is
     * checkable without that is which function it calls, which is the whole fix.
     */
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const raw = readFileSync(
      join(import.meta.dirname, '..', 'lib/queries/providerEdits.ts'), 'utf8');
    // Comments stripped, because the comment explaining the old shape quotes it — and a
    // source assertion that reads its own explanation as a violation is the rule this
    // repository keeps relearning: a rule that cannot tell its own explanation from a
    // violation gets satisfied by deleting the explanation.
    const src = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(src, 'providerEdits no longer batches its screens').toContain('screenCases(');
    expect(src, 'a per-case screen is back in providerEdits')
      .not.toMatch(/await screenCase\(/);
  });
});

describe('the roster itself', () => {
  it('is three statements plus its audit row, however many providers there are', async () => {
    const { listProvidersWithStanding } = await import('@/lib/queries/providers');
    const { sql } = await costOf(() => listProvidersWithStanding(TEST_CTX));
    const reads = sql.filter((s) => /^\s*SELECT/i.test(s));
    /*
     * Three: the providers, their credentials, and the engagement aggregate. This is a
     * count rather than a growth rule because the roster is ALLOWED to read the whole
     * table — what it must not do is read it per provider, which is the N+1 the case
     * screen used to pay. A fourth read appearing here is that regression.
     */
    expect(reads.length).toBe(3);
  });
});

describe('the screens whose cost grows with their own use', () => {
  /*
   * `/compliance` and `/audit` were the other two findings in this class, and they fail
   * in different directions.
   *
   * `/compliance` read core's NOT VALID constraint view on every render, which runs
   * `count(*) … WHERE NOT (<expr>)` per constraint — five sequential scans, because a
   * CHECK expression is not indexed. Core 0048 gave the view a ceiling and a third
   * state: NULL for "not counted". The rule below is that this screen SELECTS that
   * state, because `WHERE violating_rows > 0` drops NULLs and would have made the
   * queue's largest entries disappear silently.
   *
   * `/audit` read the whole log twice to produce one summary, on the one table in this
   * schema that grows every time anybody reads anything. The rule is the pass count.
   */
  it('the compliance queue selects the uncounted state as well as the counted one', async () => {
    const { readFile } = await import('node:fs/promises');
    const src = await readFile('lib/queries/compliance.ts', 'utf8');
    expect(src).toMatch(/violating_rows IS NULL OR violating_rows > 0/);
    // And it shows them first, because an uncounted table can only be found here.
    expect(src).toMatch(/ORDER BY violating_rows DESC NULLS FIRST/);
  });

  it('the compliance screen renders "not counted" rather than a number', async () => {
    const { readFile } = await import('node:fs/promises');
    const page = await readFile('app/(app)/compliance/page.tsx', 'utf8');
    expect(page).toMatch(/u\.violatingRows === null/);
    expect(page).toContain('not counted');
  });

  it('the integrity summary reads the log once', async () => {
    const { integrity } = await import('@/lib/queries/audit');
    const { sql } = await costOf(() => integrity(TEST_CTX));
    /*
     * The whole-log passes, counted by shape: a statement with no WHERE that aggregates
     * over `audit_log`. The per-entity `NOT EXISTS` counts are deliberately NOT merged
     * into one clever query — the module says why, and they are served by
     * `audit_log_entity_idx` — so they are excluded by the WHERE they carry.
     */
    const fullPasses = sql.filter((statement) => {
      /*
       * `FILTER (WHERE …)` is an aggregate's own clause, not a restriction on the rows
       * read — the whole point of the one statement is that it reads every row once and
       * splits the counts with those filters. Stripped first, or this rule would count
       * the fixed version as having a WHERE and pass against the defect.
       */
      const restriction = statement.replace(/FILTER\s*\(WHERE[^)]*\)/gi, '');
      return /FROM audit_log\b/i.test(restriction) && !/\bWHERE\b/i.test(restriction);
    });
    expect(fullPasses.length, `full passes over the log:\n${fullPasses.join('\n---\n')}`)
      .toBe(1);
  });
});

describe('the Today screen is built once per page view', () => {
  /*
   * `getToday` is memoised per request with React's `cache`, and React's cache is a
   * no-op outside a render — so the suite cannot observe the dedupe by calling it twice.
   * What the suite CAN hold is the condition the dedupe depends on, which is the part a
   * later edit would quietly break: the app layout and the /today page must call it with
   * the SAME arguments. Two equal Dates are two cache keys, so passing `now` here would
   * rebuild the whole screen — three statements and the entire roster — for the second
   * caller, and nothing would look wrong.
   */
  it('the layout and the page call getToday with the same arguments', async () => {
    const { readFile } = await import('node:fs/promises');
    const layout = await readFile('app/(app)/layout.tsx', 'utf8');
    const page = await readFile('app/(app)/today/page.tsx', 'utf8');
    // The DISTINCT argument lists, because both files also name the call in a comment
    // explaining this rule, and a mention is not a call site. What matters is that no
    // argument list other than `ctx` appears in either file.
    const callsIn = (src: string) => [...new Set(
      [...src.matchAll(/getToday\(([^)]*)\)/g)].map((m) => m[1]!.trim()),
    )];

    expect(callsIn(layout)).toEqual(['ctx']);
    expect(callsIn(page)).toEqual(['ctx']);
  });
});
