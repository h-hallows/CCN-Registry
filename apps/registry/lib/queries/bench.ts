/**
 * The bench the household sees, and what comes back from it. Architecture spec § 3.1.
 *
 * This is the operator half of the client portal. Until it existed, `published_shortlists`
 * was written by nobody and `shortlist_requests` was read by nobody: the household portal
 * could show an empty bench forever, and a household that did ask about someone was
 * asking into a table no screen displayed.
 *
 * THE LOAD-BEARING RULE, same as the schema's: a request is a request. Nothing in this
 * file creates a referral. The one path that resolves a request into a referral is
 * `makeReferral`, which writes the § 1812.5095(f) disclosure in the same transaction and
 * then writes the request's `referral_id` back — see `fromRequestId` there.
 *
 * Publishing is the moment a provider reaches a client, so I12 is enforced here with the
 * same screen the match page runs, re-run inside the publishing transaction. A provider
 * whose Live Scan lapsed between the operator looking at the list and pressing the button
 * is refused by name.
 */
import { consoleDb, screeningAsMatcher } from '@/lib/consoleDb';
import { type Tx } from '@h-hallows/core/db';
import { audit, auditRead, type AuditContext } from '@/lib/audit';
import { insertTimeline, SKILLED_CARE_TYPES } from '@/lib/domain/referral';
import { screenCase } from './match';

export class BenchError extends Error {}

const SKILLED_SET: ReadonlySet<string> = new Set<string>(SKILLED_CARE_TYPES);

/**
 * Whether an error is a specific unique-index violation.
 *
 * Matched on the index name rather than only on SQLSTATE 23505, so a different
 * constraint firing is not quietly reported as this one — the drivers differ in what
 * they expose, and both put the name in the message.
 */
function isUniqueViolation(err: unknown, index: string): boolean {
  const code = (err as { code?: string })?.code;
  const message = err instanceof Error ? err.message : String(err);
  return (code === '23505' || /duplicate key/i.test(message)) && message.includes(index);
}

export interface BenchRequest {
  requestId: string;
  providerId: string;
  providerName: string;
  requestedAt: string;
  status: 'pending' | 'referred' | 'declined_by_household' | 'withdrawn';
  note: string | null;
  referralId: string | null;
  resolvedAt: string | null;
}

export interface BenchItem {
  providerId: string;
  providerName: string;
  type: string;
  position: number;
  /** Where the provider stands on the registry's own roster, right now. */
  providerStatus: string;
  requests: BenchRequest[];
}

export interface Bench {
  shortlistId: string;
  caseId: string;
  publishedAt: string;
  publishedBy: string;
  note: string | null;
  withdrawnAt: string | null;
  items: BenchItem[];
}

/** Every bench ever published for a case, newest first, live ones included. */
export async function benchesFor(ctx: AuditContext, caseId: string): Promise<Bench[]> {
  const { query } = await consoleDb();

  const benches = await query<{
    id: string; case_id: string; published_at: string; published_by: string;
    note: string | null; withdrawn_at: string | null;
  }>(
    `SELECT id, case_id, published_at::text, published_by, note, withdrawn_at::text
       FROM published_shortlists
      WHERE case_id = $1
      ORDER BY published_at DESC`,
    [caseId],
  );
  if (benches.length === 0) return [];

  const ids = benches.map((b) => b.id);

  const items = await query<{
    shortlist_id: string; provider_id: string; full_name: string; type: string;
    position: number; status: string;
  }>(
    `SELECT i.shortlist_id, i.provider_id, p.full_name, p.type::text AS type,
            i.position, p.status::text AS status
       FROM published_shortlist_items i
       JOIN providers p ON p.id = i.provider_id
      WHERE i.shortlist_id = ANY($1::uuid[])
      ORDER BY i.position`,
    [ids],
  );

  const requests = await query<{
    id: string; shortlist_id: string; provider_id: string; full_name: string;
    requested_at: string; status: string; note: string | null;
    referral_id: string | null; resolved_at: string | null;
  }>(
    `SELECT r.id, r.shortlist_id, r.provider_id, p.full_name, r.requested_at::text,
            r.status::text AS status, r.note, r.referral_id, r.resolved_at::text
       FROM shortlist_requests r
       JOIN providers p ON p.id = r.provider_id
      WHERE r.shortlist_id = ANY($1::uuid[])
      ORDER BY r.requested_at`,
    [ids],
  );

  await auditRead(ctx, 'case', caseId, { read: 'the published bench' });

  return benches.map((b) => ({
    shortlistId: b.id,
    caseId: b.case_id,
    publishedAt: b.published_at,
    publishedBy: b.published_by,
    note: b.note,
    withdrawnAt: b.withdrawn_at,
    items: items
      .filter((i) => i.shortlist_id === b.id)
      .map((i) => ({
        providerId: i.provider_id,
        providerName: i.full_name,
        type: i.type,
        position: i.position,
        providerStatus: i.status,
        requests: requests
          .filter((r) => r.shortlist_id === b.id && r.provider_id === i.provider_id)
          .map(asRequest),
      })),
  }));
}

function asRequest(r: {
  id: string; provider_id: string; full_name: string; requested_at: string;
  status: string; note: string | null; referral_id: string | null; resolved_at: string | null;
}): BenchRequest {
  return {
    requestId: r.id,
    providerId: r.provider_id,
    providerName: r.full_name,
    requestedAt: r.requested_at,
    status: r.status as BenchRequest['status'],
    note: r.note,
    referralId: r.referral_id,
    resolvedAt: r.resolved_at,
  };
}

export interface PublishBenchInput {
  caseId: string;
  /** In the order the household should see them. */
  providerIds: string[];
  /** What the operator is telling the household. The household reads this verbatim. */
  note?: string;
  now?: Date;
}

export interface PublishBenchResult {
  shortlistId: string;
  count: number;
  /** Benches withdrawn to make room for this one. */
  replaced: number;
}

/**
 * Put a bench in front of a household.
 *
 * Two guards, both inside the transaction:
 *
 *  1. The case must be referable. An ended case has no bench.
 *  2. Every provider must clear the identical screen the match page ran — eligibility,
 *     scope of practice, area, stated availability and the household's own exclusions.
 *     The failure names the provider and the reason, because the operator needs to know
 *     which one and why; the household never sees either (I12).
 *
 * Publishing a new bench withdraws the live one. One case shows one bench, otherwise the
 * household's own screen shows two lists and no way to tell which is current. Requests
 * already made survive it: their SELECT policy deliberately does not require a live
 * bench, so a household keeps seeing what it asked for.
 */
export async function publishBench(
  ctx: AuditContext,
  input: PublishBenchInput,
): Promise<PublishBenchResult> {
  const providerIds = [...new Set(input.providerIds)];
  if (providerIds.length === 0) {
    throw new BenchError('Choose at least one provider to put in front of the household.');
  }

  const handle = await consoleDb();
  const now = input.now ?? new Date();

  return handle.transaction(async (tx) => {
    const [kase] = await tx.query<{ status: string }>(
      `SELECT status::text AS status FROM cases WHERE id = $1 AND deleted_at IS NULL`,
      [input.caseId],
    );
    if (!kase) throw new BenchError('Case not found.');
    if (kase.status === 'ended') throw new BenchError('This engagement has ended.');

    /*
     * The identical screen, inside this transaction so a provider who lapsed between
     * the operator looking and the operator clicking is refused by name — and dropped
     * to `ccn_match` for the length of it, so the publish path cannot read marketing
     * consent either. A boundary that held on the read screen and not on the publish
     * screen would be a boundary on the half nobody acts from.
     */
    const screen = await screeningAsMatcher(tx, () => screenCase(tx, input.caseId, now));
    if (!screen) throw new BenchError('Case not found.');

    const eligible = new Map(screen.eligible.map((e) => [e.providerId, e] as const));
    const excluded = new Map(screen.excluded.map((e) => [e.providerId, e] as const));

    for (const id of providerIds) {
      if (eligible.has(id)) continue;
      const no = excluded.get(id);
      throw new BenchError(
        no
          ? `${no.fullName} cannot be put in front of this household: ${no.exclusion.detail}`
          : 'One of those providers is no longer on the roster. Re-run the match.',
      );
    }

    const withdrawn = await tx.query<{ id: string }>(
      `UPDATE published_shortlists
          SET withdrawn_at = now()
        WHERE case_id = $1 AND withdrawn_at IS NULL
        RETURNING id`,
      [input.caseId],
    );

    /*
     * `published_shortlists_one_live_per_case` (core 0019) is what actually holds one
     * case to one bench — the UPDATE above can only lock rows that exist, so two
     * publishes arriving together would both insert. Catching it here turns the raw
     * constraint name into something an operator can act on, which in practice means
     * "you pressed it twice".
     */
    let bench: { id: string } | undefined;
    try {
      [bench] = await tx.query<{ id: string }>(
        `INSERT INTO published_shortlists (case_id, published_by, note)
         VALUES ($1, $2, $3)
         RETURNING id`,
        [input.caseId, ctx.actor, input.note?.trim() || null],
      );
    } catch (err) {
      if (isUniqueViolation(err, 'published_shortlists_one_live_per_case')) {
        throw new BenchError(
          'A bench was published for this case a moment ago. Reload the screen to see it.',
        );
      }
      throw err;
    }
    if (!bench) throw new BenchError('Could not publish the bench.');

    /*
     * ONE STATEMENT, and the reason is lock-holding time rather than round trips.
     *
     * This ran one insert per provider inside the publish transaction — which also holds
     * the `cases` row, the `published_shortlists` UPDATE and the screen. `client.ts`'s
     * pool comment is explicit that a held connection is the saturation failure mode
     * here, and `published_shortlists_one_live_per_case` serialises this write, so the
     * critical section is the thing worth shortening. Five providers was five extra
     * round trips of it.
     *
     * `WITH ORDINALITY` reproduces `providerIds.entries()` exactly — same order,
     * duplicates included — and `position` stays 0-based. `trg_bench_eligible` is a
     * row-level trigger and fires once per row either way, so I12 is still checked per
     * provider; what changes is that a refusal names the statement rather than the
     * iteration, and the same handler catches it and the transaction rolls back whole.
     */
    await tx.query(
      `INSERT INTO published_shortlist_items (shortlist_id, provider_id, position)
       SELECT $1, p.id, p.ord - 1
         FROM unnest($2::uuid[]) WITH ORDINALITY AS p(id, ord)`,
      [bench.id, providerIds],
    );

    const names = providerIds.map((id) => eligible.get(id)?.fullName ?? id);
    await insertTimeline(tx, {
      caseId: input.caseId,
      type: 'shortlist',
      author: ctx.actor,
      body:
        `Bench published to the household: ${names.join(', ')}.`
        + (withdrawn.length > 0 ? ` The previous bench was withdrawn.` : '')
        + (input.note?.trim() ? ` Note sent: ${input.note.trim()}` : ''),
    });

    await audit({
      ...ctx,
      action: 'create',
      entity: 'published_shortlist',
      entityId: bench.id,
      diff: {
        caseId: input.caseId,
        providerIds,
        note: input.note?.trim() || null,
        replacedShortlistIds: withdrawn.map((w) => w.id),
      },
    }, tx);

    return { shortlistId: bench.id, count: providerIds.length, replaced: withdrawn.length };
  });
}

/**
 * Take a bench back. The household stops seeing it, and with it stops seeing the
 * providers on it — `providers_household_select` is scoped to a live bench or a current
 * engagement, which is the point. Requests already made are unaffected.
 */
export async function withdrawBench(
  ctx: AuditContext,
  shortlistId: string,
  reason: string,
): Promise<void> {
  if (!reason.trim()) throw new BenchError('Record why the bench was withdrawn.');

  const handle = await consoleDb();
  await handle.transaction(async (tx) => {
    const [bench] = await tx.query<{ case_id: string; withdrawn_at: string | null }>(
      `SELECT case_id, withdrawn_at::text FROM published_shortlists WHERE id = $1`,
      [shortlistId],
    );
    if (!bench) throw new BenchError('That bench does not exist.');
    if (bench.withdrawn_at) throw new BenchError('That bench is already withdrawn.');

    await tx.query(
      `UPDATE published_shortlists SET withdrawn_at = now() WHERE id = $1`,
      [shortlistId],
    );

    await insertTimeline(tx, {
      caseId: bench.case_id,
      type: 'shortlist',
      author: ctx.actor,
      body: `Bench withdrawn from the household. ${reason.trim()}`,
    });

    await audit({
      ...ctx,
      action: 'update',
      entity: 'published_shortlist',
      entityId: shortlistId,
      diff: { withdrawnAt: { from: null, to: 'now' }, reason: reason.trim() },
    }, tx);
  });
}

export interface PendingRequest extends BenchRequest {
  caseId: string;
  shortlistId: string;
  householdName: string;
  /** The decision-maker, so the disclosure form is addressed to the right person. */
  dmName: string;
  care: string;
  crArea: string;
  /** True when this provider has already been referred on this case. */
  alreadyReferred: boolean;
  /**
   * I11: a skilled case cannot be referred without an ordering physician. Reported here
   * so the queue says so before the operator fills the form in, rather than after.
   */
  physicianMissing: boolean;
}

/**
 * Everything a household has asked about and nobody has answered, oldest first.
 *
 * Oldest first on purpose: this is a queue with a person at the other end of it, and the
 * § 1812.533(b)(5) response measure is about how long they waited.
 */
export async function pendingRequests(ctx: AuditContext): Promise<PendingRequest[]> {
  const { query } = await consoleDb();

  const rows = await query<{
    id: string; shortlist_id: string; case_id: string; provider_id: string;
    full_name: string; requested_at: string; note: string | null;
    display_name: string; dm_name: string; care: string; cr_area: string;
    already_referred: boolean; physician_name: string | null;
  }>(
    `SELECT r.id, r.shortlist_id, s.case_id, r.provider_id, p.full_name,
            r.requested_at::text, r.note,
            h.display_name, h.dm_name, c.care::text AS care, h.cr_area,
            h.physician_name,
            EXISTS (
              SELECT 1 FROM referrals rf
               WHERE rf.case_id = s.case_id AND rf.provider_id = r.provider_id
            ) AS already_referred
       FROM shortlist_requests r
       JOIN published_shortlists s ON s.id = r.shortlist_id
       JOIN cases c ON c.id = s.case_id
       JOIN households h ON h.id = c.household_id
       JOIN providers p ON p.id = r.provider_id
      WHERE r.status = 'pending'
        AND c.deleted_at IS NULL
        AND c.status <> 'ended'
      ORDER BY r.requested_at`,
  );

  await auditRead(ctx, 'shortlist_request');

  return rows.map((r) => ({
    requestId: r.id,
    shortlistId: r.shortlist_id,
    caseId: r.case_id,
    providerId: r.provider_id,
    providerName: r.full_name,
    requestedAt: r.requested_at,
    status: 'pending' as const,
    note: r.note,
    referralId: null,
    resolvedAt: null,
    householdName: r.display_name,
    dmName: r.dm_name,
    care: r.care,
    crArea: r.cr_area,
    alreadyReferred: r.already_referred,
    physicianMissing: SKILLED_SET.has(r.care) && !r.physician_name?.trim(),
  }));
}

/**
 * Households waiting for a call about somebody on their bench, as a scalar SELECT.
 *
 * One definition, two callers: this file's own count and `queueCounts`, which composes
 * the four nav counts into one statement. The joins are the predicate — a request on a
 * deleted or ended case is not somebody waiting — so they cannot be restated elsewhere.
 */
export const PENDING_REQUESTS_COUNT =
  `SELECT count(*)::text
     FROM shortlist_requests r
     JOIN published_shortlists s ON s.id = r.shortlist_id
     JOIN cases c ON c.id = s.case_id
    WHERE r.status = 'pending' AND c.deleted_at IS NULL AND c.status <> 'ended'`;

export async function countPendingRequests(): Promise<number> {
  const { query } = await consoleDb();
  const [row] = await query<{ n: string }>(`SELECT (${PENDING_REQUESTS_COUNT}) AS n`);
  return Number(row?.n ?? 0);
}

/**
 * Close a request that is not becoming a referral.
 *
 * Neither outcome is the registry's decision about the provider. `declined_by_household`
 * records what the household said; `withdrawn` records that it is not going ahead. The
 * only way a request reaches `referred` is through `makeReferral`, and the CHECK
 * constraint on the table refuses that status without a referral id, so this function
 * cannot reach it even by accident.
 */
export async function resolveRequest(
  ctx: AuditContext,
  requestId: string,
  outcome: 'declined_by_household' | 'withdrawn',
  note: string,
): Promise<void> {
  if (!note.trim()) throw new BenchError('Record what was said.');

  const handle = await consoleDb();
  await handle.transaction(async (tx) => {
    const [req] = await tx.query<{
      status: string; case_id: string; provider_id: string; full_name: string;
    }>(
      `SELECT r.status::text AS status, s.case_id, r.provider_id, p.full_name
         FROM shortlist_requests r
         JOIN published_shortlists s ON s.id = r.shortlist_id
         JOIN providers p ON p.id = r.provider_id
        WHERE r.id = $1`,
      [requestId],
    );
    if (!req) throw new BenchError('That request does not exist.');
    if (req.status !== 'pending') {
      throw new BenchError(`That request is already ${req.status.replace(/_/g, ' ')}.`);
    }

    await tx.query(
      `UPDATE shortlist_requests
          SET status = $2::shortlist_request_status, resolved_at = now(), note = $3
        WHERE id = $1 AND status = 'pending'`,
      [requestId, outcome, note.trim()],
    );

    await insertTimeline(tx, {
      caseId: req.case_id,
      type: 'note',
      author: ctx.actor,
      providerId: req.provider_id,
      body:
        outcome === 'declined_by_household'
          ? `The household decided against ${req.full_name}. ${note.trim()}`
          : `The request about ${req.full_name} is not going ahead. ${note.trim()}`,
    });

    await audit({
      ...ctx,
      action: 'update',
      entity: 'shortlist_request',
      entityId: requestId,
      diff: { status: { from: 'pending', to: outcome }, note: note.trim() },
    }, tx);
  });
}

export interface FeedbackEntry {
  id: string;
  at: string;
  providerName: string;
  referralId: string;
  referralServiceRating: number | null;
  wouldReferAgain: boolean | null;
  notes: string | null;
}

/**
 * What the household said about the referral service, per § 1812.533(b)(5)(B).
 *
 * I7 and § 687.2(e): this informs future referral decisions and nothing else. There is
 * no action to take on a row here and no screen that offers one — no response field, no
 * rating shown against a provider's record, nothing that reaches the provider at all.
 * The rating is of the registry's referral, not of the person referred.
 */
export async function feedbackForCase(
  ctx: AuditContext,
  caseId: string,
): Promise<FeedbackEntry[]> {
  const { query } = await consoleDb();
  const rows = await query<{
    id: string; at: string; full_name: string; referral_id: string;
    referral_service_rating: number | null; would_refer_again: boolean | null;
    notes: string | null;
  }>(
    `SELECT f.id, f.at::text, p.full_name, f.referral_id,
            f.referral_service_rating, f.would_refer_again, f.notes
       FROM referral_feedback f
       JOIN referrals r ON r.id = f.referral_id
       JOIN providers p ON p.id = r.provider_id
      WHERE r.case_id = $1
      ORDER BY f.at DESC`,
    [caseId],
  );

  if (rows.length > 0) await auditRead(ctx, 'case', caseId, { read: 'referral feedback' });

  return rows.map((r) => ({
    id: r.id,
    at: r.at,
    providerName: r.full_name,
    referralId: r.referral_id,
    referralServiceRating: r.referral_service_rating === null
      ? null : Number(r.referral_service_rating),
    wouldReferAgain: r.would_refer_again,
    notes: r.notes,
  }));
}
