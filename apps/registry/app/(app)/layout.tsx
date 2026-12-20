import { Suspense } from 'react';
import Link from 'next/link';
import { requireOperator } from '@/lib/operator';
import { signOut } from '@/lib/auth';
import { getToday } from '@/lib/queries/today';
import { queueCounts } from '@/lib/queries/queues';
import { Nav } from '@/components/Nav';
import { mailConfigured, mailMisconfiguration } from '@h-hallows/core/mail';
import { schemaState } from '@/lib/schemaState';
import { Banner } from '@/components/ui';
import { databaseLine } from '@/lib/deploymentLines';

/*
 * SIXTEEN LINKS IN ONE ROW, IN NO ORDER ANYBODY COULD STATE.
 *
 * `Requests` and `Submissions` -- both queues, both carrying a count -- sat four apart
 * with `Cases`, `Match` and `Roster` between them, so the two screens an operator opens
 * in the same minute were at opposite ends of the row. `Audit` and `People`, which get
 * opened once a month, had the same weight and the same prominence as `Today`.
 *
 * Nothing is hidden behind a menu: an operator who has learned where a link sits should
 * not have to hunt for it, and a dropdown costs a click on every single use. What
 * changes is that the row now reads in three groups, separated by a rule.
 *
 * The order is the order of a day. QUEUES are what is waiting on somebody now and are
 * the only items that carry counts. RECORDS are what you look something up in. OVERSIGHT
 * is what you check rather than work -- opened deliberately, not in passing.
 */
const NAV = [
  // Waiting on somebody. Every item here carries a count.
  { href: '/today', label: 'Today', noun: 'needing action' },
  { href: '/intake', label: 'Enquiries', noun: 'unanswered' },
  { href: '/requests', label: 'Requests', noun: 'households waiting for a call' },
  { href: '/applications', label: 'Applications', noun: 'undecided' },
  { href: '/submissions', label: 'Submissions', noun: 'waiting on review' },
  // Looked something up in.
  { href: '/cases', label: 'Cases', group: true },
  { href: '/match', label: 'Match' },
  { href: '/roster', label: 'Roster' },
  { href: '/partners', label: 'Partners' },
  { href: '/rates', label: 'Rates' },
  // Checked rather than worked.
  { href: '/compliance', label: 'Compliance', group: true },
  { href: '/measure', label: 'Measure' },
  { href: '/register', label: 'Register' },
  { href: '/advertising', label: 'Advertising' },
  { href: '/audit', label: 'Audit' },
  { href: '/people', label: 'People' },
];

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  /*
   * THE GUARD, AND IT STAYS BLOCKING. `requireOperator()` redirects, so streaming a
   * shell before deciding whether somebody may see it is the one version of this
   * restructure that would be wrong. `ctx` is no longer needed here — the two streamed
   * components below take their own, and `requireOperator` is `cache()`d so that is the
   * same object rather than a second session lookup.
   */
  const { operator } = await requireOperator();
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
          {/*
            * THE SHELL GOES OUT WITHOUT THE BADGES, which is the whole point.
            *
            * `getToday(ctx)` is the roster, every live credential and three case
            * queries, and this layout awaited it to render one integer. A layout that
            * has not resolved cannot flush, so time-to-first-byte on all sixteen
            * screens was the full Today computation plus the page's own — for a number
            * in a nav badge.
            *
            * `fallback` is the nav with no badges, which is exactly what it looks like
            * on a quiet morning anyway. The page's own queries are unaffected: Next
            * renders layout and page concurrently, so they were already in flight. This
            * is only about when the shell can be sent.
            *
            * The guard above stays blocking and must: `requireOperator()` redirects, and
            * streaming a shell before deciding whether somebody may see it is the one
            * version of this that would be wrong.
            */}
          <Suspense fallback={<Nav items={NAV} counts={{}} />}>
            <NavWithCounts />
          </Suspense>
          <form action={endSession} className="ml-auto flex items-center gap-3">
            <span className="text-xs" style={{ color: 'var(--ink-faint)' }}>
              {operator.displayName}
            </span>
            <button type="submit" className="btn">Sign out</button>
          </form>
        </div>
      </header>
      <main className="wrap py-5">
        {/* Same reasoning: a readiness read must not hold the page's own content
            back. It streams in above `children` when it has something to say. */}
        <Suspense fallback={null}>
          <DeploymentBanner />
        </Suspense>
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

/**
 * The nav, with its queue sizes. Streamed, so the counts never gate the shell.
 *
 * `requireOperator()` is `cache()`d on the request, so this is the same `ctx` object the
 * layout and the page already hold — no second session lookup, and `getToday` is
 * memoised on it so `/today` still computes it once for both the badge and the page.
 * That memoisation is the whole reason `lib/operator.ts` caches.
 */
async function NavWithCounts() {
  const { ctx } = await requireOperator();
  /*
   * TWO TRANSACTIONS, NOT FIVE. `queueCounts` is the four nav counts in one statement,
   * composed from each module's own predicate rather than retyped.
   *
   * Measured in `tests/poolDemand.test.ts`: this layout wanted eleven of the pool's
   * sixteen connections, and it runs under every screen in the console. Four of those
   * eleven were four separate transactions for four integers.
   */
  const [today, counts] = await Promise.all([getToday(ctx), queueCounts()]);

  return (
    <Nav
      items={NAV}
      counts={{
        '/today': today.totalActions,
        '/submissions': counts.pendingSubmissions,
        '/requests': counts.pendingRequests,
        '/intake': counts.unhandledInquiries,
        '/applications': counts.unhandledApplications,
      }}
    />
  );
}

/**
 * What is wrong with this deployment, on every screen, or nothing at all.
 *
 * `schemaState()` is written never to throw — both its callers exist to report failure —
 * so this cannot take the console down. It is behind its own boundary so that a database
 * which is answering slowly delays the banner rather than the work.
 */
async function DeploymentBanner() {
  const schema = await schemaState();
  const mailProblem = mailConfigured() ? null : mailMisconfiguration();
  const broken = schema.database !== 'ok' || schema.schema !== 'applied'
    || schema.pending > 0 || mailProblem !== null;
  if (!broken) return null;

  return (
    <Banner tone="alert" title="This deployment needs attention">
      <ul className="mt-1 list-disc pl-5">
        {schema.database !== 'ok' || schema.schema !== 'applied' || schema.pending > 0
          ? <li>Database: {databaseLine(schema)}.</li>
          : null}
        {mailProblem ? <li>{mailProblem}</li> : null}
      </ul>
      <p className="mt-2 text-xs" style={{ color: 'var(--ink-soft)' }}>
        The <a href="/api/health" className="underline">deployment readout</a> has the
        detail. Nobody can be sent a sign-in link while the mail provider is unset, and
        the login form says the same thing to an address on file as to one that is not —
        so a colleague who cannot get in will not be told why.
      </p>
    </Banner>
  );
}
