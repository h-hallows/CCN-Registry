/**
 * Is the database there, and does it have the schema this build expects?
 *
 * EXTRACTED FROM `/api/health`, which had been the only thing that could answer it. The
 * front page now asks the same question, and two copies of this would be two answers:
 * the readiness panel saying one thing and the JSON endpoint another is precisely the
 * failure that makes a readiness report worth less than nothing.
 *
 * NOTHING HERE MAY THROW. Both callers exist to report failure, and a reporter that
 * fails reports only that something is wrong, which the reader already knew.
 */
import { getDb } from '@h-hallows/core/db';
import { ConfigError, describeEnvPresence } from '@h-hallows/core/env';
import { consoleDb } from '@/lib/consoleDb';
import { fingerprint } from '@/lib/schemaFingerprint';

export interface SchemaState {
  database: 'ok' | 'unreachable' | 'not_configured';
  driver?: 'postgres' | 'pglite';
  schema: 'applied' | 'pending' | 'absent' | 'unknown';
  applied: number;
  /** How many this build expects that the database does not have. */
  pending: number;
  fingerprint?: string;
  /** A sentence for a human, or null. Never carries a connection string. */
  detail: string | null;
}

/**
 * The migration filenames this build expects, or null when they cannot be read.
 *
 * `MIGRATION_NAMES` and not `migrationFiles()`. That function reads `migrations/` with
 * readdir, and a bundler traces imports rather than readdir calls — so in a deployed
 * build the directory was simply absent, the list came back empty, and this reported
 * `unknown` against a database with every migration applied.
 */
async function expectedMigrations(): Promise<string[] | null> {
  try {
    const { MIGRATION_NAMES } = await import('@h-hallows/core/db');
    return MIGRATION_NAMES.length > 0 ? [...MIGRATION_NAMES] : null;
  } catch {
    return null;
  }
}

/**
 * A connection problem rather than a missing table.
 *
 * The codes `pg` surfaces from the socket, plus the one Postgres itself returns when
 * authentication is refused — `28P01` is a wrong password, which is a deployment
 * problem and emphatically not "no schema has been applied".
 */
function unreachable(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string'
    && ['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'EHOSTUNREACH', 'ECONNRESET',
      'EAI_AGAIN', '28P01', '28000', '3D000'].includes(code);
}

export async function schemaState(): Promise<SchemaState> {
  try {
    /*
     * THE OPERATOR CLAIM, AND WITHOUT IT THIS LIES. `_migrations` is subject to
     * `operator_all FOR ALL USING (is_operator())` like every other table, so a
     * claimless read returns ZERO ROWS rather than an error — and zero rows is not an
     * error here, it is `applied: []`, reported as a schema with everything pending.
     * Saying the schema is missing on a healthy database is worse than failing loudly.
     */
    const handle = await getDb();
    const db = await consoleDb();
    let applied: string[] | null = null;
    let failure: unknown = null;
    try {
      applied = (await db.query<{ name: string }>(
        `SELECT name FROM _migrations ORDER BY name`)).map((r) => r.name);
    } catch (err) {
      failure = err;
    }

    if (applied === null) {
      /*
       * WHY THE ERROR IS INSPECTED RATHER THAN DISCARDED, and this was found by running
       * it with the local database stopped.
       *
       * `getDb()` builds a pool without connecting, so the FIRST statement is where an
       * unreachable database shows up — here. The previous version caught that and
       * reported "Connected, but no schema has been applied. Run: npm run db:deploy",
       * which is wrong in both halves and sends the reader to run a migration against a
       * database that is not answering. A missing `_migrations` table and a refused
       * connection are not the same fact and must not produce the same sentence.
       */
      if (unreachable(failure)) {
        console.error('[health] database unreachable', failure);
        return {
          database: 'unreachable',
          driver: handle.driver,
          schema: 'unknown',
          applied: 0,
          pending: 0,
          detail: 'Configured, and the database did not answer. Check that it is '
            + 'running and that this deployment may reach it.',
        };
      }
      return {
        database: 'ok',
        driver: handle.driver,
        schema: 'absent',
        applied: 0,
        pending: 0,
        detail: 'Connected, but no schema has been applied. Run: npm run db:deploy',
      };
    }

    const expected = await expectedMigrations();
    const pending = expected?.filter((name) => !applied.includes(name)) ?? [];
    const unknown = expected === null;

    return {
      database: 'ok',
      driver: handle.driver,
      schema: unknown ? 'unknown' : pending.length === 0 ? 'applied' : 'pending',
      applied: applied.length,
      pending: pending.length,
      fingerprint: fingerprint(applied),
      detail: unknown
        ? 'Connected, but this build cannot read its own migration list.'
        : pending.length > 0 ? 'Run: npm run db:deploy' : null,
    };
  } catch (err) {
    const configProblem = err instanceof ConfigError;
    /*
     * THE PRESENCE MAP IS LOGGED, NEVER RETURNED. Names and booleans, every one already
     * public in this repository — which is why it looked harmless in a response body.
     * It is not: it would turn the first database outage into a list of the whole
     * deployment's configuration surface, to anybody who asked, at the moment the
     * deployment was least watched.
     */
    console.error('[health] connection variables present:',
      describeEnvPresence(process.env));
    if (!configProblem) console.error('[health] database unreachable', err);
    return {
      database: configProblem ? 'not_configured' : 'unreachable',
      schema: 'unknown',
      applied: 0,
      pending: 0,
      // A ConfigError is written for a human and names no secret. Any other error could
      // carry a host or a credential, so it is logged rather than returned.
      detail: configProblem
        ? `${(err as ConfigError).message}\n\nIf you have just added the variable in `
          + 'Vercel, redeploy — environment changes do not reach a deployment that was '
          + 'already built.'
        : 'Could not reach the database. See the server logs.',
    };
  }
}
