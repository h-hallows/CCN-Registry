import { requireOperator } from '@/lib/operator';
import { listCases } from '@/lib/queries/cases';
import { URGENCY_LABEL } from '@/lib/domain/buckets';
import {
  CARE_LABEL, Empty, RowLink, Section, shortDate, STATUS_LABEL,
} from '@/components/ui';
import type { CaseStatusValue } from '@h-hallows/core/schema';

export const dynamic = 'force-dynamic';

const STATUSES: CaseStatusValue[] = ['inquiry', 'matching', 'referred', 'active', 'paused', 'ended'];

export default async function CasesPage({
  searchParams,
}: { searchParams: Promise<{ status?: string }> }) {
  const { ctx } = await requireOperator();
  const { status } = await searchParams;
  const valid = STATUSES.includes(status as CaseStatusValue) ? (status as CaseStatusValue) : undefined;
  const rows = await listCases(ctx, valid ? { status: valid } : undefined);

  return (
    <>
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight">Cases</h1>
          <p className="mt-0.5 text-xs" style={{ color: 'var(--ink-faint)' }}>
            {rows.length} case{rows.length === 1 ? '' : 's'}
            {valid ? ` with status ${STATUS_LABEL[valid]}` : ''}
          </p>
        </div>
        {/*
          * THE ACTIVE FILTER IS NOT COLOUR ALONE. Seven links differing only by
          * `--ink` against `--ink-faint` — no aria-current, no weight, no underline. A
          * screen reader read seven identical links, and a reader with low vision
          * looking at 3 cases out of 40 had no indication that a filter was applied.
          * The heading above does say "3 cases with status Ended", which was the saving
          * grace and is not a reason for the control itself to be ambiguous.
          */}
        <nav className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
          <a
            href="/cases"
            aria-current={valid ? undefined : 'true'}
            className={valid ? 'hover:underline' : 'font-semibold underline underline-offset-4'}
            style={{ color: valid ? 'var(--ink-faint)' : 'var(--ink)' }}
          >
            All
          </a>
          {STATUSES.map((s) => (
            <a
              key={s}
              href={`/cases?status=${s}`}
              aria-current={valid === s ? 'true' : undefined}
              className={valid === s
                ? 'font-semibold underline underline-offset-4' : 'hover:underline'}
              style={{ color: valid === s ? 'var(--ink)' : 'var(--ink-faint)' }}
            >
              {STATUS_LABEL[s]}
            </a>
          ))}
        </nav>
      </div>

      <Section title="Household cases">
        {rows.length === 0 ? (
          <Empty>
            {valid
              ? 'No case has that status.'
              : 'No case exists yet. Opening an enquiry as a case on Enquiries is what '
                + 'creates the first household.'}
          </Empty>
        ) : (
          <div className="scroller">
            <table>
              <thead>
                <tr>
                  <th>Household</th><th>Status</th><th>Care</th><th>Urgency</th><th>Area</th>
                  <th>Hours/wk</th><th>Primary</th><th>Written statement</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => (
                  <tr key={c.id}>
                    <td><RowLink href={`/cases/${c.id}`}>{c.householdName}</RowLink></td>
                    <td style={{ color: 'var(--ink-soft)' }}>{STATUS_LABEL[c.status]}</td>
                    <td style={{ color: 'var(--ink-soft)' }}>{CARE_LABEL[c.care] ?? c.care}</td>
                    <td style={{
                      color: c.urgency === 'discharge' || c.urgency === 'same_day'
                        ? 'var(--color-critical)' : 'var(--ink-faint)',
                    }}>
                      {URGENCY_LABEL[c.urgency]}
                    </td>
                    <td style={{ color: 'var(--ink-soft)' }}>{c.crArea}</td>
                    <td className="nums" style={{ color: 'var(--ink-soft)' }}>{c.hoursPerWeek ?? '—'}</td>
                    <td style={{ color: 'var(--ink-soft)' }}>{c.primaryProviderName ?? '—'}</td>
                    <td className="nums" style={{ color: 'var(--ink-faint)' }}>
                      {/*
                        * OUTSTANDING FIRST. This read `writtenSentOn` first, off a copy
                        * on `cases` that any disclosure's delivery overwrote — so a case
                        * with one statement sent and an older one still owed showed as
                        * "sent" in grey on the one screen that surveys every case, while
                        * /compliance showed the same case overdue. Now a statement still
                        * owed always wins the cell.
                        */}
                      {c.outstandingWrittenDueOn
                        ? <span style={{ color: 'var(--color-critical)' }}>due {shortDate(c.outstandingWrittenDueOn)}</span>
                        : c.lastWrittenSentOn
                          ? `sent ${shortDate(c.lastWrittenSentOn)}`
                          : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </>
  );
}
