/**
 * The five numbers at the top of the measure screen — work order 04 T46 and T47.
 *
 * T47 DELETES A METRIC THE WORK ORDER'S OWN AUTHOR PROPOSED, and the reasoning is worth
 * keeping because it applies to every metric anybody will propose next. "Operator hours
 * per active case per month" is self-reported time tracking, and it RISES for the first
 * two or three months of any system like this, while records that used to live in
 * somebody's head get typed in. It would have read as the tool making them slower at
 * exactly the moment they were deciding whether to keep using it.
 *
 * (It never reached this codebase: nothing here has ever recorded operator hours.
 * `recordMonthHours` is a different figure — BILLED hours per case, the § 8 leakage
 * series, which is a household drifting to a direct hire. Worth saying, because the two
 * have similar names and deleting the wrong one would have removed the only series that
 * shows a family leaving.)
 *
 * WHAT REPLACES IT: active cases held concurrently without a service failure. The five
 * kinds this schema records are already written in the ordinary course — a missed shift,
 * an unanswered discharge call, a lapsed credential that reached a household, no
 * eligible provider available, and `other` — so the number needs no new data entry,
 * cannot be self-reported, and GOES UP when the tool is working.
 *
 * (The work order named four slightly different kinds. The enum is the authority:
 * `service_failure_kind` in core migration 0001, which is what the console's own
 * `recordServiceFailure` writes.)
 *
 * THE OTHER FOUR ARE THE OPERATOR'S DAY, not a dashboard: what is waiting, how fast the
 * answer went out, what is owed tomorrow, and what lapses this month. A figure nobody
 * acts on is a figure that trains somebody to ignore the strip.
 */
import { consoleDb } from '@/lib/consoleDb';
import { auditRead, type AuditContext } from '@/lib/audit';
import { firstReferralSample, type ResponseSample } from '@h-hallows/core/domain';

export interface MetricStripFigures {
  /** Enquiries nobody has answered. */
  openInquiries: number;
  /** Active cases with no service failure recorded against them, ever. */
  cleanActiveCases: number;
  /** Active cases, so the one above can be read as a proportion. */
  activeCases: number;
  /** Spoken disclosures whose written statement has not gone out. */
  writtenStatementsOutstanding: number;
  /** Of those, the ones due on or before the next California business day. */
  writtenStatementsDueNow: number;
  /** Required credentials lapsing inside thirty days. */
  credentialsExpiringSoon: number;
  /** The response-time measurement, or nulls below the sample floor. */
  response: ResponseSample;
}

export async function metricStrip(ctx: AuditContext): Promise<MetricStripFigures> {
  const { query } = await consoleDb();

  const [counts] = await query<{
    open_inquiries: string; active_cases: string; clean_active: string;
    written_outstanding: string; written_due_now: string; credentials_soon: string;
  }>(
    /*
     * ONE STATEMENT FOR SIX FIGURES. The strip renders on a screen an operator opens
     * repeatedly, and six round trips to show six numbers is the shape the review found
     * on `/compliance` and `/audit`. Scalar subqueries rather than a join: each figure
     * is over a different table and a join would multiply rows before counting them,
     * which is how a count becomes wrong rather than slow.
     */
    `SELECT
       (SELECT count(*) FROM inquiries WHERE handled_at IS NULL)::text
         AS open_inquiries,

       (SELECT count(*) FROM cases
         WHERE deleted_at IS NULL AND status = 'active')::text
         AS active_cases,

       /*
        * The T47 metric. No service failure EVER recorded against the case — not "none
        * this month", because a month window would let a case that failed in March
        * count as clean in May, and the number is meant to be the one an operator can
        * be proud of.
        */
       (SELECT count(*) FROM cases c
         WHERE c.deleted_at IS NULL AND c.status = 'active'
           AND NOT EXISTS (
             SELECT 1 FROM service_failures f WHERE f.case_id = c.id))::text
         AS clean_active,

       (SELECT count(*) FROM disclosures d
          JOIN cases c ON c.id = d.case_id
         WHERE c.deleted_at IS NULL AND d.written_sent_on IS NULL)::text
         AS written_outstanding,

       /*
        * Due by the next California business day. The due date is already computed in
        * business days by core's writtenStatementDueOn, so this is a comparison against
        * California's date rather than arithmetic — and the date is asked of the
        * database in the one spelling the clock rule permits.
        *
        * No backticks in a SQL comment inside a template literal. That is the sixth time
        * in this codebase; it ends the literal and the error points at the next line.
        */
       (SELECT count(*) FROM disclosures d
          JOIN cases c ON c.id = d.case_id
         WHERE c.deleted_at IS NULL AND d.written_sent_on IS NULL
           AND d.written_due_on <= (now() AT TIME ZONE 'America/Los_Angeles')::date + 1)::text
         AS written_due_now,

       (SELECT count(*) FROM credentials cr
          JOIN providers p ON p.id = cr.provider_id
         WHERE cr.deleted_at IS NULL AND p.deleted_at IS NULL
           AND p.status = 'active'
           AND cr.expires_on IS NOT NULL
           AND cr.expires_on <= (now() AT TIME ZONE 'America/Los_Angeles')::date + 30
           AND cr.expires_on >= (now() AT TIME ZONE 'America/Los_Angeles')::date)::text
         AS credentials_soon`,
  );

  /*
   * The response-time sample comes from core, by the same function the claims register
   * binds its public promise to. Deliberately the same: a strip showing one figure while
   * the website is bound to another is two measurements of the same thing, and the
   * second one somebody finds is the one they stop trusting.
   */
  const response = await firstReferralSample(query);

  /*
   * `today` is the audit entity the rest of the measure screen records against — the
   * vocabulary is a CHECK constraint in core and it has no `measure` member, so the two
   * § 8 reads beside this one use `today` and so does this. Worth a line because the
   * first draft invented an entity and the typecheck named the twenty-nine that exist.
   */
  await auditRead(ctx, 'today', null, { read: 'the metric strip' });

  return {
    openInquiries: Number(counts!.open_inquiries),
    activeCases: Number(counts!.active_cases),
    cleanActiveCases: Number(counts!.clean_active),
    writtenStatementsOutstanding: Number(counts!.written_outstanding),
    writtenStatementsDueNow: Number(counts!.written_due_now),
    credentialsExpiringSoon: Number(counts!.credentials_soon),
    response,
  };
}
