/**
 * The four queue sizes in the nav, in one statement.
 *
 * WHY THIS EXISTS, AND IT IS A POOL QUESTION RATHER THAN A LATENCY ONE. Each
 * `consoleDb().query` is a `withRole` transaction, and a transaction holds a pooled
 * connection for its whole length. The signed-in layout renders on all sixteen console
 * screens, and measured through `tests/poolDemand.test.ts` it wanted ELEVEN of the
 * pool's sixteen connections at once — four of them four separate transactions for four
 * integers.
 *
 * Eleven is too many for something that runs under every page. It leaves five for the
 * page itself, and `/cases/[caseId]` wants more than that. The failure when a pool
 * saturates is the worst-shaped one this codebase has had: `poolLimits` records that
 * with `connectionTimeoutMillis` unset it presented as a page that never finished, with
 * no error and nothing in the audit trail. It is bounded at ten seconds now, which makes
 * it a loud failure rather than a silent one, not a failure worth having.
 *
 * THE ALTERNATIVE WAS TO RAISE THE CEILING, AND THAT IS THE WRONG DIRECTION HERE. The
 * pool is per serverless instance and concurrency on Vercel comes from the number of
 * instances, not from the size of each one's pool — so `max` multiplies by instance
 * count at the pooler, which has limits of its own that this deployment does not own.
 * Shrinking the demand is the change that does not depend on somebody else's budget.
 *
 * COMPOSED, NOT RETYPED. Each predicate has exactly one definition, in the module that
 * owns the thing it counts, and this assembles them. A combined query with the four
 * WHERE clauses written out again would be a second place "pending" is decided — which
 * is the trade this file exists to avoid making.
 */
import { cache } from 'react';
import { consoleDb } from '@/lib/consoleDb';
import { PENDING_SUBMISSIONS_COUNT } from '@/lib/queries/submissions';
import { PENDING_REQUESTS_COUNT } from '@/lib/queries/bench';
import { UNHANDLED_INQUIRIES_COUNT } from '@/lib/queries/intake';
import { UNHANDLED_APPLICATIONS_COUNT } from '@/lib/queries/applications';

export interface QueueCounts {
  pendingSubmissions: number;
  pendingRequests: number;
  unhandledInquiries: number;
  unhandledApplications: number;
}

/*
 * `cache()`d, because `countUnhandledInquiries` is — and that memoisation was the only
 * reason one of the four was wrapped and the other three were not. The layout and
 * `/today` both want the enquiry count, and before this existed the cached function
 * deduped them into one statement. Composing the four here bypassed that wrapper, so
 * /today counted enquiries twice: once in the combined statement and once through the
 * cache. Caching this restores the dedupe for the layout's own re-renders, and
 * `getUnhandledInquiries` on the page keeps its own.
 */
export const queueCounts = cache(async (): Promise<QueueCounts> => {
  const { query } = await consoleDb();
  const [row] = await query<Record<string, string>>(
    `SELECT
       (${PENDING_SUBMISSIONS_COUNT})    AS submissions,
       (${PENDING_REQUESTS_COUNT})       AS requests,
       (${UNHANDLED_INQUIRIES_COUNT})    AS inquiries,
       (${UNHANDLED_APPLICATIONS_COUNT}) AS applications`,
  );
  return {
    pendingSubmissions: Number(row?.submissions ?? 0),
    pendingRequests: Number(row?.requests ?? 0),
    unhandledInquiries: Number(row?.inquiries ?? 0),
    unhandledApplications: Number(row?.applications ?? 0),
  };
});
