/**
 * Nothing in the console reaches the database on the owner's handle.
 *
 * WHAT THIS IS FOR. `consoleDb()` runs every statement as `ccn_console` with the operator
 * claim, so the policy matrix applies to the console for the first time. `getDb()`
 * returns the raw owner handle, which on the deployed Supabase database holds
 * `rolbypassrls` — verified there — and is therefore exempt from every policy on every
 * table. The two are one character apart at a call site and nothing but this file
 * distinguishes them.
 *
 * So the rule is a sweep rather than a habit: a new query function written next month
 * that reaches for `getDb()` because the file above it does is the whole failure, and it
 * would look exactly like working code.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { DbHandle } from '@h-hallows/core/db';
import { seededDb } from '@h-hallows/core/testing';
import { beforeAll } from 'vitest';
import { consoleDb } from '@/lib/consoleDb';
import { app } from './paths';

/**
 * The files that may hold the owner's handle, and why each one must.
 *
 * Both are cases where dropping to `ccn_console` with the operator claim would be
 * circular or impossible, not cases where it would merely be inconvenient.
 */
const MAY_USE_THE_OWNER_HANDLE: Record<string, string> = {
  'lib/consoleDb.ts':
    'It is the wrapper. It calls getDb() once and hands back a handle that drops the'
    + ' role, which is the only legitimate use of the raw handle in this application.',
  'lib/auth.ts':
    'It decides WHETHER the caller is an operator, and cannot ask under the operator'
    + ' claim, because the claim is what the answer is supposed to justify. It takes the'
    + ' raw handle in order to call withRole with NO claim — core 0042 gives ccn_console'
    + ' SELECT policies for operator sessions and operator users, so the lookup sees'
    + ' exactly what it is entitled to. Everything else in the file — the token exchange,'
    + ' the link request and the sign-out delete — goes through consoleDb() as of'
    + ' 6 December 2026, because DATABASE_URL names ccn_console and a claimless write to'
    + ' users or auth_tokens matches no policy.',
  'lib/schemaState.ts':
    'For `handle.driver` only, which is a field and not a statement: consoleDb() hands'
    + ' back query and transaction and nothing else, on purpose. The _migrations read'
    + ' itself goes through consoleDb() — claimless it would return zero rows, and zero'
    + ' rows here is not an error, it is a healthy database reported as having no schema.'
    + ' This was app/api/health/route.ts until 8 December 2026, when the front page'
    + ' started asking the same question and two copies of the answer became the risk.',
};

const DIRS = ['lib', 'app'];

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return walk(full);
    return /\.tsx?$/.test(full) ? [full] : [];
  });
}

const files = DIRS
  .flatMap((d) => walk(app(d)))
  .map((f) => relative(app('.'), f).split('\\').join('/'))
  .sort();

/** A real use, not the word in a comment or inside `consoleDb`. */
function usesOwnerHandle(source: string): boolean {
  return /(?<!console)\bgetDb\s*\(/.test(
    source.replace(/\/\*[\s\S]*?\*\//g, '').split('\n')
      .filter((l) => !/^\s*\/\//.test(l)).join('\n'),
  );
}

describe('the owner handle is reached from three files', () => {
  it('found the application at all', () => {
    expect(files.length).toBeGreaterThan(40);
    expect(files).toContain('lib/consoleDb.ts');
    expect(files).toContain('lib/queries/cases.ts');
  });

  it('and from nowhere else', () => {
    const offenders = files.filter(
      (f) => !(f in MAY_USE_THE_OWNER_HANDLE)
        && usesOwnerHandle(readFileSync(app(f), 'utf8')),
    );
    expect(offenders, 'These reach the database on the owner handle, which bypasses row'
      + ' level security on the deployed database. Use consoleDb() — it reads the same'
      + ' at the call site and drops to ccn_console with the operator claim.')
      .toEqual([]);
  });

  it('every exception exists and says why', () => {
    for (const [file, reason] of Object.entries(MAY_USE_THE_OWNER_HANDLE)) {
      expect(files, `${file} is excepted and does not exist`).toContain(file);
      expect(usesOwnerHandle(readFileSync(app(file), 'utf8')),
        `${file} no longer uses getDb; remove it from the list`).toBe(true);
      expect(reason.length).toBeGreaterThan(60);
    }
  });

  it('the session lookup drops the role and claims nothing', () => {
    /*
     * The shape, asserted against the source, because the behaviour lives in core —
     * `CCN-core: tests/consoleSessionVisibility.test.ts` proves a claimless
     * `ccn_console` sees operator sessions and no others. What this file can check is
     * that this application still asks that way: `consoleDb()` would set the operator
     * claim, which is the one thing this read must not do, and reverting to it would
     * make the lookup see every session in the table again while every test still
     * passed.
     */
    const source = readFileSync(app('lib/auth.ts'), 'utf8');
    expect(source, 'getOperator should drop to ccn_console with null claims')
      .toMatch(/withRole\(handle, 'ccn_console', null/);
    /*
     * AND THE LOOKUP ITSELF MUST NOT BE CLAIM-BEARING. This used to assert that the
     * whole FILE contains no `await consoleDb(`, which was true when `getOperator` was
     * the only thing in it that touched the database under a role. As of 6 December 2026
     * the rest of the file — the link request, the token exchange, the sign-out delete —
     * goes through `consoleDb()`, because `DATABASE_URL` names `ccn_console` and a
     * claimless write to `users` or `auth_tokens` matches no policy. A file-wide ban
     * would now be a reason to leave those three on a handle that cannot write.
     *
     * So the rule narrows to the function it was always about: between `getOperator`'s
     * opening brace and its closing one, there is no claim-bearing handle. Reverting
     * that lookup to `consoleDb()` would show it every session in the table while every
     * other test still passed, which is what this is here to stop.
     */
    const start = source.indexOf('export async function getOperator');
    expect(start, 'getOperator has been renamed; this rule is about that function')
      .toBeGreaterThan(-1);
    const lookup = source.slice(start, source.indexOf('\nexport ', start + 1));
    expect(lookup, 'the session lookup must not use the claim-bearing handle')
      .not.toMatch(/await consoleDb\(/);
    expect(lookup, 'and the slice must actually contain the lookup, or it proves nothing')
      .toMatch(/FROM sessions s JOIN users u/);
  });

  it('detects a file that has gone back to the owner handle', () => {
    // Planted. A predicate that stopped matching would report the whole application
    // compliant, which is the one way this file could fail quietly.
    expect(usesOwnerHandle('const { query } = await getDb();')).toBe(true);
    expect(usesOwnerHandle('const { query } = await consoleDb();')).toBe(false);
    expect(usesOwnerHandle('// historically this called getDb()')).toBe(false);
  });
});

describe('the console handle', () => {
  let db: DbHandle;
  beforeAll(async () => { db = await seededDb(); });

  it('runs as ccn_console with the operator claim', async () => {
    const cdb = await consoleDb();
    const [who] = await cdb.query<{ current_user: string; claims: string | null }>(
      `SELECT current_user, current_setting('request.jwt.claims', true) AS claims`);
    expect(who!.current_user).toBe('ccn_console');
    expect(who!.claims).toContain('operator');
  });

  it('leaves no role behind, and changes no claim, on the connection', async () => {
    /*
     * `SET LOCAL ROLE` and `set_config(..., true)` are transaction-scoped, and this says
     * so rather than assuming it: a role or claim that outlived its transaction would
     * apply to every later query on that connection, including the public platform's,
     * since both applications share this database.
     *
     * THE CLAIM IS COMPARED, NOT ASSERTED ABSENT, and the reason is worth knowing. The
     * first version of this test expected no operator claim afterwards and failed —
     * because core's `connect()` sets `request.jwt.claims` to the operator claim as a
     * libpq STARTUP OPTION, which is permanent for the life of the connection. That is
     * the condition `withRole`'s own doc comment was written about, and it means the
     * owner's connection has been asserting `ccn_role: operator` all along. Together
     * with `rolbypassrls` the policy matrix was inert twice over: exempt by role, and
     * satisfied by a claim nobody had to earn.
     *
     * So what this can honestly check is that the transaction leaves the connection as
     * it found it.
     */
    const [before] = await db.query<{ current_user: string; claims: string | null }>(
      `SELECT current_user, current_setting('request.jwt.claims', true) AS claims`);
    const cdb = await consoleDb();
    await cdb.query(`SELECT 1`);
    const [after] = await db.query<{ current_user: string; claims: string | null }>(
      `SELECT current_user, current_setting('request.jwt.claims', true) AS claims`);

    expect(after!.current_user, 'the dropped role outlived its transaction')
      .toBe(before!.current_user);
    expect(after!.current_user).not.toBe('ccn_console');
    expect(after!.claims ?? '', 'the transaction altered the connection\'s claim')
      .toBe(before!.claims ?? '');
  });

  it('survives being fanned out, which is how every page loads', async () => {
    /*
     * Every page loads its panels with Promise.all, so concurrent role-dropping
     * transactions are the normal case here rather than an edge. They are safe on both
     * drivers for different reasons — Postgres gives each transaction its own pooled
     * connection, PGlite serializes them inside the instance — and this asserts the
     * consequence rather than the mechanism: four concurrent statements, each still
     * running as ccn_console and each returning its own rows.
     *
     * Worth keeping even though nothing is wrapped around it: if a driver ever stops
     * isolating them, the symptom is a query that reads zero rows with no error, which
     * is a blank panel rather than a failure.
     */
    const cdb = await consoleDb();
    const results = await Promise.all([
      cdb.query<{ n: number }>(`SELECT count(*)::int AS n FROM households`),
      cdb.query<{ n: number }>(`SELECT count(*)::int AS n FROM providers`),
      cdb.query<{ u: string }>(`SELECT current_user AS u`),
      cdb.query<{ n: number }>(`SELECT count(*)::int AS n FROM cases`),
    ]);
    expect(results[0]![0]!.n).toBeGreaterThan(0);
    expect(results[1]![0]!.n).toBeGreaterThan(0);
    expect(results[2]![0]!.u).toBe('ccn_console');
    expect(results[3]![0]!.n).toBeGreaterThan(0);
  });

  it('a failed query reaches its caller and does not break the next one', async () => {
    // A rejection has to arrive, or a failed write looks like a successful one; and the
    // handle has to keep working afterwards, since one is reused for a whole request.
    const cdb = await consoleDb();
    await expect(cdb.query(`SELECT * FROM a_table_that_is_not_there`)).rejects.toThrow();
    const [ok] = await cdb.query<{ n: number }>(`SELECT 1 AS n`);
    expect(ok!.n).toBe(1);
  });
});
