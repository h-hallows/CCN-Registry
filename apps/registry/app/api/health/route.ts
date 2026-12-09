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
 *
 * SIGN-IN READINESS JOINED IT ON 8 DECEMBER 2026, and the reason is that this endpoint
 * could already say the database was perfectly healthy on a deployment where nobody
 * could get in — which was the live state, and took an afternoon to work out from the
 * outside. Whether a link can be issued and whether anybody is permitted to ask for one
 * are the two facts that decide whether this tool is usable, and neither was reportable
 * from anywhere.
 *
 * A COUNT AND A DRIVER NAME, never an address and never a key. "Nobody may sign in" is
 * a fact about how the deployment is configured; who may is not a stranger's business.
 * The same split the login page makes between a banner it may render and a banner a
 * visitor may ask it to render.
 */
import { mailConfigured, mailDriver, mailMisconfiguration } from '@h-hallows/core/mail';
import { operatorCount } from '@/lib/auth';
import { schemaState } from '@/lib/schemaState';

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
  /** Whether this deployment can sign anybody in, and what is stopping it. */
  signIn: {
    ok: boolean;
    mail: 'resend' | 'console' | 'none';
    /** A count. Never an address. */
    permitted: number;
    problem: string | null;
  };
  detail?: string;
}

export async function GET(): Promise<Response> {
  // Together, the way `app/page.tsx` already does the identical pair. They were
  // sequential here and parallel there, which is a disagreement rather than a decision.
  const [state, permitted] = await Promise.all([schemaState(), operatorCount()]);
  const mailProblem = mailConfigured() ? null : mailMisconfiguration();

  const signIn = {
    ok: !mailProblem && permitted > 0 && state.database === 'ok',
    mail: mailDriver(),
    permitted,
    problem: mailProblem
      ?? (permitted === 0
        ? 'No address is permitted and no operator account exists, so a link cannot be '
          + 'issued to anybody. The sign-in form answers the same either way.'
        : state.database === 'ok' ? null : 'The database is not reachable, and signing in needs it.'),
  };

  const body: Health = {
    ok: state.database === 'ok' && state.schema === 'applied' && signIn.ok,
    database: state.database,
    ...(state.driver ? { driver: state.driver } : {}),
    ...(state.database === 'ok' ? { schema: state.schema, appliedCount: state.applied } : {}),
    ...(state.fingerprint ? { schemaFingerprint: state.fingerprint } : {}),
    ...(state.pending > 0 ? { pendingCount: state.pending } : {}),
    signIn,
    ...(state.detail ? { detail: state.detail } : {}),
  };

  return Response.json(body, {
    status: body.ok ? 200 : 503,
    headers: { 'Cache-Control': 'no-store' },
  });
}
