/**
 * The posted fee schedule. Civil Code § 1812.527.
 *
 * The provider portal read `fee_schedules` and `fee_schedule_deliveries`; nothing
 * anywhere wrote either, so neither of the statute's two obligations — post a
 * schedule, give it to a nurse before the interview — could be met by the software,
 * and /pro/fee-schedule was permanently empty for every RN and LVN on the roster.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '@h-hallows/core/db';
import { seededDb, TEST_CTX } from '@h-hallows/core/testing';
import { addDays, civilLA, formatISODate } from '@h-hallows/core/domain';
import {
  earliestEffectiveFrom, EMBARGO_DAYS, feeScheduleHistory, FeeScheduleError,
  nurseDeliveries, postFeeSchedule, recordFeeScheduleDelivery,
} from '@/lib/queries/feeSchedule';

let db: DbHandle;

beforeAll(async () => { db = await seededDb(); });

async function one<T>(sql: string, params: unknown[] = []): Promise<T> {
  const [row] = await db.query<T>(sql, params);
  if (!row) throw new Error(`fixture query returned no rows: ${sql}`);
  return row;
}

const BODY =
  'The registry charges a single fee covering all charges, invoiced monthly in '
  + 'arrears. The provider sets their own hourly rate and is paid by the household.';

const inDays = (n: number) => formatISODate(addDays(civilLA(new Date()), n));

describe('posting one', () => {
  it('records it, numbers it, and counts the notice', async () => {
    const result = await postFeeSchedule(TEST_CTX, {
      maxFeePct: 18,
      paymentTerms: 'Net 15',
      body: BODY,
      effectiveFrom: inDays(10),
    });

    const history = await feeScheduleHistory(TEST_CTX);
    const mine = history.find((s) => s.id === result.id);
    expect(mine!.version).toBe(result.version);
    expect(mine!.maxFeePct).toBe('18.00');
    expect(mine!.upcoming).toBe(true);
    expect(mine!.inForce).toBe(false);

    const log = await one<{ diff: unknown }>(
      `SELECT diff FROM audit_log WHERE entity = 'fee_schedule' AND entity_id = $1`,
      [result.id]);
    // The gap is what the statute is about, so it is written down rather than derived.
    expect(JSON.stringify(log.diff)).toContain('"noticeDays":10');
  });

  it('refuses less than seven days, with the earliest date that would work', async () => {
    /*
     * The database refuses it too — `fee_schedule_seven_day_embargo` — and that is
     * what makes the rule real. What this adds is a message naming the date, because
     * a CHECK violation on a compliance screen says something went wrong and not what.
     */
    await expect(postFeeSchedule(TEST_CTX, {
      maxFeePct: 18, paymentTerms: 'Net 15', body: BODY, effectiveFrom: inDays(3),
    })).rejects.toThrow(new RegExp(earliestEffectiveFrom()));

    // And the constraint catches it if this function ever stops.
    await expect(db.query(
      `INSERT INTO fee_schedules (version, max_fee_pct, payment_terms, body,
                                  posted_at, effective_from)
       VALUES (9100, 18, 'Net 15', $1, now(), (now() + interval '3 days')::date)`,
      [BODY],
    )).rejects.toThrow(/seven_day_embargo|violates check/i);
  });

  it('accepts exactly seven days, which is what the statute asks for', async () => {
    const result = await postFeeSchedule(TEST_CTX, {
      maxFeePct: 20, paymentTerms: 'Net 30', body: BODY,
      effectiveFrom: inDays(EMBARGO_DAYS),
    });
    expect(result.version).toBeGreaterThan(0);
  });

  it('refuses a fee that is not a percentage, and a body that is a fragment', async () => {
    const base = {
      maxFeePct: 18, paymentTerms: 'Net 15', body: BODY, effectiveFrom: inDays(10),
    };
    await expect(postFeeSchedule(TEST_CTX, { ...base, maxFeePct: 0 }))
      .rejects.toThrow(FeeScheduleError);
    await expect(postFeeSchedule(TEST_CTX, { ...base, maxFeePct: 140 }))
      .rejects.toThrow(FeeScheduleError);
    await expect(postFeeSchedule(TEST_CTX, { ...base, body: 'See attached.' }))
      .rejects.toThrow(FeeScheduleError);
  });

  it('never edits a version — it supersedes it', async () => {
    const posted = await postFeeSchedule(TEST_CTX, {
      maxFeePct: 15, paymentTerms: 'Net 15', body: BODY, effectiveFrom: inDays(8),
    });
    await expect(db.query(
      `UPDATE fee_schedules SET max_fee_pct = 40 WHERE id = $1`, [posted.id],
    )).rejects.toThrow();
  });
});

describe('who has been given it', () => {
  async function aNurse(): Promise<{ id: string; full_name: string }> {
    return one<{ id: string; full_name: string }>(
      `SELECT id, full_name FROM providers
        WHERE type IN ('RN','LVN') AND deleted_at IS NULL ORDER BY id LIMIT 1`);
  }

  it('lists every nurse and whether they have the version in force', async () => {
    const rows = await nurseDeliveries(TEST_CTX);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(['RN', 'LVN']).toContain(row.type);
  });

  it('records a delivery, and says whether it was before the interview', async () => {
    const nurse = await aNurse();
    const schedule = await postFeeSchedule(TEST_CTX, {
      maxFeePct: 18, paymentTerms: 'Net 15', body: BODY, effectiveFrom: inDays(9),
    });

    await recordFeeScheduleDelivery(TEST_CTX, {
      providerId: nurse.id,
      scheduleId: schedule.id,
      deliveredOn: formatISODate(civilLA(new Date())),
      beforeInterview: true,
    });

    const row = await one<{ before_interview: boolean; delivered_by: string }>(
      `SELECT before_interview, delivered_by FROM fee_schedule_deliveries
        WHERE provider_id = $1 AND schedule_id = $2`, [nurse.id, schedule.id]);
    expect(row.before_interview).toBe(true);
    expect(row.delivered_by).toBe(TEST_CTX.actor);
  });

  it('records one that was NOT before the interview, rather than refusing it', async () => {
    /*
     * A form that only accepts the compliant answer produces a clean record of
     * something that did not happen. § 1812.527 says before the interview; a delivery
     * recorded as after is the evidence of a gap, and worth having.
     */
    const nurse = await aNurse();
    const schedule = await postFeeSchedule(TEST_CTX, {
      maxFeePct: 18, paymentTerms: 'Net 15', body: BODY, effectiveFrom: inDays(11),
    });

    await recordFeeScheduleDelivery(TEST_CTX, {
      providerId: nurse.id, scheduleId: schedule.id,
      deliveredOn: formatISODate(civilLA(new Date())), beforeInterview: false,
    });

    const row = await one<{ before_interview: boolean }>(
      `SELECT before_interview FROM fee_schedule_deliveries
        WHERE provider_id = $1 AND schedule_id = $2`, [nurse.id, schedule.id]);
    expect(row.before_interview).toBe(false);
  });

  it('refuses a second record of the same version to the same nurse', async () => {
    const nurse = await aNurse();
    const schedule = await postFeeSchedule(TEST_CTX, {
      maxFeePct: 18, paymentTerms: 'Net 15', body: BODY, effectiveFrom: inDays(12),
    });
    const args = {
      providerId: nurse.id, scheduleId: schedule.id,
      deliveredOn: formatISODate(civilLA(new Date())), beforeInterview: true,
    };
    await recordFeeScheduleDelivery(TEST_CTX, args);
    await expect(recordFeeScheduleDelivery(TEST_CTX, args))
      .rejects.toThrow(/already recorded/);
  });

  it('refuses somebody the statute does not cover', async () => {
    const other = await one<{ id: string; type: string }>(
      `SELECT id, type::text AS type FROM providers
        WHERE type NOT IN ('RN','LVN') AND deleted_at IS NULL ORDER BY id LIMIT 1`);
    const schedule = await postFeeSchedule(TEST_CTX, {
      maxFeePct: 18, paymentTerms: 'Net 15', body: BODY, effectiveFrom: inDays(13),
    });

    await expect(recordFeeScheduleDelivery(TEST_CTX, {
      providerId: other.id, scheduleId: schedule.id,
      deliveredOn: formatISODate(civilLA(new Date())), beforeInterview: true,
    })).rejects.toThrow(/covers nurses/);
  });
});

describe('two schedules effective the same day', () => {
  /*
   * FOUND BY REVIEW. `fee_schedules.version` is UNIQUE and `effective_from` is NOT, and
   * the documented workflow produces the tie: a schedule is never edited, it is "posted
   * and superseded", and the only database check is the seven-day embargo. So v4 and v5
   * both effective 1 December — v5 the corrected re-post — is ordinary.
   *
   * Three definitions of "in force" then disagreed. `nurseDeliveries` ordered by
   * `effective_from DESC` with NO tiebreak; `feeScheduleHistory` called every row of the
   * tie in force; `statutoryFacts` was the only correct one. The screen named v5 and
   * `missing_current` was computed against v4, so a nurse given v5 rendered in critical
   * red as not having the current schedule — and the "record delivery" the screen offered
   * violated `unique(provider_id, schedule_id)`, so the queue could not be cleared.
   */
  let lower = 0;
  let higher = 0;
  let higherId = '';

  beforeAll(async () => {
    /*
     * TIME IS STOOD DOWN FOR THE FIXTURE, and the two failed attempts before this are
     * the reason, both of them the schema being right:
     *
     *   - `postFeeSchedule` cannot produce a schedule that is IN FORCE. § 1812.527 is
     *     seven days of notice, so the earliest effective date it accepts is
     *     today + EMBARGO_DAYS.
     *   - Posting two and bringing them forward is refused: "a posted fee schedule is
     *     immutable; post a new version with its own notice period" (core 0035).
     *   - And a backdated `posted_at` does not help either, because 0035's guard assigns
     *     `NEW.posted_at := now()` on INSERT and never accepts the caller's — which is
     *     the entire point of that migration.
     *
     * So the only way to have a schedule in force is for a week to pass. The guard is
     * disabled for the two inserts, exactly as `partners.test.ts` stands down the
     * one-sender triggers to model a state written from outside this console. What is
     * under test is the READ: which of two schedules effective the same day is in force.
     */
    const highest = await one<{ max: number }>(
      `SELECT coalesce(max(version), 0)::int AS max FROM fee_schedules`);
    lower = Number(highest.max) + 1;
    higher = lower + 1;
    const insert = async (version: number, pct: number) => {
      const [row] = await db.query<{ id: string }>(
        `INSERT INTO fee_schedules
           (version, max_fee_pct, payment_terms, body, posted_at, effective_from)
         VALUES ($1::int, $2, $3, $4, now() - interval '30 days',
                 (now() AT TIME ZONE 'America/Los_Angeles')::date)
         RETURNING id`,
        [version, pct, 'Net 15', BODY]);
      return row!.id;
    };

    await db.query(`ALTER TABLE fee_schedules DISABLE TRIGGER trg_fee_schedule_guard`);
    try {
      await insert(lower, 17);
      higherId = await insert(higher, 19);
    } finally {
      await db.query(`ALTER TABLE fee_schedules ENABLE TRIGGER trg_fee_schedule_guard`);
    }
  });

  it('puts exactly one of them in force, and it is the higher version', async () => {
    const history = await feeScheduleHistory(TEST_CTX);
    const live = history.filter((s) => s.inForce);
    expect(live.map((s) => s.version), 'one schedule is in force, not every row of a tie')
      .toEqual([higher]);
  });

  it('and the delivery queue agrees with the screen about which one that is', async () => {
    /*
     * The assertion that was impossible before: a nurse given the higher version must not
     * read as missing the current schedule. Under the untied ORDER BY this depended on
     * the plan, and when it resolved to the lower version the queue could not be cleared
     * at all — the form submitted the id the screen named and the unique index refused it.
     */
    const [nurse] = await db.query<{ id: string }>(
      `SELECT id FROM providers
        WHERE type IN ('RN','LVN') AND deleted_at IS NULL AND status = 'active'
        ORDER BY created_at, id LIMIT 1`);
    await recordFeeScheduleDelivery(TEST_CTX, {
      providerId: nurse!.id, scheduleId: higherId, deliveredOn: inDays(0),
      beforeInterview: true,
    });

    const rows = await nurseDeliveries(TEST_CTX);
    const mine = rows.find((r) => r.providerId === nurse!.id);
    expect(mine, 'the nurse must be on the delivery screen').toBeTruthy();
    expect(mine!.missingCurrent,
      'given the schedule the screen calls current, the nurse is not missing it')
      .toBe(false);
    expect(mine!.deliveredVersion).toBe(higher);
  });

  it('and so does the § 1812.533(b)(1) ceiling the fee is checked against', async () => {
    const { postedFeeMaximum } = await import('@/lib/queries/statutoryFacts');
    const live = await postedFeeMaximum();
    expect(live!.version, 'three modules, one definition').toBe(higher);
  });
});
