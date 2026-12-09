import Link from 'next/link';
import { requireOperator } from '@/lib/operator';
import { signOut } from '@/lib/auth';
import { getToday } from '@/lib/queries/today';
import { countPendingSubmissions } from '@/lib/queries/submissions';
import { countPendingRequests } from '@/lib/queries/bench';
import { countUnhandledInquiries } from '@/lib/queries/intake';
import { countUnhandledApplications } from '@/lib/queries/applications';
import { Nav } from '@/components/Nav';
import { mailConfigured, mailMisconfiguration } from '@h-hallows/core/mail';
import { schemaState } from '@/lib/schemaState';
import { Banner } from '@/components/ui';
import { databaseLine } from '@/lib/deploymentLines';

const NAV = [
  { href: '/today', label: 'Today', noun: 'needing action' },
  { href: '/intake', label: 'Enquiries', noun: 'unanswered' },
  { href: '/roster', label: 'Roster' },
  { href: '/applications', label: 'Applications', noun: 'undecided' },
  { href: '/cases', label: 'Cases' },
  { href: '/match', label: 'Match' },
  { href: '/requests', label: 'Requests', noun: 'households waiting for a call' },
  { href: '/submissions', label: 'Submissions', noun: 'waiting on review' },
  { href: '/partners', label: 'Partners' },
  { href: '/compliance', label: 'Compliance' },
  { href: '/measure', label: 'Measure' },
  { href: '/register', label: 'Register' },
  { href: '/rates', label: 'Rates' },
  { href: '/advertising', label: 'Advertising' },
  { href: '/audit', label: 'Audit' },
  { href: '/people', label: 'People' },
];

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const { operator, ctx } = await requireOperator();
  /*
   * Three independent reads, and this layout renders on every screen — so running them
   * one after another put three serial round trips in front of every page in the
   * console, before the page's own queries had started.
   *
   * The queue sizes are only useful if they are visible from everywhere: a document
   * that sits unreviewed is a provider who stays off a shortlist they belong on, and a
   * household waiting on an answer is the one queue with a person at the other end.
   */
  const [
    today, pendingSubmissions, pendingRequestCount, unhandledInquiryCount,
    unhandledApplicationCount, schema,
  ] = await Promise.all([
    getToday(ctx),
    countPendingSubmissions(),
    countPendingRequests(),
    countUnhandledInquiries(),
    countUnhandledApplications(),
    /*
     * THE DEPLOYMENT'S OWN STATE, ON EVERY SCREEN. Added to the batch that was already
     * running, so it costs no extra round trip.
     *
     * Nothing inside this console answered "is everything working". `schemaState` and
     * `mailConfigured` were imported by four files, three of which are the front door,
     * and the string `api/health` appeared on the signed-in surface nowhere. Schema
     * drift, a pending migration, an unreachable database, a dead mail provider: all
     * invisible from /today through /audit. A pending migration was the quietest —
     * computed, reported by /api/health, and shown on no screen an operator uses.
     *
     * The failure that shape produces is the original one, a layer in: mail dies, the
     * founder has a live session so their own sign-in never fails, they grant a
     * colleague access, and the colleague's link requests fail silently because the
     * login form answers "if that address is on file, a link has been sent" either way.
     * Nobody learns anything until the colleague says they never got it.
     *
     * `schemaState()` is written never to throw, so this cannot take the console down.
     */
    schemaState(),
  ]);

  const mailProblem = mailConfigured() ? null : mailMisconfiguration();
  const deploymentProblem = schema.database !== 'ok' || schema.schema !== 'applied'
    || schema.pending > 0 || mailProblem !== null;

  async function endSession() {
    'use server';
    await signOut();
  }

  return (
    <div className="min-h-screen">
      <header className="border-b hair" style={{ background: 'var(--card)' }}>
        <div className="wrap flex flex-wrap items-center gap-x-5 gap-y-2 py-2.5">
          <Link href="/today" className="text-sm font-semibold tracking-tight">
            CCN Registry
          </Link>
          <Nav
            items={NAV}
            counts={{
              '/today': today.totalActions,
              '/submissions': pendingSubmissions,
              '/requests': pendingRequestCount,
              '/intake': unhandledInquiryCount,
              '/applications': unhandledApplicationCount,
            }}
          />
          <form action={endSession} className="ml-auto flex items-center gap-3">
            <span className="text-xs" style={{ color: 'var(--ink-faint)' }}>
              {operator.displayName}
            </span>
            <button type="submit" className="btn">Sign out</button>
          </form>
        </div>
      </header>
      <main className="wrap py-5">
        {deploymentProblem ? (
          <Banner tone="alert" title="This deployment needs attention">
            <ul className="mt-1 list-disc pl-5">
              {schema.database !== 'ok' || schema.schema !== 'applied' || schema.pending > 0
                ? <li>Database: {databaseLine(schema)}.</li>
                : null}
              {mailProblem ? <li>{mailProblem}</li> : null}
            </ul>
            <p className="mt-2 text-xs" style={{ color: 'var(--ink-soft)' }}>
              The <a href="/api/health" className="underline">deployment readout</a> has
              the detail. Nobody can be sent a sign-in link while the mail provider is
              unset, and the login form says the same thing to an address on file as to
              one that is not — so a colleague who cannot get in will not be told why.
            </p>
          </Banner>
        ) : null}
        {children}
      </main>
      <footer className="wrap pb-8 pt-2">
        <p className="text-[0.6875rem] leading-relaxed" style={{ color: 'var(--ink-faint)' }}>
          Internal tool. Providers listed here are referred providers. Every read and write
          on this screen is recorded in the audit log.
        </p>
      </footer>
    </div>
  );
}
