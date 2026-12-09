import Link from 'next/link';
import { redirect } from 'next/navigation';
import { mailConfigured, mailMisconfiguration } from '@h-hallows/core/mail';
import { getOperator, operatorCount } from '@/lib/auth';
import { AUDIENCES, REFUSALS } from '@/lib/frontDoor';
import { schemaState, type SchemaState } from '@/lib/schemaState';
import { databaseLine } from '@/lib/deploymentLines';

export const dynamic = 'force-dynamic';

/**
 * The front door of the console.
 *
 * WHAT WAS HERE BEFORE: `redirect('/today')`, which redirects to `/login`, which is a
 * box asking for an email address. So the first thing anybody saw of this tool was a
 * form with no statement of what the tool is — and on a deployment that cannot send
 * mail, no way of finding that out either. Somebody who could not get in had nothing
 * to read, and the thing stopping them was three files away.
 *
 * SO THIS PAGE DOES TWO JOBS AND NOT THREE. It says what the tool is and what it
 * refuses to do, which is the interesting half; and it reports whether this particular
 * deployment can sign anybody in, which is the useful half. It does not report
 * compliance readiness — which texts are approved, which are a counsel draft — even
 * though that is the most interesting panel available. This URL is public, and a
 * registry publishing its own open legal questions to anybody who asks is a different
 * decision from recording them in a repository. The operator's own screens carry it.
 *
 * A SIGNED-IN OPERATOR IS SENT STRAIGHT ON. They have read this.
 */
export default async function FrontDoor() {
  /*
   * THE SESSION PROBE IS GUARDED, AND THE REDIRECT IS CONDITIONAL. Two defects, and both
   * made this page useless in exactly the state it was built for.
   *
   * `getOperator()` opens a transaction, so it THROWS when the database is unreachable.
   * It was awaited unguarded on the first line, so the page fell into `app/error.tsx`
   * and rendered "Something went wrong" — while `lib/schemaState.ts` below it is written
   * with great care never to throw, for a reason its own comment gives: "both callers
   * exist to report failure, and a reporter that fails reports only that something is
   * wrong." That contract was defeated one line above the call site.
   *
   * And the redirect was unconditional, so the readiness panel — database, sign-in mail,
   * who may sign in — was reachable ONLY by somebody not signed in. The founder, holding
   * a fourteen-day session cookie, could not see it at all without signing out. At 2am
   * with the database down, every console screen errors, this page errors too because
   * the cookie is still valid, and the one page in the system that would have said
   * "Configured, and it did not answer" is the page they cannot reach.
   */
  let signedIn = false;
  try {
    signedIn = Boolean(await getOperator());
  } catch {
    // The panel below is the report. Failing to read a session is itself a symptom, and
    // this page's whole job is to say what the symptom is.
  }

  const [schema, permitted] = await Promise.all([schemaState(), operatorCount()]);
  const mailProblem = mailConfigured() ? null : mailMisconfiguration();
  const canSignSomebodyIn = !mailProblem && permitted > 0 && schema.database === 'ok';

  // Sent straight on only when there is a console to be sent to. Otherwise they get the
  // panel, with a line saying why they are looking at it.
  if (signedIn && schema.database === 'ok' && schema.schema === 'applied') redirect('/today');

  return (
    <main className="wrap" style={{ maxWidth: '58rem', paddingBlock: '3.5rem' }}>
      <header style={{ maxWidth: '36rem' }}>
        <p className="label">CCN Registry</p>
        {signedIn ? (
          <p
            className="mt-2 text-sm"
            style={{ color: 'var(--color-expired)' }}
            role="status"
          >
            You are signed in. This deployment cannot currently serve the console &mdash;
            what is wrong is below.
          </p>
        ) : null}
        <h1 className="mt-2 text-2xl font-semibold tracking-tight">
          The operations tool for a California nurses&rsquo; registry
        </h1>
        <p className="mt-3 text-sm leading-relaxed" style={{ color: 'var(--ink-soft)' }}>
          A registry introduces a family to a nurse or caregiver and then stays out of
          the way. The hard part is not the matching; it is that a referral attaches
          statutory obligations with dates on them, and that the difference between a
          referral agency and an employer is decided by a list of things the business
          must not do. This tool is built around both.
        </p>

        <div className="mt-6 flex flex-wrap items-center gap-3">
          <Link href="/login" className="btn btn-primary">Sign in</Link>
          <span className="text-xs" style={{ color: 'var(--ink-faint)' }}>
            Operators only. Sign-in is by a link sent to an address on file.
          </span>
        </div>
      </header>

      {/*
        * THE READINESS PANEL IS THE REASON THIS PAGE EXISTS. Every fact in it is one
        * somebody trying and failing to sign in needs, and every one of them was
        * previously only discoverable by reading the source or the deployment.
        *
        * Nothing here is a secret. It is the same category as `/api/health`, which has
        * been public since it was written and for the same reason: an authenticated
        * health check can never report the failure that stops authentication.
        */}
      <section className="card mt-10 p-5">
        <h2 className="text-sm font-semibold">This deployment</h2>
        <p className="mt-1 text-xs" style={{ color: 'var(--ink-faint)' }}>
          {canSignSomebodyIn
            ? 'Ready. A sign-in link can be issued and delivered.'
            : 'Not ready to sign anybody in. What is missing is below.'}
        </p>

        <dl className="mt-4 space-y-3">
          <Row
            label="Database"
            ok={schema.database === 'ok' && schema.schema === 'applied'}
            value={databaseLine(schema)}
            note={schema.pending > 0
              ? 'Migrations are never applied by a deploy, on purpose. Somebody runs '
                + 'db:deploy with the connection string.'
              : null}
          />
          <Row
            label="Sign-in mail"
            ok={!mailProblem}
            value={mailProblem ?? 'A provider is configured'}
            note={mailProblem
              ? 'A sign-in link is never printed to the server log, so there is nowhere '
                + 'else one could appear. Until this is set, links are minted from a '
                + 'terminal by whoever holds the connection string.'
              : null}
          />
          <Row
            label="Who may sign in"
            ok={permitted > 0}
            value={permitted === 0
              ? 'Nobody. No address is listed and no operator account exists'
              : `${permitted} ${permitted === 1 ? 'address' : 'addresses'}`}
            note={permitted === 0
              ? 'The sign-in form answers the same way whether or not an address is on '
                + 'file, so an empty list looks exactly like success. Hence this line.'
              : null}
          />
        </dl>
      </section>

      {/*
        * THE SECOND PANEL, and the one that is actually about the software. Each line
        * names an invariant test in core; `tests/frontDoor.test.ts` holds the ids to
        * core's own list, so a claim here cannot outlive the construction behind it.
        */}
      <section className="mt-10">
        <h2 className="text-sm font-semibold">What it will not do</h2>
        <p className="mt-1 max-w-xl text-xs leading-relaxed" style={{ color: 'var(--ink-soft)' }}>
          Each of these is a factor in the test that separates a referral agency from an
          employer, so a console offering any of them would be evidence against the
          business running it. They are absent from the database rather than hidden in
          the interface, and each one has a test behind it that fails if it comes back.
        </p>
        <ul className="mt-4 grid gap-3 sm:grid-cols-2">
          {REFUSALS.map((refusal) => (
            <li key={refusal.testId} className="card p-4">
              <p className="text-sm font-medium">{refusal.what}</p>
              <p className="mt-1 text-xs leading-relaxed" style={{ color: 'var(--ink-soft)' }}>
                {refusal.why}
              </p>
              {/*
                * `textTransform: none` because `.label` upper-cases, and this is an
                * identifier somebody may want to search for — `I5.RATES-PROVIDER-SET`
                * finds nothing in any of the three repositories.
                */}
              <p className="label mt-2" style={{ textTransform: 'none' }}>{refusal.testId}</p>
            </li>
          ))}
        </ul>
      </section>

      <section className="mt-10">
        <h2 className="text-sm font-semibold">Who sees what</h2>
        <p className="mt-1 max-w-xl text-xs leading-relaxed" style={{ color: 'var(--ink-soft)' }}>
          Four audiences on one database, separated by row-level security rather than by
          which screen somebody is looking at. A query that should return nothing returns
          nothing, whatever calls it.
        </p>
        <dl className="mt-4 space-y-2">
          {AUDIENCES.map((audience) => (
            <div key={audience.who} className="flex flex-wrap gap-x-3 border-b hair pb-2">
              <dt className="text-xs font-medium" style={{ minWidth: '11rem' }}>
                {audience.who}
              </dt>
              <dd className="text-xs" style={{ color: 'var(--ink-soft)', flex: '1 1 16rem' }}>
                {audience.sees}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <footer className="mt-12 text-xs" style={{ color: 'var(--ink-faint)' }}>
        <Link href="/login" className="underline">Sign in</Link>
        {' · '}
        <a href="/api/health" className="underline">Readiness, as JSON</a>
      </footer>
    </main>
  );
}

/**
 * One sentence for the database, and it reports the SCHEMA as well as the connection.
 *
 * The first version read `database === 'ok' ? 'Connected, schema current' : …`, which
 * printed "schema current" over a database whose schema was absent — and, because a
 * refused connection was being reported as an empty schema at the time, over one that
 * was not answering at all. Two separate facts collapsed into one cheerful line on the
 * panel whose whole purpose is to say what is wrong.
 */

function Row({ label, ok, value, note }: {
  label: string; ok: boolean; value: string; note: string | null;
}) {
  return (
    <div className="flex flex-wrap gap-x-3 border-b hair pb-3">
      <dt className="text-xs font-medium" style={{ minWidth: '9rem' }}>{label}</dt>
      <dd style={{ flex: '1 1 18rem' }}>
        <p className="text-xs" style={{ color: ok ? 'var(--ink)' : 'var(--color-expired)' }}>
          {value}
        </p>
        {note ? (
          <p className="mt-1 text-xs leading-relaxed" style={{ color: 'var(--ink-faint)' }}>
            {note}
          </p>
        ) : null}
      </dd>
    </div>
  );
}
