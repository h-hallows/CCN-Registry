import { getDb, operatorClaims, withRole } from '@h-hallows/core/db';
import type { Tx } from '@h-hallows/core/db';

/**
 * The console's database handle: every statement as `ccn_console`, with the operator
 * claim, inside a transaction.
 *
 * WHY THIS EXISTS. Both applications connect as `postgres`, which on the deployed
 * Supabase database has `rolbypassrls = true` — verified there, not inferred. Either that
 * or superuser means NO policy on any table applies to the connection. So `FORCE ROW
 * LEVEL SECURITY` on all thirty-nine tables, the four-role matrix in core migration 0003
 * and `is_operator()` constrained the public platform's portal paths, which drop to
 * `ccn_app`, and constrained nothing the console did. INVARIANTS.md I16 and
 * `CCN-core: tests/rls.test.ts` carry the detail.
 *
 * `ccn_console` (core migration 0040) is the role with neither exemption:
 * SELECT/INSERT/UPDATE on every table, DELETE on `sessions` alone, no TRUNCATE anywhere.
 * `withRole` sets the claim and drops the role in one transaction, so the operator
 * policies decide which rows and the GRANTs decide which tables.
 *
 * WHY A HANDLE RATHER THAN 113 WRAPPED CALL SITES. The alternative was
 * `withRole(handle, 'ccn_console', operatorClaims(), tx => …)` written out at every call
 * site, which restructures 113 function bodies and leaves the posture to be remembered
 * correctly 113 times — and the next call site after that. The console has exactly one
 * role posture, so it belongs in the handle: `consoleDb()` reads the same as `getDb()` at
 * the call site and cannot be used without the drop.
 *
 * `tests/consoleHandle.test.ts` holds the rule that nothing under `lib/` or `app/` may
 * reach `getDb()` directly, with the two exceptions named and justified there.
 *
 * WHAT IT COSTS. Every read is now a transaction — BEGIN, SET LOCAL ROLE, set_config,
 * the statement, COMMIT. That is the same shape the public platform's `asPortalUser` has
 * always had for household and provider reads, so it is a known cost rather than a new
 * one, and it buys the policy matrix actually applying to the operator console.
 *
 * WHAT IT IS NOT. Not a substitute for `requireOperator()`. That decides whether the
 * person is an operator at all; this decides what the database will do once they are.
 * A claim is asserted here, not proved — so a code path that reaches this handle without
 * having checked the session is still unauthenticated. Defence in depth, in that order.
 */
/*
 * FANNING OUT IS SAFE, AND I CHECKED RATHER THAN ASSUMED — after getting it wrong.
 *
 * Every page here loads its panels with `Promise.all`, and `measureForCase` reads two
 * tables that way, so converting the call sites made concurrent role-dropping
 * transactions the normal case. The role and the claim are transaction-scoped, so the
 * question is whether two of them can tread on each other.
 *
 * They cannot, on either driver, and for different reasons. On Postgres
 * `handle.transaction` takes its own connection out of the pool (`pool.connect()`), so
 * two are genuinely independent. On PGlite it delegates to that library's own
 * `transaction()`, which runs them one at a time inside the instance.
 * core/src/db/client.ts is where both live.
 *
 * I had assumed otherwise and put a queue in here first, on the theory that PGlite's
 * single connection would interleave two BEGINs and let the first COMMIT discard the
 * second's claim. Taking the queue out again failed no test — which is the answer: a
 * mechanism nothing can distinguish is either unnecessary or untested, and this one was
 * unnecessary. The failure that prompted it was a test fixture reading a row another
 * test had left behind, on a case picked by an `ORDER BY created_at` that the seed ties.
 *
 * So no queue, and a page's panels still load together. `tests/consoleHandle.test.ts`
 * keeps a fan-out assertion so that a driver change which breaks this is visible.
 */
export interface ConsoleDb {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
}

export async function consoleDb(): Promise<ConsoleDb> {
  const handle = await getDb();
  return {
    query: (sql, params) =>
      withRole(handle, 'ccn_console', operatorClaims(), (tx) => tx.query(sql, params)),
    transaction: (fn) => withRole(handle, 'ccn_console', operatorClaims(), fn),
  };
}

/**
 * The handle the shortlist computation runs on, which cannot read who agreed to be
 * advertised.
 *
 * WHY A SECOND HANDLE. Conditioning referrals on marketing consent is a control
 * indicium under § 1812.5095(b): a registry that sends more work to providers who agree
 * to appear in its advertising is paying for publicity in the one currency a referred
 * provider's income depends on. The usual answer is a policy promise, and a policy
 * promise about this is unprovable — anybody can make it and nobody can demonstrate it.
 *
 * `ccn_match` (core migration 0052) holds SELECT on the five tables a shortlist is
 * computed from, no write privilege anywhere, and no access at all to `consents`,
 * `testimonials` or `referral_feedback`. So the question has an answer in the catalogue:
 * the code that chooses providers runs as a role that cannot see the column. The claim
 * `consent.marketing-is-free` is bound to the test that asserts it.
 *
 * `testimonials` and `referral_feedback` are out of reach for the same reason in two
 * other registers: a shortlist that consulted satisfaction feedback would be provider
 * discipline by another name (I7), and one that consulted public praise would be I18.
 *
 * WHAT IT IS NOT. `ccn_console` is a member of `ccn_match` — it has to be, or it could
 * not drop into it — so a code path could `RESET ROLE` and read the table. The boundary
 * holds against a query that forgets, a join somebody adds, and a screen that reaches
 * for a column because it is there. It does not hold against a query written to defeat
 * it. I16 is this codebase's standing lesson about believing a control is stronger than
 * it is, and `CCN-core: tests/consoleRole.test.ts` carries the argument the operator
 * accepted when they allowed the membership.
 */
export async function matchDb(): Promise<ConsoleDb> {
  const handle = await getDb();
  return {
    query: (sql, params) =>
      withRole(handle, 'ccn_match', operatorClaims(), (tx) => tx.query(sql, params)),
    transaction: (fn) => withRole(handle, 'ccn_match', operatorClaims(), fn),
  };
}

/**
 * Drop an OPEN transaction to the matcher for the length of one screen, and come back.
 *
 * The publish path re-runs the identical screen inside the transaction that writes the
 * bench, so that a provider who lapsed between the operator looking and the operator
 * clicking is refused by name — that atomicity is the point of it, and it means the
 * screen cannot be moved out to its own `matchDb()` transaction.
 *
 * `RESET ROLE` rather than `SET LOCAL ROLE ccn_console`: after dropping, the current
 * role is `ccn_match`, which is a member of nothing, so it cannot switch back by name.
 * `RESET ROLE` returns to the session's own role, which is the role the connection
 * authenticated as — `ccn_console` on a deployment.
 */
export async function screeningAsMatcher<T>(
  tx: Tx,
  fn: () => Promise<T>,
): Promise<T> {
  await tx.query(`SET LOCAL ROLE ccn_match`);
  try {
    return await fn();
  } finally {
    await tx.query(`RESET ROLE`);
  }
}
