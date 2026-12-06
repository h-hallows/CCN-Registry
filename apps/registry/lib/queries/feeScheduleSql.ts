/**
 * "The fee schedule in force", written once.
 *
 * WHY THIS FILE EXISTS. There were three definitions of it in this console and they did
 * not agree:
 *
 *   1. `feeSchedule.ts` nurseDeliveries — `ORDER BY effective_from DESC LIMIT 1`, with no
 *      tiebreak at all, so a tie was resolved by whatever the plan produced.
 *   2. `feeSchedule.ts` listSchedules — `in_force` was `effective_from = max(
 *      effective_from)`, which is TRUE FOR EVERY ROW of a tie, so the history badged two
 *      schedules "· in force" and `schedules.find(s => s.inForce)` picked the first.
 *   3. `statutoryFacts.ts`, twice — `ORDER BY effective_from DESC, version DESC LIMIT 1`,
 *      which is the correct one.
 *
 * `fee_schedules.version` is UNIQUE and `effective_from` is NOT, and the documented
 * workflow produces the tie: a schedule is never edited, it is "posted and superseded",
 * and the only database check is the seven-day embargo against `posted_at`. So v4 and v5
 * both effective 1 December, v5 being the corrected re-post, is the ordinary case.
 *
 * What that cost: `/compliance` named v5 in its panel and in the form's hidden
 * `scheduleId`, while `missing_current` was computed against v4 — so a nurse who had been
 * given v5 rendered in critical red as not having the current schedule, and clicking the
 * "record delivery" the screen offered violated `unique(provider_id, schedule_id)`. The
 * queue could not be cleared. The mirror case is worse: a nurse given only v4 reading as
 * compliant against a schedule the screen says is v5.
 *
 * ONE FRAGMENT, and `tests/feeSchedule.test.ts` holds the rule that no other module may
 * write its own. The tiebreak is `version DESC` because a higher version posted for the
 * same day is the correction of the lower one.
 */
export const IN_FORCE_SCHEDULE = `
  SELECT id, version, max_fee_pct, payment_terms, effective_from
    FROM fee_schedules
   WHERE effective_from <= (now() AT TIME ZONE 'America/Los_Angeles')::date
   ORDER BY effective_from DESC, version DESC
   LIMIT 1`;

/** The same thing as a CTE, for a query that needs it alongside its own. */
export const IN_FORCE_SCHEDULE_CTE = `in_force_schedule AS (${IN_FORCE_SCHEDULE})`;
