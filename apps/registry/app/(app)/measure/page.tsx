import Link from 'next/link';
import { requireOperator } from '@/lib/operator';
import {
  bySource, capacity, failures, funnel, leakage, partnerPopulation,
  type FunnelRow, type LeakageRow, type Trend,
} from '@/lib/queries/measure';
import { SERVICE_FAILURE_LABEL } from '@/lib/metrics';
import { metricStrip, type MetricStripFigures } from '@/lib/queries/metricStrip';
import { siteFunnel } from '@/lib/queries/siteFunnel';
import { SiteFunnel } from '@/components/SiteFunnel';
import {
  Banner, Empty, monthLabel, RowLink, Section, shortDate, shortDateTime,
} from '@/components/ui';

export const dynamic = 'force-dynamic';

const TREND_WORD: Record<Trend, string> = {
  falling: 'Falling',
  steady: 'Steady',
  rising: 'Rising',
  too_short: 'Too short to say',
};

/*
 * ONE MEANING PER COLOUR, AND THIS TABLE HAD BORROWED TWO OF THEM.
 *
 * Everywhere else in this console `--color-expired` means a thing has lapsed and
 * somebody is now out of compliance — an expired licence, a TB clearance past its date,
 * a credential that has stopped a provider being referable. `--color-ok` means the
 * opposite: a requirement is met.
 *
 * Here they were painting a household's HOURS. A case whose hours are falling is in
 * breach of nothing; a case whose hours are rising is compliant with nothing. The two
 * strongest signals in the interface were being spent on a number that carries no
 * obligation at all, which is how a colour stops meaning anything — somebody who has
 * seen red for "hours down 30%" reads the red on an expired licence a little less
 * urgently, and that is not recoverable by being careful later.
 *
 * There is a second reason for the green. It says more hours is good news. More hours
 * means a parent is declining, and the registry's fee rises with the figure. This
 * console does not get to call that good, and its own interest in the number is exactly
 * the reason to keep it off the colour.
 *
 * So: colour marks what needs looking at, not what is desirable. Falling is the only
 * row in this table anybody follows up — a household drifting away, or care ending
 * without a record of why — and it takes the colour this console already uses for
 * "look at this soon". Rising and steady need nothing, so they are ink.
 */
const TREND_COLOR: Record<Trend, string> = {
  falling: 'var(--color-soon)',
  steady: 'var(--ink-soft)',
  rising: 'var(--ink-soft)',
  too_short: 'var(--ink-faint)',
};

function pct(x: number | null): string {
  return x === null ? '—' : `${Math.round(x * 100)}%`;
}

/** A bar, for reading a series down a column. Width only — no axis it does not have. */
function Bar({ value, max, tone }: { value: number; max: number; tone?: string }) {
  const width = max > 0 ? Math.max(value > 0 ? 2 : 0, (value / max) * 100) : 0;
  return (
    <span className="inline-flex h-2 w-24 overflow-hidden rounded-sm align-middle"
      style={{ background: 'var(--line-soft)' }}>
      <span style={{ width: `${width}%`, background: tone ?? 'var(--accent)' }} />
    </span>
  );
}

/**
 * The five figures at the top — work order 04 T46 and T47.
 *
 * T47 RETIRED A METRIC ITS OWN AUTHOR PROPOSED: operator hours per active case per
 * month. Self-reported time tracking rises for the first two or three months of any
 * system like this, while records that lived in somebody's head get typed in — so it
 * would have read as the tool making them slower at exactly the moment they were deciding
 * whether to keep using it.
 *
 * What replaces it goes UP when the tool is working, is computed from rows the console
 * already writes, and cannot be self-reported: active cases held with no service failure
 * ever recorded against them.
 *
 * The response-time figure is the same call the website's published claim is bound to.
 * Deliberately: a strip showing one number while the site is bound to another is two
 * measurements of one thing, and the second one somebody finds is the one they stop
 * trusting. Below the sample floor it says so rather than showing a median of three
 * cases.
 */
function Strip({ figures }: { figures: MetricStripFigures }) {
  const { response } = figures;
  const cells: { label: string; value: string; note?: string; tone?: string }[] = [
    {
      label: 'Open enquiries',
      value: String(figures.openInquiries),
      note: figures.openInquiries === 0 ? 'nothing waiting' : 'unanswered',
      tone: figures.openInquiries > 0 ? 'var(--color-soon)' : undefined,
    },
    {
      label: 'Clean active cases',
      value: `${figures.cleanActiveCases} of ${figures.activeCases}`,
      note: 'no service failure ever recorded',
      tone: figures.activeCases > 0 && figures.cleanActiveCases === figures.activeCases
        ? 'var(--color-ok)' : undefined,
    },
    {
      label: 'First referral, median',
      value: response.p50Hours === null ? '—' : `${response.p50Hours}h`,
      note: response.p50Hours === null
        ? `${response.n} of 8 cases needed`
        : `${response.n} cases · ${response.p50BusinessHours ?? '—'}h in business hours`,
    },
    {
      label: 'Written statements owed',
      value: String(figures.writtenStatementsOutstanding),
      note: figures.writtenStatementsDueNow > 0
        ? `${figures.writtenStatementsDueNow} due by tomorrow`
        : 'none due by tomorrow',
      tone: figures.writtenStatementsDueNow > 0 ? 'var(--color-critical)' : undefined,
    },
    {
      label: 'Credentials lapsing',
      value: String(figures.credentialsExpiringSoon),
      note: 'inside thirty days',
      tone: figures.credentialsExpiringSoon > 0 ? 'var(--color-soon)' : undefined,
    },
  ];

  return (
    <div
      data-metric-strip="true"
      className="mb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-5"
    >
      {cells.map((cell) => (
        <div key={cell.label} className="card px-4 py-3">
          <p className="text-xs" style={{ color: 'var(--ink-faint)' }}>{cell.label}</p>
          <p className="nums mt-1 text-lg" style={{ color: cell.tone }}>{cell.value}</p>
          {cell.note ? (
            <p className="mt-0.5 text-[0.6875rem]" style={{ color: 'var(--ink-faint)' }}>
              {cell.note}
            </p>
          ) : null}
        </div>
      ))}
    </div>
  );
}

function FunnelLine({ row, worst }: { row: FunnelRow; worst: boolean }) {
  return (
    <tr className="border-t hair">
      <td className="px-4 py-2 text-sm">
        {row.label}
        {worst ? (
          <span className="ml-2 text-[0.6875rem]" style={{ color: 'var(--color-soon)' }}
            title="The largest share lost between two steps whose cases nest. Where to look first, not a conclusion.">
            biggest drop
          </span>
        ) : null}
      </td>
      <td className="px-4 py-2 nums text-sm">{row.cases}</td>
      <td className="px-4 py-2">
        <span className="nums text-sm">{pct(row.ofEnquiries)}</span>
      </td>
      <td className="px-4 py-2 nums text-sm">
        {row.skippedPrevious > 0 ? (
          <span style={{ color: 'var(--color-soon)' }} title="These cases have no record of the step above, so the column above them is not a subset of this one.">
            {row.skippedPrevious}
          </span>
        ) : '—'}
      </td>
      <td className="px-4 py-2 nums text-sm">
        {row.medianDays === null ? (
          <span style={{ color: 'var(--ink-faint)' }}>
            {row.medianOf === 0 ? '—' : `too few (${row.medianOf})`}
          </span>
        ) : (
          <>
            {row.medianDays}d
            <span className="ml-1.5 text-[0.6875rem]" style={{ color: 'var(--ink-faint)' }}>
              of {row.medianOf}
            </span>
          </>
        )}
      </td>
    </tr>
  );
}

/**
 * Each row is drawn to ITS OWN maximum, not a scale shared down the column.
 *
 * Shared, the tapering engagement — the one row this section exists for — rendered as
 * six nearly flat bars, because its 43 hours a month sat against another household's
 * 173 and everything it did happened in the bottom quarter of the box. The shape is the
 * point; the magnitude is in the Latest column and in the tooltip. Heights are not
 * comparable between rows, which is why the header says so: two families buying
 * different amounts of different care is not a comparison worth drawing.
 */
function LeakageLine({ row }: { row: LeakageRow }) {
  const max = Math.max(1, ...row.series.map((p) => p.hours));
  return (
    <tr className="border-t hair align-top">
      <td className="px-4 py-2 text-sm">
        <RowLink href={`/cases/${row.caseId}`}>{row.householdName}</RowLink>
        <span className="ml-1.5 text-[0.6875rem]" style={{ color: 'var(--ink-faint)' }}>
          {row.status}
        </span>
      </td>
      <td className="px-4 py-2 text-sm whitespace-nowrap"
        style={{ color: TREND_COLOR[row.trend] }}>
        {TREND_WORD[row.trend]}
        {row.decline !== null ? (
          <span className="nums ml-1.5">{Math.round(row.decline * 100)}% down</span>
        ) : null}
      </td>
      <td className="px-4 py-2">
        <span className="flex flex-wrap items-end gap-1">
          {row.series.map((p) => (
            <span key={p.month} className="inline-flex flex-col items-center gap-0.5"
              title={`${monthLabel(p.month)}: ${p.hours} hours`}>
              <span className="inline-block w-5 rounded-sm"
                style={{
                  height: `${Math.max(2, (p.hours / max) * 28)}px`,
                  background: row.trend === 'falling'
                    ? 'var(--color-expired)' : 'var(--accent)',
                }} />
              <span className="nums text-[0.5625rem]" style={{ color: 'var(--ink-faint)' }}>
                {monthLabel(p.month).slice(0, 1)}
              </span>
            </span>
          ))}
        </span>
      </td>
      <td className="px-4 py-2 nums text-sm">
        {row.series[row.series.length - 1]?.hours ?? '—'}
      </td>
    </tr>
  );
}

export default async function MeasurePage() {
  const { ctx } = await requireOperator();

  const [strip, steps, sources, cap, hours, failed, partners, site] = await Promise.all([
    metricStrip(ctx),
    funnel(ctx),
    bySource(ctx),
    capacity(ctx),
    leakage(ctx),
    failures(ctx),
    /*
     * The partner figure, from the definition /partners owns. Imported rather than
     * counted here: this screen printed three partner-looking rows while /partners
     * printed nothing sent, and an operator compared the two. Whichever screen reports
     * this number next gets it from the same call.
     */
    partnerPopulation(),
    /*
     * T71. The half of the journey that happens before a case exists — `site_events`
     * rather than `metric_events`, and nothing joins the two: a join would mean the
     * public site's events carried an identifier that reached the case, which is the
     * one thing core migration 0057 refuses.
     */
    siteFunnel(ctx),
  ]);

  /*
   * The biggest drop between consecutive steps. The only derived judgment on this
   * screen, and a pointer rather than a conclusion: the step that loses most is where to
   * look first.
   *
   * Two steps are skipped when deciding it. One whose cases do not nest in the step
   * above (`skippedPrevious`) is not losing anybody — the sets are simply not subsets.
   * And one with no cases at all while a LATER step has some is proof the step is
   * skippable, not that everyone stopped there: the first version of this marked "a
   * bench was screened" as the biggest drop at a 100% loss, when what it really meant
   * was that the match screen is not on the path to a referral in this data. A genuine
   * dead end — nothing recorded here and nothing after it either — still gets marked.
   */
  let worstStep: string | null = null;
  let worstLoss = 0;
  for (let i = 1; i < steps.length; i++) {
    const before = steps[i - 1]!;
    const here = steps[i]!;
    if (before.cases === 0 || here.skippedPrevious > 0) continue;
    const laterHasCases = steps.slice(i + 1).some((s) => s.cases > 0);
    if (here.cases === 0 && laterHasCases) continue;
    const lost = (before.cases - here.cases) / before.cases;
    if (lost > worstLoss) { worstLoss = lost; worstStep = here.step; }
  }

  const notNested = steps.filter((s) => s.skippedPrevious > 0);
  const maxActive = Math.max(1, ...cap.months.map((m) => m.activeCases));
  // The month in progress, where there is one. Null only before the first referral.
  const thisMonth = cap.months.find((m) => m.partial) ?? null;
  const fallingCount = hours.filter((r) => r.trend === 'falling').length;

  return (
    <>
      <div className="mb-4">
        <h1 className="text-lg font-semibold tracking-tight">Measure</h1>
        <p className="mt-0.5 text-xs" style={{ color: 'var(--ink-faint)' }}>
          § 8. Where the work comes from, how much can be held at once, and which
          household is quietly going elsewhere.
        </p>
      </div>

      <Strip figures={strip} />

      {notNested.length > 0 ? (
        <Banner tone="note" title="These steps are not nested, so read the column carefully">
          <p>
            {notNested.map((s) => `${s.skippedPrevious} at “${s.label.toLowerCase()}”`)
              .join(', ')}{' '}
            {notNested.length === 1 ? 'has' : 'have'} no record of the step above.
            A bench is screened when the match screen is opened, which an operator may
            skip — so a case can be referred with nothing recorded before it. The share
            column is therefore measured against enquiries arriving, never against the
            row above, and a conversion rate between two of these steps would be a tidy
            chart of a fiction.
          </p>
        </Banner>
      ) : null}

      {/*
        * THE SITE'S FUNNEL ABOVE THE CASE FUNNEL, which is the order the journey
        * happens in and not the order the screens were built in. The one below starts
        * at "an enquiry arrived"; this one asks how many people got that far.
        */}
      <SiteFunnel figures={site} />

      <Section
        title="The funnel"
        blurb="First time each case reached each step. A case screened twice or referred twice counts once."
      >
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr className="text-left">
                <th className="px-4 py-2">Step</th>
                <th className="px-4 py-2">Cases</th>
                <th className="px-4 py-2">Of enquiries</th>
                <th className="px-4 py-2">Skipped the step above</th>
                <th className="px-4 py-2">Median since previous</th>
              </tr>
            </thead>
            <tbody>
              {steps.map((s) => (
                <FunnelLine key={s.step} row={s} worst={s.step === worstStep} />
              ))}
            </tbody>
          </table>
        </div>
        <p className="border-t hair px-4 py-3 text-xs leading-relaxed"
          style={{ color: 'var(--ink-faint)' }}>
          A median is shown only once three cases have made both steps. One case&rsquo;s
          median is that case, and beside a percentage it reads as a rate.
        </p>
      </Section>

      <Section
        title="Where the work comes from"
        blurb="§ 8 asks whether the binding constraint is demand or capacity. A channel that sends many and converts none is not the same problem as one that sends three and converts three."
      >
        {/*
          * The partner figure sits ABOVE the label table, and says what it is, because
          * the two were read as one number. This screen showed three rows whose labels
          * began "Partner:" while /partners showed nothing sent, and the difference was
          * taken for a disagreement about how many partners exist. It was not: a source
          * is operator free text and a partner referral is a foreign key. Both are now
          * on the screen, each named, and the key comes from the module that owns it.
          */}
        <div className="grid gap-x-6 gap-y-3 border-b hair px-4 py-4 sm:grid-cols-3">
          <div>
            <span className="label">Partners on the list</span>
            <p className="nums text-sm">{partners.partners}</p>
          </div>
          <div>
            <span className="label">Families attributed to one by record</span>
            <p className="nums text-sm">{partners.referrals}</p>
          </div>
          <div>
            <span className="label">Of those, on the books</span>
            <p className="nums text-sm">{partners.became}</p>
          </div>
        </div>
        <p className="border-b hair px-4 py-2.5 text-xs leading-relaxed"
          style={{ color: 'var(--ink-faint)' }}>
          Those three are the figures on Partners, read from the same place, so the two
          screens cannot part company. The table below is something else: a source is a
          label recorded on the enquiry, not a link to anybody, and nothing checks it
          against the partner list. A row reading &ldquo;Partner&rdquo; is what somebody
          typed — it is not evidence that a named partner sent that family, and it
          grants no partner the right to read the outcome.
        </p>
        {/*
          * Two dimensions, said apart rather than printed as one column.
          *
          * A row marked "page only" is not a channel: nobody recorded how that family
          * came to us, and all that is known is which page the form was served at.
          * Adding it to a channel row counts a family once in each of two different
          * questions. The rows are not summed anywhere on this screen for that reason.
          */}
        {sources.some((s) => s.recordedAs === 'page') ? (
          <p className="border-b hair px-4 py-2.5 text-xs leading-relaxed"
            style={{ color: 'var(--ink-faint)' }}>
            Rows marked <span style={{ color: 'var(--color-soon)' }}>page only</span> are
            not channels. Nobody recorded how that family came to us, so what is shown is
            the page their form was served at — and three pages are not three channels.
            Do not add those rows to the ones above them.
          </p>
        ) : null}
        {sources.length === 0 ? (
          <Empty>No enquiry has recorded a source yet.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="text-left">
                  <th className="px-4 py-2">
                    Source label, as recorded
                    <span className="ml-1.5 normal-case" style={{ opacity: 0.7 }}>
                      (typed, not keyed)
                    </span>
                  </th>
                  <th className="px-4 py-2">Enquiries</th>
                  <th className="px-4 py-2">Reached a referral</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody>
                {sources.map((s) => (
                  <tr key={`${s.recordedAs}:${s.source}`} className="border-t hair">
                    <td className="px-4 py-2 text-sm">
                      {s.source}
                      {s.recordedAs === 'page' ? (
                        <span className="ml-2 text-[0.6875rem]"
                          style={{ color: 'var(--color-soon)' }}
                          title="The page the form was served at, not a channel somebody recorded. Nobody has said how this family came to us.">
                          page only
                        </span>
                      ) : null}
                    </td>
                    <td className="px-4 py-2 nums text-sm">{s.enquiries}</td>
                    <td className="px-4 py-2 nums text-sm">{s.reachedReferral}</td>
                    <td className="px-4 py-2">
                      <Bar value={s.reachedReferral} max={Math.max(1, s.enquiries)} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <Section
        title="Capacity"
        blurb="Concurrent cases held without a service failure. Not minutes per case: a time metric is the first thing abandoned in any tool, and admin time rises for the first months while habits change — so it would read as failure exactly when the tool is working."
      >
        <div className="grid gap-x-6 gap-y-3 border-b hair px-4 py-4 sm:grid-cols-3">
          <div>
            <span className="label">Held now</span>
            <p className="nums text-sm">{cap.heldNow}</p>
          </div>
          <div>
            <span className="label">Of those, never a failure</span>
            <p className="nums text-sm">
              {cap.cleanNow}
              {cap.heldNow > 0 ? (
                <span className="ml-2 text-xs" style={{ color: 'var(--ink-faint)' }}>
                  ({pct(cap.cleanNow / cap.heldNow)})
                </span>
              ) : null}
            </p>
          </div>
          <div>
            {/*
              * Finished months only. A record compared against a month that is still
              * running is not a record, and this month's own figure is the first row of
              * the table below anyway.
              */}
            <span className="label">Most held in a finished month</span>
            <p className="nums text-sm">
              {cap.peak ? `${cap.peak.cases}` : '—'}
              <span className="ml-2 text-xs" style={{ color: 'var(--ink-faint)' }}>
                {cap.peak ? `in ${monthLabel(cap.peak.month)}` : 'no month has finished yet'}
              </span>
            </p>
          </div>
        </div>
        <p className="border-b hair px-4 py-2.5 text-xs leading-relaxed"
          style={{ color: 'var(--ink-faint)' }}>
          Held means referred and not ended — including a household still waiting on a
          first shift and one whose care is paused. Both are being carried. An enquiry in
          the queue is not: that is capacity not yet used, and counting it would make a
          backlog look like throughput.
        </p>
        {thisMonth ? (
          <p className="border-b hair px-4 py-2.5 text-xs leading-relaxed"
            style={{ color: 'var(--ink-faint)' }}>
            {/*
              * The two numbers on this screen that look like they should agree, and the
              * reason they do not. A month counts every case held at any point in it;
              * "held now" counts this moment. For a finished month those are the same
              * figure. For this one they differ by the cases that ended part-way
              * through, and that number is stated rather than left to be worked out.
              */}
            {monthLabel(thisMonth.month)} is still running, so its{' '}
            <span className="nums">{thisMonth.activeCases}</span>{' '}
            {thisMonth.activeCases === 1 ? 'case' : 'cases'} are every one held at any
            point this month.
            {cap.endedThisMonth > 0 ? (
              <>
                {' '}That is the <span className="nums">{cap.heldNow}</span> held right
                now, plus the{' '}
                {cap.endedThisMonth === 1
                  ? 'one that ended'
                  : <><span className="nums">{cap.endedThisMonth}</span> that ended</>}
                {' '}earlier in it.
              </>
            ) : (
              <>
                {' '}Nothing has ended this month, so that is also the number held right
                now — the two part company the first time a case ends part-way through a
                month.
              </>
            )}
            {' '}Its service failures have had fewer days to land in than the months above
            it, which is why it is marked below and kept out of the record beside.
          </p>
        ) : null}

        {cap.months.length === 0 ? (
          <Empty>No case has been referred yet, so nothing has been held.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="text-left">
                  <th className="px-4 py-2">Month</th>
                  <th className="px-4 py-2">Cases held</th>
                  <th className="px-4 py-2" />
                  <th className="px-4 py-2">Service failures</th>
                </tr>
              </thead>
              <tbody>
                {[...cap.months].reverse().map((m) => (
                  <tr key={m.month} className="border-t hair">
                    <td className="px-4 py-2 nums text-sm whitespace-nowrap">
                      {monthLabel(m.month)}
                      {m.partial ? (
                        <span className="ml-2 text-[0.6875rem]"
                          style={{ color: 'var(--ink-faint)' }}>
                          in progress
                        </span>
                      ) : null}
                    </td>
                    <td className="px-4 py-2 nums text-sm">{m.activeCases}</td>
                    <td className="px-4 py-2"><Bar value={m.activeCases} max={maxActive} /></td>
                    <td className="px-4 py-2 nums text-sm">
                      {m.failures > 0 ? (
                        <span style={{ color: 'var(--color-expired)' }}>{m.failures}</span>
                      ) : (
                        <span style={{ color: 'var(--ink-faint)' }}>—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {cap.failuresByKind.length > 0 ? (
          <div className="border-t hair px-4 py-3">
            <span className="label">What went wrong</span>
            <p className="mt-1 text-xs" style={{ color: 'var(--ink-soft)' }}>
              {cap.failuresByKind
                .map((k) => `${SERVICE_FAILURE_LABEL[k.kind]} (${k.failures})`)
                .join(' · ')}
            </p>
          </div>
        ) : null}
      </Section>

      <Section
        title="Leakage"
        blurb="Billed hours per case per month. At 30–50 week median durations a small book yields three to six ended cases in six months, which is not a sample — so the end reason arrives far too late to steer anything. This is the series that moves first."
        right={fallingCount > 0 ? (
          <span className="text-xs" style={{ color: 'var(--color-expired)' }}>
            {fallingCount} falling
          </span>
        ) : null}
      >
        {hours.length === 0 ? (
          <Empty>
            No hours recorded yet. They go in on the case, one month at a time — the
            figure the invoices produce, not an estimate.
          </Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="text-left">
                  <th className="px-4 py-2">Household</th>
                  <th className="px-4 py-2">Direction</th>
                  <th className="px-4 py-2">
                    Hours by month
                    <span className="ml-1.5 normal-case" style={{ opacity: 0.7 }}>
                      (each row to its own scale)
                    </span>
                  </th>
                  <th className="px-4 py-2">Latest</th>
                </tr>
              </thead>
              <tbody>
                {hours.map((r) => <LeakageLine key={r.caseId} row={r} />)}
              </tbody>
            </table>
          </div>
        )}
        <p className="border-t hair px-4 py-3 text-xs leading-relaxed"
          style={{ color: 'var(--ink-faint)' }}>
          A direction is only called after four months, and only on a change of a fifth or
          more. Three months lets one fortnight of holiday cover read as a household
          leaving, and the response to that false positive is a conversation that implies
          you think they are going.
        </p>
      </Section>

      <Section
        title="Service failures"
        blurb="Named, because a missed shift is a thing that happened to a family. Recording one routes nothing and reaches no provider's record."
      >
        {failed.length === 0 ? (
          <Empty>None recorded. They go in on the case.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="text-left">
                  <th className="px-4 py-2">When</th>
                  <th className="px-4 py-2">Household</th>
                  <th className="px-4 py-2">What happened</th>
                  <th className="px-4 py-2">Recorded</th>
                </tr>
              </thead>
              <tbody>
                {failed.map((f) => (
                  <tr key={f.id} className="border-t hair align-top">
                    <td className="px-4 py-2 nums text-sm whitespace-nowrap">
                      {shortDate(f.onDate)}
                    </td>
                    <td className="px-4 py-2 text-sm">
                      <RowLink href={`/cases/${f.caseId}`}>{f.householdName}</RowLink>
                      {' · '}
                      <Link href={`/audit?household=${f.householdId}`}
                        className="text-xs underline underline-offset-4"
                        style={{ color: 'var(--ink-faint)' }}>
                        trail
                      </Link>
                    </td>
                    <td className="px-4 py-2 text-sm">
                      {SERVICE_FAILURE_LABEL[f.kind]}
                      {f.note ? (
                        <span className="block text-xs" style={{ color: 'var(--ink-soft)' }}>
                          {f.note}
                        </span>
                      ) : null}
                    </td>
                    <td className="px-4 py-2 nums text-xs" style={{ color: 'var(--ink-faint)' }}>
                      {shortDateTime(f.recordedAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <p className="pb-6 text-xs leading-relaxed" style={{ color: 'var(--ink-faint)' }}>
        The funnel, the sources and the capacity series are counts and name nobody.
        Leakage and the failure list are per household, so opening this screen is
        recorded against each household it names — the same as opening their case would
        be. An instrumentation screen is not a side door.
      </p>
    </>
  );
}
