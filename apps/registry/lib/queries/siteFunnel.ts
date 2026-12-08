/**
 * What the public site does before an enquiry exists — work order 04 T71.
 *
 * NAMED `siteFunnel` BECAUSE `funnel` IS ALREADY TAKEN, and the two measure different
 * halves of the same journey. `lib/queries/measure.ts`'s `funnel` reads `metric_events`
 * and follows a CASE from intake to referral: everything after a household has reached
 * us. This one reads `site_events` and follows a VISIT up to the moment it becomes an
 * enquiry, or does not. They meet at `inquiry_submitted`, and nothing joins them —
 * deliberately, because a join would mean the site's events carried an identifier that
 * reached the case, which is the one thing migration 0057 refuses.
 *
 * THE CONSOLE READS THESE AND THE PUBLIC ROLE CANNOT. `ccn_app` has INSERT and no
 * SELECT on `site_events`: the counts are commercial information and in aggregate say
 * how many families enquired this week.
 *
 * WHY NINETY DAYS AND A TRAILING QUARTER. The database refuses to delete anything
 * younger than that, so a quarter is the longest window the data can be trusted to
 * cover in full. The comparison window is the quarter before it, which is as far back
 * as the retention floor allows — meaning the first comparison is possible ninety days
 * after launch and not before. The screen says so rather than drawing an empty chart.
 */
import { consoleDb } from '@/lib/consoleDb';
import { auditRead, type AuditContext } from '@/lib/audit';
import {
  abandonmentByField, conversion, type Conversion, type FunnelCounts,
} from '@h-hallows/core/domain';

export const WINDOW_DAYS = 90;

export interface SiteFunnel {
  counts: FunnelCounts;
  conversion: Conversion;
  /** Where abandonments stopped, worst field first. */
  abandonment: { field: string; count: number }[];
  /**
   * Visits that reached the enquiry form at all, which is the denominator the headline
   * figure does NOT use and is reported beside it so the difference is visible.
   */
  visits: number;
  /**
   * Submissions with no start recorded in the same visit.
   *
   * Not folded into the conversion figure and not hidden. It means JavaScript did not
   * run — a bundle that failed, a hardened browser, storage refused — and the enquiry
   * still arrived, because the form posts natively to a real `action`. That is the
   * native-submit path working, and the number is the only evidence anywhere that it
   * does.
   */
  submittedWithoutStart: number;
  /** True once the window holds enough starts for the ratio to mean anything. */
  comparable: boolean;
}

export async function siteFunnel(ctx: AuditContext): Promise<SiteFunnel> {
  const { query } = await consoleDb();

  /*
   * ONE STATEMENT FOR THE COUNTS, because six round trips to answer one screen is how a
   * dashboard becomes the slowest page in an application — and because the figures have
   * to be of the same instant. Two statements a second apart can report more
   * submissions than starts, and a reader who sees that once stops believing the screen.
   */
  const [row] = await query<Record<string, string>>(
    `SELECT
       count(*) FILTER (WHERE name = 'inquiry_started')::text        AS started,
       count(*) FILTER (WHERE name = 'inquiry_abandoned')::text      AS abandoned,
       count(*) FILTER (WHERE name = 'inquiry_submitted')::text      AS submitted,
       count(*) FILTER (WHERE name = 'phone_revealed')::text         AS phone_revealed,
       count(*) FILTER (WHERE name = 'phone_tapped')::text           AS phone_tapped,
       count(*) FILTER (WHERE name = 'cost_page_band_viewed')::text  AS cost_band,
       count(*) FILTER (WHERE name = 'disclosure_viewed')::text      AS disclosure,
       count(*) FILTER (WHERE name = 'rereferral_copy_viewed')::text AS rereferral,
       count(DISTINCT visit)::text                                   AS visits
     FROM site_events
     WHERE at > now() - ($1 || ' days')::interval`,
    [String(WINDOW_DAYS)],
  );

  const n = (key: string) => Number(row?.[key] ?? 0);
  const counts: FunnelCounts = {
    started: n('started'),
    abandoned: n('abandoned'),
    submitted: n('submitted'),
    phoneRevealed: n('phone_revealed'),
    phoneTapped: n('phone_tapped'),
    costBandViewed: n('cost_band'),
    disclosureViewed: n('disclosure'),
    rereferralCopyViewed: n('rereferral'),
  };

  const fields = await query<{ field: string | null; n: string }>(
    `SELECT field, count(*)::text AS n
       FROM site_events
      WHERE name = 'inquiry_abandoned' AND at > now() - ($1 || ' days')::interval
      GROUP BY field`,
    [String(WINDOW_DAYS)],
  );

  /*
   * A submission whose visit never recorded a start. `NOT EXISTS` rather than a count
   * comparison, because a visit can submit twice — somebody who enquires about a parent
   * and then about a neighbour — and the question is per submission, not per visit.
   */
  const [orphan] = await query<{ n: string }>(
    `SELECT count(*)::text AS n
       FROM site_events s
      WHERE s.name = 'inquiry_submitted'
        AND s.at > now() - ($1 || ' days')::interval
        AND NOT EXISTS (
          SELECT 1 FROM site_events p
           WHERE p.visit = s.visit AND p.name = 'inquiry_started' AND p.at <= s.at
        )`,
    [String(WINDOW_DAYS)],
  );

  const result = conversion(counts);

  /*
   * AUDITED AS A READ OF THE FUNNEL, which took a moment to settle. `site_events` is on
   * the UNAUDITED list in core — it holds no household, no provider and no identifier,
   * so a read of a row reveals nothing an audit trail exists to track, and auditing the
   * WRITES would put a row in the audit log for every visitor.
   *
   * The READ is different. An operator opening a commercial dashboard is an operator
   * action in this console, and every other screen here records one. So the entry is
   * about the screen rather than about the rows: entity `metric`, which is what the
   * other measurement reads use.
   */
  await auditRead(ctx, 'today', null, { read: 'the site funnel' });

  return {
    counts,
    conversion: result,
    abandonment: abandonmentByField(
      fields.map((f) => ({ field: f.field, count: Number(f.n) })),
    ),
    visits: n('visits'),
    submittedWithoutStart: Number(orphan?.n ?? 0),
    comparable: result.known,
  };
}
