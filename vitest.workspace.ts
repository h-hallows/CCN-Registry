/**
 * So that `vitest` run from the repository root runs the console's suite, with the
 * console's setup.
 *
 * WHAT HAPPENED WITHOUT THIS. There was no root config at all, so `npx vitest run` here
 * used Vitest's defaults: no `setupFiles`, which means `apps/registry/tests/setup.ts`
 * never ran, which means `PGLITE_DIR` was never set to `memory://`. Twenty-four of
 * twenty-eight suites then failed inside `applyMigrations`, and the run left a
 * `.pglite` directory in the repository root — a persistent database, carried between
 * runs, which is the one thing the in-memory default exists to avoid.
 *
 * The failures were real but they were about the database the run invented, not about
 * the code. That is the worst kind of red: it costs an hour and teaches nothing.
 *
 * `npm test` was always the right command and this makes the wrong one right too.
 */
export default ['apps/*'];
