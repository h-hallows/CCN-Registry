/**
 * Batching the per-household audit writes must change the number of TRIPS, never the
 * number of ROWS.
 *
 * Three screens record a read per household rather than one screen-level read, and the
 * comments beside them say why: the § 3.8 posture is "who looked at this household", and
 * a single row for the screen does not answer it. `leakage()` covers eight months of
 * recorded hours, so on forty households that was forty `withRole` transactions — six
 * round trips each, serialised, inside one of eight panels `/measure` waits for.
 *
 * `auditReads` sends them as one statement per 25 ids. This file is the proof that the
 * trail is identical, because "we made the audit log cheaper" is the sentence that
 * precedes an audit log with holes in it.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '@h-hallows/core/db';
import { seededDb } from '@h-hallows/core/testing';
import { auditRead, auditReads } from '@/lib/audit';

const CTX = { actor: 'batching@ccn.test', ip: '203.0.113.9', userAgent: 'vitest' };

let db: DbHandle;
let households: string[];

async function rowsFor(actor: string): Promise<{
  entity_id: string; actor: string; action: string; entity: string;
  diff: unknown; ip: string | null; user_agent: string | null;
}[]> {
  return db.query(
    `SELECT entity_id::text AS entity_id, actor, action, entity, diff,
            ip::text AS ip, user_agent
       FROM audit_log WHERE actor = $1 ORDER BY entity_id`,
    [actor],
  );
}

beforeAll(async () => {
  db = await seededDb();
  const rows = await db.query<{ id: string }>(
    `SELECT id::text AS id FROM households WHERE deleted_at IS NULL
      ORDER BY created_at, id LIMIT 4`);
  expect(rows.length, 'fewer than four households in the seed').toBe(4);
  households = rows.map((r) => r.id);
});

describe('auditReads writes what the loop wrote', () => {
  it('one row per subject, with every field the same', async () => {
    const loopActor = 'batching-loop@ccn.test';
    const batchActor = 'batching-batch@ccn.test';
    const diff = { read: 'the § 8 leakage series' };

    // The old shape, kept here as the thing being compared against rather than as a
    // description of it: if `auditRead` changes, this comparison changes with it.
    for (const id of households) {
      await auditRead({ ...CTX, actor: loopActor }, 'household', id, diff);
    }
    await auditReads({ ...CTX, actor: batchActor }, 'household', households, diff);

    const loop = await rowsFor(loopActor);
    const batch = await rowsFor(batchActor);

    expect(loop.length, 'the loop wrote nothing, so this proves nothing').toBe(4);
    expect(batch.length, 'the batch wrote a different number of rows').toBe(loop.length);

    // Field by field, ignoring `actor` (which is how they are told apart) and `at`
    // (which collapses to one instant, and that is the point).
    for (let i = 0; i < loop.length; i += 1) {
      expect(batch[i]!.entity_id).toBe(loop[i]!.entity_id);
      expect(batch[i]!.action).toBe(loop[i]!.action);
      expect(batch[i]!.entity).toBe(loop[i]!.entity);
      expect(batch[i]!.ip).toBe(loop[i]!.ip);
      expect(batch[i]!.user_agent).toBe(loop[i]!.user_agent);
      expect(JSON.stringify(batch[i]!.diff)).toBe(JSON.stringify(loop[i]!.diff));
    }
  });

  it('de-duplicates subjects, as the Set in every call site did', async () => {
    const actor = 'batching-dupes@ccn.test';
    const withDupes = [...households, ...households, households[0]!];
    await auditReads({ ...CTX, actor }, 'household', withDupes);
    expect((await rowsFor(actor)).length, 'a household was audited twice for one read')
      .toBe(4);
  });

  it('drops nothing and writes nothing when there is nothing to write', async () => {
    const actor = 'batching-empty@ccn.test';
    await auditReads({ ...CTX, actor }, 'household', []);
    await auditReads({ ...CTX, actor }, 'household', [null, undefined]);
    expect((await rowsFor(actor)).length).toBe(0);
  });

  it('writes every row when there are more than one statement holds', async () => {
    /*
     * The chunk boundary, which is the one place a batching bug hides: 25 per statement,
     * so 4 households repeated into 60 ids must still produce 4 rows, and a longer list
     * of DISTINCT ids must produce all of them. Synthetic uuids are used for the second
     * half because the seed has four households and the boundary is at 25 — and
     * `audit_log.entity_id` carries no foreign key, deliberately, because the log
     * outlives the row it names.
     */
    const actor = 'batching-chunks@ccn.test';
    const many = Array.from({ length: 60 }, (_, i) =>
      `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    await auditReads({ ...CTX, actor }, 'household', many);
    expect((await rowsFor(actor)).length, 'rows were lost at a chunk boundary').toBe(60);
  });

  it('refuses a view the same way a single write does', async () => {
    /*
     * `assertIdBelongs` forbids an id on a view entity — "record it against the subject
     * it is about instead" — and batching must not become the way round that. It throws
     * rather than logging, because it is a programming error and not a sink failure.
     */
    await expect(
      auditReads({ ...CTX, actor: 'batching-view@ccn.test' },
        'today' as never, [households[0]!]),
    ).rejects.toThrow(/view|cannot carry an id/i);
  });
});
