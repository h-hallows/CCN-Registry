/**
 * Readiness check.
 *
 * The failure this exists for: with no database configured, every screen 500s and the
 * cause is three clicks from the symptom. This answers "is the database there, and does
 * it have the schema" in one request, without a sign-in — because a broken database
 * breaks sign-in, so an authenticated health check could never report the problem it
 * exists to report.
 *
 * It is therefore deliberately thin. Driver, reachability, and whether the schema is
 * current. No connection string, no credentials, no record counts, nothing about any
 * household or provider.
 *
 * AND NO MIGRATION FILENAMES, which it returned until 2 December 2026. The promise above
 * said "deliberately thin" and the third item used to be the applied list in full —
 * thirty-nine names, to anybody, unauthenticated. The filenames in this project are
 * English sentences, so that list was a schema description and a security history:
 * `0015_documents.sql` and `0034_the_door_code_travels_with_live_work.sql` name the data,
 * `0003_rls.sql` and `0012_partner_portal.sql` name the authorization model, and
 * `0013_close_write_to_read_escalation.sql`, `0030_an_ineligible_provider_cannot_reach_a_bench.sql`
 * and `0036_the_gate_claimed_to_fail_closed.sql` name defects this codebase has shipped
 * and where the next one is likely to be. Writing a filename as a sentence is a good
 * habit that turned the one public endpoint into a reading list for an attacker.
 *
 * Counts and a fingerprint answer the question the route exists to answer — is this
 * deployment's schema the one this build expects, and if not how far behind — without
 * naming anything. Two deployments agree if their fingerprints match. An operator who
 * needs the names has the repository, `npm run db:migrate`, and a session.
 *
 * Nothing in here may throw. A health route that 500s tells you only that something is
 * wrong, which is what you already knew.
 */
import { getDb } from '@h-hallows/core/db';
import { consoleDb } from '@/lib/consoleDb';
import { ConfigError, describeEnvPresence } from '@h-hallows/core/env';
import { fingerprint } from '@/lib/schemaFingerprint';

export const dynamic = 'force-dynamic';

interface Health {
  ok: boolean;
  database: 'ok' | 'unreachable' | 'not_configured';
  driver?: 'postgres' | 'pglite';
  schema?: 'applied' | 'pending' | 'absent' | 'unknown';
  /** How many migrations the database has, not which. */
  appliedCount?: number;
  /** How many this build expects that the database does not have. */
  pendingCount?: number;
  /**
   * Twelve hex characters over the applied names, so that two deployments can be
   * compared for schema equality without either of them publishing a schema.
   */
  schemaFingerprint?: string;
  detail?: string;
}

/**
 * The migration filenames this build expects, or null when they cannot be read.
 *
 * `MIGRATION_NAMES` (core 0.2.1) and not `migrationFiles()`. That function reads
 * `migrations/` with readdir, and a bundler traces imports rather than readdir calls —
 * so in a deployed build the directory was simply absent, the list came back empty, and
 * this route answered `schema: "unknown"` and `ok: false` against a database with every
 * migration applied. Reporting a healthy deployment as unhealthy is the one thing this
 * route exists not to do, and two rounds of `outputFileTracingIncludes` globs did not
 * fix it. An imported array cannot be dropped, and a test in core fails if it drifts
 * from the directory.
 *
 * Still defensive. Nothing in this route may throw.
 */
async function expectedMigrations(): Promise<string[] | null> {
  try {
    const { MIGRATION_NAMES } = await import('@h-hallows/core/db');
    return MIGRATION_NAMES.length > 0 ? [...MIGRATION_NAMES] : null;
  } catch {
    return null;
  }
}

export async function GET(): Promise<Response> {
  let body: Health;

  try {
    /*
     * THE OPERATOR CLAIM, AND WITHOUT IT THIS ROUTE LIES.
     *
     * This read used to be on the owner's handle, excepted from the `consoleDb()` rule on
     * the argument that readiness should not depend on a claim-bearing transaction, since
     * that is one more thing to fail in the path whose job is to report failure. That
     * argument inverts once `DATABASE_URL` names `ccn_console`: `_migrations` is subject
     * to `operator_all FOR ALL USING (is_operator())` like every other table, so a
     * claimless read returns ZERO ROWS rather than an error — and zero rows is not an
     * error here, it is `applied: []`, which this route reports as a schema with every
     * migration pending. A readiness endpoint that says the schema is missing on a
     * perfectly healthy database is worse than one that fails loudly.
     *
     * The original worry is still answered: a transaction that cannot be opened throws,
     * the `.catch` below turns that into `null`, and `null` is reported as `absent` with
     * the detail line. Failure still reports as failure — it just has to be real failure.
     */
    // The raw handle for `driver` — a field, not a statement — and the wrapped one for
    // the read. `consoleDb()` hands back `query` and `transaction` and nothing else,
    // which is deliberate: it is a way to issue statements, not a way to hold a handle.
    const handle = await getDb();
    const db = await consoleDb();
    const applied = await db
      .query<{ name: string }>(`SELECT name FROM _migrations ORDER BY name`)
      .then((rows) => rows.map((r) => r.name))
      .catch(() => null);

    if (applied === null) {
      body = {
        ok: false,
        database: 'ok',
        driver: handle.driver,
        schema: 'absent',
        detail: 'Connected, but no schema has been applied. Run: npm run db:deploy',
      };
    } else {
      const expected = await expectedMigrations();
      const pending = expected?.filter((name) => !applied.includes(name)) ?? [];
      const unknown = expected === null;

      body = {
        ok: !unknown && pending.length === 0,
        database: 'ok',
        driver: handle.driver,
        schema: unknown ? 'unknown' : pending.length === 0 ? 'applied' : 'pending',
        appliedCount: applied.length,
        schemaFingerprint: fingerprint(applied),
        ...(pending.length > 0 ? { pendingCount: pending.length } : {}),
        ...(unknown
          ? { detail: 'Connected, but this build cannot read its own migration list.' }
          : pending.length > 0
            ? { detail: 'Run: npm run db:deploy' }
            : {}),
      };
    }
  } catch (err) {
    const configProblem = err instanceof ConfigError;
    /*
     * THE PRESENCE MAP IS LOGGED, NOT RETURNED. It is names and booleans, never values,
     * and every name is already public in this repository — which is why it was in the
     * response, and why that looked harmless. It is not: it meant the first database
     * outage would turn this endpoint into a list of the deployment's whole
     * configuration surface, to anybody who asked, at the moment the deployment was
     * least watched. A ConfigError's own message names the ONE variable that is wrong,
     * which is what a deployer needs and is a fact about this error rather than an
     * inventory. The server log is where the rest belongs; whoever can read it is
     * already inside.
     */
    console.error('[health] connection variables present:',
      describeEnvPresence(process.env));
    body = {
      ok: false,
      database: configProblem ? 'not_configured' : 'unreachable',
      // A ConfigError is written for a human and names no secret. Any other error could
      // carry a host or a credential, so it is logged rather than returned.
      detail: configProblem
        ? `${(err as ConfigError).message}\n\nIf you have just added the variable in `
          + 'Vercel, redeploy — environment changes do not reach a deployment that was '
          + 'already built.'
        : 'Could not reach the database. See the server logs.',
    };
    if (!configProblem) console.error('[health] database unreachable', err);
  }

  return Response.json(body, {
    status: body.ok ? 200 : 503,
    headers: { 'Cache-Control': 'no-store' },
  });
}
