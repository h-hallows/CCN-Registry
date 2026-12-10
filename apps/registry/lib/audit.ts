/**
 * Write-through audit log. Spec § 3.8.
 *
 * Audit every read as well as every write. This data is health-adjacent information
 * about private individuals in a discretion-first market, and read logging is the thing
 * that lets the operator answer "who looked at this household" later. The table is
 * append-only at the database level (trg_audit_append_only).
 *
 * Retention is currently unbounded — set a policy once counsel answers the HIPAA
 * question (COUNSEL.md question 4).
 */
import { consoleDb } from '@/lib/consoleDb';
import { type Tx } from '@h-hallows/core/db';
import { AUDIT_ENTITIES, isAuditView, type AuditEntity, type AuditView } from '@h-hallows/core/domain';

export type AuditAction = 'read' | 'create' | 'update' | 'soft_delete';

export interface AuditContext {
  actor: string;
  ip?: string | null;
  userAgent?: string | null;
}

export interface AuditRecord extends AuditContext {
  action: AuditAction;
  /**
   * From the closed vocabulary in @h-hallows/core/domain, and nowhere else. The names
   * drifted when this was a string — `document` beside `documents`, `case` beside
   * `cases` — and a query for one silently missed the other. Migration 0021 holds the
   * same list as a CHECK, so an entity added here without a migration is caught twice.
   */
  entity: AuditEntity | AuditView;
  /**
   * The primary key of `entity`'s OWN table, or null.
   *
   * This is the part that was wrong. A read of a case's bench used to be recorded as
   * ('shortlist', caseId) — the entity naming one table and the id belonging to
   * another — so the pair was not a key into anything and "who looked at this
   * household" had no query. What was being looked at belongs in `diff`; the pair
   * names the subject.
   */
  entityId?: string | null;
  diff?: unknown;
}

/**
 * A view carries no id by design: it is a screen, not a record. Passing one would put a
 * uuid under an entity that has no table to look it up in, which is the shape of the
 * bug this vocabulary exists to stop — so it throws here rather than being written.
 */
function assertIdBelongs(record: AuditRecord): void {
  if (record.entityId == null) return;
  if (isAuditView(record.entity)) {
    throw new Error(
      `audit: '${record.entity}' is a view and cannot carry an id (${record.entityId}). `
      + 'Record it against the subject it is about instead.',
    );
  }
  if (!(record.entity in AUDIT_ENTITIES)) {
    throw new Error(`audit: '${record.entity}' is not a known entity`);
  }
}

/**
 * Record a write.
 *
 * `tx` is how a mutation writes its audit row inside its own transaction, so the log
 * cannot disagree with what happened: for the referral and the disclosure this is the
 * § 1812.5095 evidence, and a log that can be missing the entry for a write it describes
 * is the weak version of it. Reads pass no tx — see auditRead, which must never block a
 * read — but a write that matters should go in with the row it is about.
 */
export async function audit(record: AuditRecord, tx?: Tx): Promise<void> {
  assertIdBelongs(record);
  const run = tx ?? (await consoleDb());
  await run.query(
    `INSERT INTO audit_log (actor, action, entity, entity_id, diff, ip, user_agent)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      record.actor,
      record.action,
      record.entity,
      record.entityId ?? null,
      record.diff === undefined ? null : JSON.stringify(record.diff),
      record.ip ?? null,
      record.userAgent ?? null,
    ],
  );
}

/**
 * Audit a read. Called by every query-layer function that returns identifiable data.
 * Failures here are logged but never block the read — a broken audit sink must not take
 * the operator's tool down mid-shift. It is loud so it gets noticed.
 */
export async function auditRead(
  ctx: AuditContext,
  entity: AuditEntity | AuditView,
  entityId?: string | null,
  /** What was read, where the subject alone does not say it: `{ read: 'bench' }`. */
  diff?: unknown,
): Promise<void> {
  try {
    await audit({ ...ctx, action: 'read', entity, entityId, diff });
  } catch (err) {
    console.error('[audit] failed to record read', { entity, entityId }, err);
  }
}

/**
 * The rows `auditRead` writes, for many subjects, in one statement.
 *
 * NEVER FEWER ROWS — ONLY FEWER TRIPS, and that is the whole contract. Three screens
 * record a read per household because the § 3.8 posture is "who looked at this
 * household", and a single screen-level row would not answer it. Those loops are correct
 * and this does not thin them out.
 *
 * What it changes is the cost. `audit` is one `consoleDb().query`, which is a `withRole`
 * transaction — connect, BEGIN, SET LOCAL ROLE, two set_configs, the INSERT, COMMIT. Six
 * round trips per row. `leakage()` on /measure covers eight months of recorded hours, so
 * forty households was around two hundred and forty round trips, serialised, inside a
 * panel that is itself one of eight the page waits for.
 *
 * ONE DIFFERENCE, STATED RATHER THAN HIDDEN — and stated accurately, which took a
 * second pass. Each row used to be its own transaction, so a failure on the twentieth
 * left nineteen committed. A CHUNK of rows now shares one, so a failure inside a chunk
 * loses that chunk. It does NOT make the whole call atomic: at 25 to a statement, forty
 * ids are two transactions, and a failure on the second leaves the first twenty-five
 * committed. An earlier version of this comment claimed otherwise, which would have
 * been a worse mistake than the partial write it was describing — somebody reasoning
 * about the audit guarantee would have reasoned from it.
 *
 * The read is unaffected either way: `auditRead`'s rule is that a broken audit sink must
 * not take the operator's tool down mid-shift, and this keeps it.
 *
 * Chunked at 25 so a very wide screen is two statements rather than one enormous array
 * sharing a single `statement_timeout`. If all-or-nothing is ever genuinely wanted, the
 * chunks have to share a transaction, and that is a different function.
 *
 * `at` collapses from forty near-identical timestamps to one, which is the more accurate
 * description of a single screen read.
 */
export async function auditReads(
  ctx: AuditContext,
  entity: AuditEntity,
  entityIds: readonly (string | null | undefined)[],
  /** What was read, where the subject alone does not say it. */
  diff?: unknown,
): Promise<void> {
  const ids = [...new Set(entityIds.filter((id): id is string => Boolean(id)))];
  if (ids.length === 0) return;

  // The same validation `audit` applies per row, applied once: a view cannot carry an id,
  // and an unknown entity is a programming error rather than a logging failure.
  assertIdBelongs({ ...ctx, action: 'read', entity, entityId: ids[0]! });

  const CHUNK = 25;
  try {
    const { query } = await consoleDb();
    for (let i = 0; i < ids.length; i += CHUNK) {
      const batch = ids.slice(i, i + CHUNK);
      await query(
        `INSERT INTO audit_log (actor, action, entity, entity_id, diff, ip, user_agent)
         SELECT $1, 'read', $2, t.id, $3::jsonb, $4, $5
           FROM unnest($6::uuid[]) AS t(id)`,
        [
          ctx.actor,
          entity,
          diff === undefined ? null : JSON.stringify(diff),
          ctx.ip ?? null,
          ctx.userAgent ?? null,
          batch,
        ],
      );
    }
  } catch (err) {
    console.error('[audit] failed to record reads', { entity, n: ids.length }, err);
  }
}

/** Shallow field-level diff, so the log says what changed rather than only that it did. */
export function diffOf(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): Record<string, { from: unknown; to: unknown }> {
  const out: Record<string, { from: unknown; to: unknown }> = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const a = before[key];
    const b = after[key];
    if (JSON.stringify(a) !== JSON.stringify(b)) out[key] = { from: a, to: b };
  }
  return out;
}
