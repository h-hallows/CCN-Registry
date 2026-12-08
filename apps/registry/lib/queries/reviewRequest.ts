/**
 * The review request, read and written — work order 04 T58.
 *
 * EVERY RULE HERE IS ALREADY IN THE DATABASE. Migration 0058 refuses an early request,
 * a second one inside six months, an override with no reason and a reason on a request
 * that was not overridden. This module exists so the screen can say WHY before an
 * operator presses something, and so the message they read is the argument rather than
 * a constraint name. `reviewRequestVerdict` in core is the shared pre-check, and
 * `tests/reviewRequest.test.ts` there asserts it agrees with the trigger on each
 * boundary.
 */
import { consoleDb } from '@/lib/consoleDb';
import { audit, auditRead, type AuditContext } from '@/lib/audit';
import {
  REVIEW_REQUEST_CLAIM_ID, reviewRequestVerdict, type ReviewRequestVerdict,
} from '@h-hallows/core/domain';
import { claim } from '@h-hallows/core/claims';

export interface ReviewRequestState {
  verdict: ReviewRequestVerdict;
  /** The default recipient: the household contact, who is not the care recipient. */
  contactName: string;
  contactEmail: string | null;
  /** Every request made on this case, newest first. The table refuses deletes. */
  history: { requestedAt: string; recipientName: string; recipientEmail: string;
    recipientKind: string; overrideReason: string | null; requestedBy: string }[];
  /** The exact words that will go out, from the register. */
  templateText: string;
}

export async function reviewRequestState(
  ctx: AuditContext, caseId: string,
): Promise<ReviewRequestState> {
  const { query } = await consoleDb();

  const [facts] = await query<{
    status: string; first_referral_at: string | null;
    dm_name: string; dm_email: string | null; household_id: string;
  }>(
    `SELECT c.status::text AS status,
            (SELECT min(r.referred_at) FROM referrals r WHERE r.case_id = c.id)
              AS first_referral_at,
            h.dm_name, h.dm_email, h.id AS household_id
       FROM cases c JOIN households h ON h.id = c.household_id
      WHERE c.id = $1`,
    [caseId],
  );
  if (!facts) throw new Error('No such case.');

  const history = await query<{
    requested_at: string; recipient_name: string; recipient_email: string;
    recipient_kind: string; override_reason: string | null; requested_by: string;
  }>(
    `SELECT requested_at::text, recipient_name, recipient_email, recipient_kind,
            override_reason, requested_by
       FROM review_requests WHERE case_id = $1 ORDER BY requested_at DESC`,
    [caseId],
  );

  await auditRead(ctx, 'review_request', null, { read: 'the review request state' });

  return {
    verdict: reviewRequestVerdict({
      firstReferralAt: facts.first_referral_at ? new Date(facts.first_referral_at) : null,
      caseStatus: facts.status,
      lastRequestedAt: history[0] ? new Date(history[0].requested_at) : null,
      recipientKind: 'household_contact',
    }),
    contactName: facts.dm_name,
    contactEmail: facts.dm_email,
    history: history.map((r) => ({
      requestedAt: r.requested_at,
      recipientName: r.recipient_name,
      recipientEmail: r.recipient_email,
      recipientKind: r.recipient_kind,
      overrideReason: r.override_reason,
      requestedBy: r.requested_by,
    })),
    templateText: claim(REVIEW_REQUEST_CLAIM_ID)?.text ?? '',
  };
}

export interface RecordReviewRequest {
  caseId: string;
  recipientName: string;
  recipientEmail: string;
  overrideReason?: string | null;
}

/**
 * Record that a request went out.
 *
 * `recipient_kind` is DERIVED and never taken from the form, which is the same decision
 * the enquiry form's disclosure branch got: a caller-supplied "this is the household
 * contact" is a caller's characterisation of the question the column exists to answer.
 * The address is compared with the household's own, and anything else is an override
 * whether or not whoever typed it meant one.
 */
export async function recordReviewRequest(
  ctx: AuditContext, input: RecordReviewRequest,
): Promise<void> {
  const { query } = await consoleDb();

  const [household] = await query<{ dm_email: string | null }>(
    `SELECT h.dm_email FROM cases c JOIN households h ON h.id = c.household_id
      WHERE c.id = $1`,
    [input.caseId],
  );
  const same = (a: string | null | undefined, b: string | null | undefined) =>
    Boolean(a && b && a.trim().toLowerCase() === b.trim().toLowerCase());
  const kind = same(household?.dm_email, input.recipientEmail)
    ? 'household_contact' : 'other';

  /*
   * The reason is dropped when the recipient IS the household contact, rather than
   * passed through and refused. The CHECK forbids both together and the operator typing
   * one into a form they then corrected should not be told off for it — the column
   * answers "was this overridden", and it was not.
   */
  const reason = kind === 'other' ? (input.overrideReason?.trim() || null) : null;

  const [row] = await query<{ id: string }>(
    `INSERT INTO review_requests
       (case_id, requested_by, recipient_kind, recipient_name, recipient_email,
        override_reason, template_claim_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id`,
    [
      input.caseId, ctx.actor, kind, input.recipientName.trim(),
      input.recipientEmail.trim(), reason, REVIEW_REQUEST_CLAIM_ID,
    ],
  );

  await audit({
    ...ctx,
    action: 'create',
    entity: 'review_request',
    entityId: row!.id,
    /*
     * The address is in the diff because it is the fact the row exists to hold, and the
     * audit log is already the place where who-was-told-what lives. The template id and
     * not its text: the words are in the register.
     */
    diff: { recipientKind: kind, recipientEmail: input.recipientEmail.trim(),
      template: REVIEW_REQUEST_CLAIM_ID },
  });
}
