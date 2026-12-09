/**
 * One statement for the four nav counts, and the same four numbers.
 *
 * `queueCounts` exists for a pool reason — the signed-in layout wanted eleven of the
 * pool's sixteen connections and four of those were four separate transactions for four
 * integers — but the reason it is shaped the way it is, composing each module's own
 * exported predicate rather than restating them, is a correctness one. A combined query
 * with the four WHERE clauses written out again would be a second place "pending" is
 * decided, and the two would agree right up until somebody changed one.
 *
 * So this asserts the thing that would break if they ever drifted: the composed answer
 * and the four separate answers are the same, over a seed and then over a database that
 * has been changed underneath them.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '@h-hallows/core/db';
import { seededDb } from '@h-hallows/core/testing';
import { queueCounts } from '@/lib/queries/queues';
import { countPendingSubmissions } from '@/lib/queries/submissions';
import { countPendingRequests } from '@/lib/queries/bench';
import { countUnhandledInquiries } from '@/lib/queries/intake';
import { countUnhandledApplications } from '@/lib/queries/applications';

let db: DbHandle;

beforeAll(async () => { db = await seededDb(); });

/** The four, read one at a time, which is what the layout used to do. */
async function separately(): Promise<Record<string, number>> {
  return {
    pendingSubmissions: await countPendingSubmissions(),
    pendingRequests: await countPendingRequests(),
    unhandledInquiries: await countUnhandledInquiries(),
    unhandledApplications: await countUnhandledApplications(),
  };
}

describe('the composed counts agree with the separate ones', () => {
  it('over the seed', async () => {
    const [together, apart] = [await queueCounts(), await separately()];
    expect(together).toEqual(apart);
  });

  it('and over a database that has moved since', async () => {
    /*
     * The seed could make all four zero, and four zeros agreeing with four zeros proves
     * nothing. So each queue gets something in it first, and the counts have to be
     * non-zero before the comparison means anything.
     */
    const [prov] = await db.query<{ id: string }>(
      `SELECT id FROM providers WHERE deleted_at IS NULL ORDER BY created_at, id LIMIT 1`);

    await db.query(
      `INSERT INTO provider_applications (full_name, email, phone, type, areas, message)
       VALUES ('Queue Fixture', 'queue-fixture@example.com', '3105550100', 'companion',
               ARRAY['Brentwood'], 'A fixture application.')`);
    await db.query(
      `INSERT INTO inquiries (name, email, phone, care_type, area, urgency, message)
       VALUES ('Queue Fixture', 'queue-enquiry@example.com', '3105550101', 'companion',
               'Brentwood', 'routine', 'A fixture enquiry.')`);
    await db.query(
      `INSERT INTO credential_submissions (provider_id, type, identifier, state)
       VALUES ($1, 'cpr_bls', 'QUEUE-FIXTURE', 'submitted')`, [prov!.id]);

    const together = await queueCounts();
    const apart = await separately();

    // Non-vacuity: three of the four are now non-zero, so the equality below is about
    // agreement rather than about everything being empty.
    expect(together.unhandledApplications, 'the fixture application was not counted')
      .toBeGreaterThan(0);
    expect(together.unhandledInquiries, 'the fixture enquiry was not counted')
      .toBeGreaterThan(0);
    expect(together.pendingSubmissions, 'the fixture submission was not counted')
      .toBeGreaterThan(0);

    expect(together, 'the composed statement and the four separate ones disagree')
      .toEqual(apart);
  });

  it('each predicate has one definition, which is the point of the shape', async () => {
    /*
     * `queueCounts` must compose the exported constants rather than carry its own
     * copies. Asserted on the source, because what is being checked is where the
     * sentence lives: a combined query that restated `state = 'submitted'` would pass
     * every assertion above on the day it was written.
     */
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const src = readFileSync(
      join(import.meta.dirname, '..', 'lib/queries/queues.ts'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');

    for (const name of ['PENDING_SUBMISSIONS_COUNT', 'PENDING_REQUESTS_COUNT',
      'UNHANDLED_INQUIRIES_COUNT', 'UNHANDLED_APPLICATIONS_COUNT']) {
      expect(src, `${name} is not composed into the combined statement`)
        .toContain(`\${${name}}`);
    }
    expect(src, 'a predicate was restated here instead of imported')
      .not.toMatch(/handled_at IS NULL|state = 'submitted'|r\.status = 'pending'/);
  });
});
