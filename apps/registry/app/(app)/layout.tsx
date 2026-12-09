import { Suspense } from 'react';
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
  /*
   * THE GUARD, AND IT STAYS BLOCKING. `requireOperator()` redirects, so streaming a
   * shell before deciding whether somebody may see it is the one version of this
   * restructure that would be wrong. `ctx` is no longer needed here — the two streamed
   * components below take their own, and `requireOperator` is `cache()`d so that is the
   * same object rather than a second session lookup.
   */
  const { operator } = await requireOperator();
  /*
   * Three independent reads, and this layout renders on every screen — so running them
   * one after another put three serial round trips in front of every page in the
   * console, before the page's own queries had started.
   *
   * The queue sizes are only useful if they are visible from everywhere: a document
   * that sits unreviewed is a provider who stays off a shortlist they belong on, and a
   * household waiting on an answer is the one queue with a person at the other end.
   */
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
  const [
    today, pendingSubmissions, pendingRequestCount, unhandledInquiryCount,
    unhandledApplicationCount,
  ] = await Promise.all([
    getToday(ctx),
    countPendingSubmissions(),
    countPendingRequests(),
    countUnhandledInquiries(),
    countUnhandledApplications(),
  ]);

  return (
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
