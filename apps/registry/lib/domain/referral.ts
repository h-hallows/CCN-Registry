/**
 * The referral transaction. Spec § 4.6.
 *
 * I3: no code path creates a referral row without an explicit operator action that also
 * writes a disclosure row in the same transaction. The `referrals.disclosure_id` FK is
 * NOT NULL, so the database refuses the half-done state even if this function is
 * bypassed — but this is the only sanctioned way in.
 *
 * There is no skip path and no "record later" option. `spokenDisclosureGiven` must be
 * explicitly true: the operator confirms, in an un-prechecked box, that the spoken
 * disclosure was given, and names the person it was given to.
 *
 * Counsel question 1 (COUNSEL.md) is open, so `method` permits only a live human
 * channel. If counsel later allows a recorded or interactive voice disclosure, that is a
 * schema change plus a review, not a config flag.
 */
import { consoleDb } from '@/lib/consoleDb';
import type { Tx } from '@h-hallows/core/db';
import { audit, type AuditContext } from '@/lib/audit';
import { emit } from '@/lib/metrics';
import { asISODate, civilLA, eligibility, formatISODate, writtenStatementDueOn } from '@h-hallows/core/domain';
import {
  ASSIGNMENT_LOG_INSERT, STATUTORY_VERSIONS, assignmentBlockedReason, assignmentMissing,
  chapter7Applies, feeBasisOf, hasTextToDeliver,
} from '@h-hallows/core/domain';
import type { AssignmentFacts, CredentialLike } from '@h-hallows/core/domain';
import type { ProviderType } from '@h-hallows/core/schema';

/**
 * Which care types are private duty nursing under Civil Code § 1812.524. Defined in
 * @h-hallows/core because the front door has to apply the same test — an intake form that
 * disagrees about what counts as skilled is an intake form that collects the wrong
 * record. Re-exported so existing imports in this app keep working.
 */
import { SKILLED, isSkilled } from '@h-hallows/core/domain';
export { SKILLED as SKILLED_CARE_TYPES, isSkilled };

export interface MakeReferralInput {
  caseId: string;
  providerId: string;
  /** The person the spoken disclosure was given to. Required; § 1812.5095(f). */
  disclosedTo: string;
  /** The operator who gave it. */
  disclosedBy: string;
  method: 'phone' | 'in_person';
  /** Must be explicitly true. The modal's confirmation is never pre-checked. */
  spokenDisclosureGiven: boolean;
  /** Optional note added to the referral timeline entry. */
  note?: string;
  /**
   * The household's own request this referral answers, if it answers one.
   *
   * Architecture spec § 3.1: a request never becomes a referral by itself, so the link
   * is written in this direction and only here — after the referral row exists, inside
   * the same transaction. The request must be pending, must sit on a bench published for
   * this case, and must name this provider. Any of those failing aborts the referral
   * rather than quietly recording an unlinked one, because the two records disagreeing
   * is the thing the CHECK constraint on that table exists to prevent.
   */
  fromRequestId?: string;
  /** Overridable only in tests, so the business-day maths is assertable. */
  now?: Date;
}

export interface MakeReferralResult {
  referralId: string;
  disclosureId: string;
  writtenDueOn: string;
}

export class ReferralError extends Error {}

export async function makeReferral(
  ctx: AuditContext,
  input: MakeReferralInput,
): Promise<MakeReferralResult> {
  if (input.spokenDisclosureGiven !== true) {
    throw new ReferralError(
      'The spoken disclosure must be given and confirmed before a referral can be recorded.',
    );
  }
  if (!input.disclosedTo.trim()) {
    throw new ReferralError('Record the name of the person the disclosure was given to.');
  }

  const handle = await consoleDb();
  const now = input.now ?? new Date();
  const today = formatISODate(civilLA(now));
  const writtenDue = writtenStatementDueOn(today);

  return handle.transaction(async (tx) => {
    // Eligibility first, because what the case must supply depends on who is being
    // referred: core 0029 keys Chapter 7 on the provider's type as well as the care
    // type, so `assertCaseReferable` needs the answer this call returns.
    const providerType = await assertProviderEligible(tx, input.providerId, now);
    const facts = await assertCaseReferable(tx, input.caseId, providerType);

    const disclosureTimeline = await insertTimeline(tx, {
      caseId: input.caseId,
      type: 'disclosure',
      author: input.disclosedBy,
      body:
        `Spoken disclosure given to ${input.disclosedTo} by ${input.method === 'phone' ? 'phone' : 'in person'}. `
        + `Written statement due ${writtenDue}.`,
      providerId: input.providerId,
    });

    const [disclosure] = await tx.query<{ id: string }>(
      `INSERT INTO disclosures
         (case_id, timeline_id, disclosed_to, disclosed_by, method, written_due_on,
          for_provider_id, statutory_versions)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
       RETURNING id`,
      /*
       * `for_provider_id` is not decoration. CORE 0027 derives
       * nurse_disclosure_required from this provider's type in a BEFORE INSERT
       * trigger, and 0028 refuses a referral whose disclosure names a different
       * provider. Omitting it does not produce an unarmed disclosure; it produces a
       * refused insert, which is the posture we want — the flag was previously
       * omissible and so was never once set.
       */
      /*
       * `statutory_versions`: which wording each of the four texts was at this moment.
       * Core 0038 added the column because one `statutory_version` answered for four
       * documents, and three of four labels on the household's own compliance screen
       * were wrong whenever the texts diverged — which they do today, the two
       * reproduced statutes being at '1' and the two counsel drafts at '0'.
       *
       * Written here rather than defaulted, because this is the moment the disclosure
       * is given and the versions in force then are the fact the record needs. The
       * column is immutable from the insert.
       */
      [input.caseId, disclosureTimeline, input.disclosedTo.trim(), input.disclosedBy,
        input.method, writtenDue, input.providerId,
        JSON.stringify(STATUTORY_VERSIONS)],
    );
    if (!disclosure) throw new ReferralError('Could not record the disclosure.');

    // I3: the referral is inserted only after, and only with, its disclosure.
    const [referral] = await tx.query<{ id: string }>(
      `INSERT INTO referrals (case_id, provider_id, disclosure_id, referred_by)
       VALUES ($1, $2, $3, $4)
       RETURNING id`,
      [input.caseId, input.providerId, disclosure.id, input.disclosedBy],
    );
    if (!referral) throw new ReferralError('Could not record the referral.');

    await insertTimeline(tx, {
      caseId: input.caseId,
      type: 'referral',
      author: input.disclosedBy,
      body: input.note?.trim() || 'Provider referred to the household.',
      providerId: input.providerId,
    });

    /**
     * Spec § 4.6 writes `status='referred'` unconditionally. That would move an already
     * active case backwards when an alternate is referred mid-engagement, so the status
     * only moves forward out of inquiry/matching. referred_on and written_due_on track
     * the most recent referral either way.
     */
    await tx.query(
      `UPDATE cases
          SET status = CASE WHEN status IN ('inquiry','matching') THEN 'referred'::case_status
                            ELSE status END,
              referred_on = $2,
              written_due_on = $3
        WHERE id = $1`,
      [input.caseId, today, writtenDue],
    );

    if (input.fromRequestId) {
      await linkRequest(tx, input.fromRequestId, input.caseId, input.providerId, referral.id);
    }

    /**
     * § 1812.529. The log sheet is part of what a referral is, not a form filled in
     * afterwards: trg_assignment_logged (core 0023, re-keyed by 0029) checks for it at
     * COMMIT,
     * so a nursing referral that reached the database without one would roll this whole
     * transaction back. The statement lives in core so the seed and this path produce
     * identical entries, and it derives every field from the rows above rather than
     * taking them as arguments — no caller can log a patient address that is not the
     * one on the household record.
     */
    if (chapter7Applies(facts.providerType, facts.care)) {
      const basis = feeBasisOf(facts.feePct);
      if (!basis) throw new ReferralError(assignmentBlockedReason(['fee_basis']));
      const [sheet] = await tx.query<{ id: string }>(
        // null: the entry is made now, with the referral it records.
        ASSIGNMENT_LOG_INSERT, [referral.id, basis, ctx.actor, null]);
      if (!sheet) throw new ReferralError('Could not write the assignment log entry.');
      await audit({
        ...ctx,
        action: 'create',
        entity: 'assignment',
        entityId: sheet.id,
        diff: {
          caseId: input.caseId,
          providerId: input.providerId,
          referralId: referral.id,
          feeBasis: basis,
          section: 'Civil Code § 1812.529',
        },
      }, tx);
    }

    await emit('referral_made', { caseId: input.caseId, providerId: input.providerId },
      { method: input.method, writtenDueOn: writtenDue }, tx);

    /**
     * In the transaction, with the rows it describes. § 1812.5095(f) makes this the
     * record that the spoken disclosure was given and when the written statement fell
     * due; `metric_events` is instrumentation and is not that record.
     */
    await audit({
      ...ctx,
      action: 'create',
      entity: 'referral',
      entityId: referral.id,
      diff: {
        caseId: input.caseId,
        providerId: input.providerId,
        disclosureId: disclosure.id,
        disclosedTo: input.disclosedTo.trim(),
        disclosedBy: input.disclosedBy,
        method: input.method,
        writtenDueOn: writtenDue,
        fromRequestId: input.fromRequestId ?? null,
      },
    }, tx);

    return { referralId: referral.id, disclosureId: disclosure.id, writtenDueOn: writtenDue };
  });
}

/**
 * Mark the household's request as answered by this referral.
 *
 * The UPDATE names `status` and `referral_id` together because
 * `shortlist_request_referred_has_referral` refuses either without the other — so a bug
 * here is a raised exception and a rolled-back referral, not a half-linked record.
 */
async function linkRequest(
  tx: Tx,
  requestId: string,
  caseId: string,
  providerId: string,
  referralId: string,
): Promise<void> {
  const [req] = await tx.query<{ status: string; case_id: string; provider_id: string }>(
    `SELECT r.status::text AS status, s.case_id, r.provider_id
       FROM shortlist_requests r
       JOIN published_shortlists s ON s.id = r.shortlist_id
      WHERE r.id = $1`,
    [requestId],
  );
  if (!req) throw new ReferralError('That request does not exist.');
  if (req.status !== 'pending') {
    throw new ReferralError(`That request is already ${req.status.replace(/_/g, ' ')}.`);
  }
  if (req.case_id !== caseId) {
    throw new ReferralError('That request belongs to another case.');
  }
  if (req.provider_id !== providerId) {
    throw new ReferralError('That request is about a different provider.');
  }

  await tx.query(
    `UPDATE shortlist_requests
        SET status = 'referred', referral_id = $2, resolved_at = now()
      WHERE id = $1 AND status = 'pending'`,
    [requestId, referralId],
  );
}

/**
 * Returns the facts a § 1812.529 log sheet is written from, having refused the referral
 * if any of them is missing.
 *
 * The refusal happens here, before the disclosure row, for a reason about the real-world
 * order of events: the operator says the disclosure out loud to a person and then
 * records it. A referral that failed on a missing patient address after that would leave
 * the spoken act with nothing to show for it, and § 1812.5095(f) asks for the record of
 * the act, not a second attempt. Which is also why the same check runs on the match
 * screen, from the same list — so the modal does not open on a case that cannot be
 * referred.
 */
async function assertCaseReferable(
  tx: Tx, caseId: string, providerType: ProviderType,
): Promise<AssignmentFacts> {
  const [row] = await tx.query<{
    status: string; care: string; physician_name: string | null;
    cr_name: string | null; cr_address: string | null;
    starts_on: string | Date | null; fee_pct: string | null;
  }>(
    `SELECT c.status, c.care, h.physician_name, h.cr_name, h.cr_address,
            c.starts_on, c.fee_pct
       FROM cases c JOIN households h ON h.id = c.household_id
      WHERE c.id = $1 AND c.deleted_at IS NULL`,
    [caseId],
  );
  if (!row) throw new ReferralError('Case not found.');
  if (row.status === 'ended') throw new ReferralError('This engagement has ended.');

  /*
   * § 1812.524. Also enforced by trg_physician_skilled on the case and, since core
   * 0029, by trg_physician_for_referral on the referral; asserted here so the operator
   * gets a readable message instead of a raised exception.
   *
   * `chapter7Applies`, not `isSkilled`. An RN referred for overnight newborn care is
   * inside Chapter 7 and this check used to let it through — the care type is not in
   * SKILLED, so no physician was asked for and the database did not ask either.
   */
  if (chapter7Applies(providerType, row.care) && !row.physician_name?.trim()) {
    throw new ReferralError(
      'A nurses\' registry referral cannot be made without an ordering physician on the '
      + 'household record.',
    );
  }

  const facts: AssignmentFacts = {
    care: row.care,
    providerType,
    patientName: row.cr_name,
    patientAddress: row.cr_address,
    attendingPhysician: row.physician_name,
    startsOn: row.starts_on,
    feePct: row.fee_pct,
  };
  const missing = assignmentMissing(facts);
  if (missing.length > 0) throw new ReferralError(assignmentBlockedReason(missing));
  return facts;
}

/**
 * Returns the provider's type, because the caller needs it.
 *
 * Core 0029 keys Chapter 7 on the referred provider rather than on the care type, so
 * the § 1812.524 and § 1812.529 checks below cannot be made without knowing who is
 * being referred. It used to return void and the checks ran on the care type alone.
 */
async function assertProviderEligible(
  tx: Tx, providerId: string, now: Date,
): Promise<ProviderType> {
  const [provider] = await tx.query<{
    full_name: string; type: never; transports: boolean; status: never;
  }>(
    `SELECT full_name, type, transports, status FROM providers
      WHERE id = $1 AND deleted_at IS NULL`,
    [providerId],
  );
  if (!provider) throw new ReferralError('Provider not found.');

  const creds = await tx.query<{ type: never; expires_on: string | null }>(
    `SELECT type, expires_on FROM credentials
      WHERE provider_id = $1 AND deleted_at IS NULL`,
    [providerId],
  );

  // I12: no override exists, for any role.
  const result = eligibility(
    { type: provider.type, transports: provider.transports, status: provider.status },
    creds.map((c): CredentialLike => ({ type: c.type, expiresOn: asISODate(c.expires_on) })),
    now,
  );
  if (!result.eligible) {
    throw new ReferralError(
      `${provider.full_name} cannot be referred: ${result.reason ?? 'not eligible'}.`,
    );
  }
  return provider.type;
}

type TimelineType =
  | 'inquiry' | 'call' | 'note' | 'shortlist' | 'referral' | 'disclosure'
  | 'written_disclosure' | 'schedule_change' | 'document' | 'status_change';

export async function insertTimeline(
  tx: Tx,
  entry: {
    caseId?: string | null;
    householdId?: string | null;
    type: TimelineType;
    author: string;
    body: string;
    providerId?: string | null;
  },
): Promise<string> {
  // `at` is server-set. It is never accepted from the client.
  const [row] = await tx.query<{ id: string }>(
    `INSERT INTO timeline_entries (case_id, household_id, type, author, body, provider_id)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id`,
    [entry.caseId ?? null, entry.householdId ?? null, entry.type, entry.author, entry.body,
      entry.providerId ?? null],
  );
  if (!row) throw new ReferralError('Could not write the timeline entry.');
  return row.id;
}

/**
 * Mark the § 1812.5095(f) written statement as sent. The disclosure record is immutable
 * apart from these two fields (trg_disclosure_guard).
 */
export async function markWrittenStatementSent(
  ctx: AuditContext,
  disclosureId: string,
  sentOn: string,
  method: string,
  actor: string,
  /**
   * A copy of what was actually sent, if one was kept. Migration 0018.
   *
   * Optional, and that is the deliberate part: some statements go out by post from a
   * template and nobody scans the copy. Requiring one would make the choice between an
   * unrecorded delivery and a fabricated document, and an unrecorded delivery is the
   * § 1812.5095(f) failure the whole screen exists to prevent.
   */
  sentStatement?: { filename: string; contentType: string; bytes: Buffer },
): Promise<void> {
  const handle = await consoleDb();
  await handle.transaction(async (tx) => {
    const [before] = await tx.query<{ case_id: string }>(
      `SELECT case_id FROM disclosures WHERE id = $1`, [disclosureId]);
    if (!before) throw new ReferralError('Disclosure not found.');

    /*
     * The document is filed first, inside this transaction, so the reference the
     * disclosure takes cannot point at a row that failed to write — and a failure
     * anywhere below rolls the document back with the delivery it belongs to.
     */
    let documentId: string | null = null;
    if (sentStatement) {
      const { fileDocumentIn } = await import('@/lib/queries/documents');
      documentId = await fileDocumentIn(tx, ctx, {
        subject: { kind: 'case', id: before.case_id },
        kind: 'written_statement',
        filename: sentStatement.filename,
        contentType: sentStatement.contentType,
        bytes: sentStatement.bytes,
        note: `The statement sent ${sentOn} by ${method}.`,
        // They received it. A copy of their own statement is theirs to re-read.
        visibleToSubject: true,
      });
    }

    const [row] = await tx.query<{ case_id: string }>(
      `UPDATE disclosures
          SET written_sent_on = $2, written_method = $3,
              written_statement_document_id = COALESCE($4, written_statement_document_id)
        WHERE id = $1 RETURNING case_id`,
      [disclosureId, sentOn, method, documentId],
    );
    if (!row) throw new ReferralError('Disclosure not found.');
    await insertTimeline(tx, {
      caseId: row.case_id,
      type: 'written_disclosure',
      author: actor,
      body: `Written statement sent ${sentOn} by ${method}.`
        + (documentId ? ' A copy of what was sent is on file.' : ''),
    });
    await tx.query(`UPDATE cases SET written_sent_on = $2 WHERE id = $1`, [row.case_id, sentOn]);
    await audit({
      ...ctx,
      action: 'update',
      entity: 'disclosure',
      entityId: disclosureId,
      diff: {
        writtenSentOn: sentOn,
        writtenMethod: method,
        caseId: row.case_id,
        writtenStatementDocumentId: documentId,
      },
    }, tx);
  });
}

/**
 * Record that the § 1812.533(b)(4) residence disclosure reached the patient.
 *
 * This is a different obligation from the § 1812.5095(f) written statement above, and
 * the timing is the point: the written statement is due within three California business
 * days AFTER the referral, and this one must reach the patient BEFORE care begins. So it
 * is not a follow-up — it is a precondition, and core 0013's `assert_nurse_disclosure`
 * refuses to let the case reach `active` while it is outstanding.
 *
 * It had no screen and no action. Core 0027 armed the flag that trigger reads — nothing
 * had ever set it — and a gate the console cannot satisfy is worse than no gate, so this
 * is the path that satisfies it. The alternative was arming the trigger and leaving the
 * operator unable to engage a nurse at all.
 *
 * Settable once, by `disclosure_guard`. There is no correcting a delivery date
 * afterwards, which is the same posture as every other delivery fact on this record.
 */
export async function markNurseDisclosureDelivered(
  ctx: AuditContext,
  disclosureId: string,
  deliveredOn: string,
  method: string,
  actor: string,
): Promise<void> {
  if (!method.trim()) {
    throw new ReferralError('Record how the residence disclosure was delivered.');
  }
  const handle = await consoleDb();
  await handle.transaction(async (tx) => {
    const [before] = await tx.query<{
      case_id: string; required: boolean; sent_on: string | Date | null; full_name: string;
    }>(
      `SELECT d.case_id, d.nurse_disclosure_required AS required,
              d.nurse_disclosure_sent_on AS sent_on, p.full_name
         FROM disclosures d
         LEFT JOIN providers p ON p.id = d.for_provider_id
        WHERE d.id = $1
        FOR UPDATE OF d`,
      [disclosureId],
    );
    if (!before) throw new ReferralError('Disclosure not found.');
    if (!before.required) {
      /*
       * Not an error the operator caused, and not one to wave through either. The flag
       * is derived from who was referred (core 0027, widened by 0029), so an unarmed
       * disclosure means Chapter 7 does not reach this referral — and recording a
       * nurses'-registry delivery against it would put a statement in the compliance
       * record that was never owed and never made.
       */
      throw new ReferralError(
        'This referral is not a nurses\' registry referral, so § 1812.533(b)(4) requires '
        + 'no residence disclosure for it. Recording one would be a record of an '
        + 'obligation that does not exist.',
      );
    }
    if (before.sent_on !== null) {
      throw new ReferralError(
        'The residence disclosure is already recorded as delivered. That date is part of '
        + 'the permanent record and is not corrected in place.',
      );
    }

    await tx.query(
      `UPDATE disclosures
          SET nurse_disclosure_sent_on = $2, nurse_disclosure_method = $3
        WHERE id = $1`,
      [disclosureId, deliveredOn, method.trim()],
    );
    await insertTimeline(tx, {
      caseId: before.case_id,
      type: 'disclosure',
      author: actor,
      body:
        'Residence disclosure under Civil Code § 1812.533(b)(4) delivered to the patient '
        + `on ${deliveredOn} by ${method.trim()}`
        + (before.full_name ? `, for the referral of ${before.full_name}.` : '.'),
    });
    await audit({
      ...ctx,
      action: 'update',
      entity: 'disclosure',
      entityId: disclosureId,
      diff: {
        nurseDisclosureSentOn: deliveredOn,
        nurseDisclosureMethod: method.trim(),
        caseId: before.case_id,
      },
    }, tx);
  });
}

/**
 * Record that the § 1812.533(b)(4) complaint contacts reached the patient.
 *
 * WHAT WAS WRONG. `disclosures.complaint_contacts_sent_on` was added by migration 0004,
 * is in 0018's allow-list of settable delivery fields, and is read by the public
 * platform — `CCN-external/lib/documents.ts` renders the household's compliance panel
 * as `delivered` when it is set and `due` when it is not. **Nothing in either
 * application had ever written it.** So that panel has read "due" since the day it was
 * built and could not have read anything else, for any household, ever. The column, the
 * guard that permits writing it and the screen that reads it all existed; the write did
 * not. The same shape as the two empty registers and as the nurse-disclosure flag that
 * nothing set until core 0027.
 *
 * It is a SEPARATE obligation from the residence disclosure above, which is why it gets
 * its own column, its own writer and its own line on the record. § 1812.533(b)(4) asks
 * for both: what the registry is and is not, and where to complain about the care. One
 * date cannot answer for two documents — that is the mistake migration 0038 corrected
 * for `statutory_version`, where one column answered for four texts and three of four
 * labels on the household's own screen were wrong.
 *
 * WHY IT REFUSES TODAY, AND WHY THAT IS NOT A JUDGMENT ABOUT DRAFTS. The contacts
 * document's text is an empty string: nobody has supplied the District Attorney's or the
 * Department of Consumer Affairs' address. Nobody can hand over a document that does not
 * exist, by any channel, so there is no true record to write and `hasTextToDeliver`
 * refuses one. That is a fact, not a legal opinion. A DRAFT is the other case and is
 * deliberately allowed: the residence disclosure is a counsel draft, it has text, and
 * whether to give a household an unapproved text is for the operator and their lawyer.
 * Refusing that too would stop every nursing referral on a judgment this software is not
 * entitled to make. Core's STATUTORY_STATUS carries the distinction and
 * `CCN-core: tests/statutoryStatus.test.ts` pins it.
 *
 * Settable once, like every other delivery fact here, by `disclosure_guard`.
 */
export async function markComplaintContactsDelivered(
  ctx: AuditContext,
  disclosureId: string,
  deliveredOn: string,
  actor: string,
): Promise<void> {
  /*
   * Checked before the row is read, and therefore before a transaction is opened. The
   * answer does not depend on the row: it is the same for every disclosure in the
   * system, because it is a fact about the document rather than about this delivery.
   */
  if (!hasTextToDeliver('complaints')) {
    throw new ReferralError(
      'The § 1812.533(b)(4) complaint contacts have no text yet — the District '
      + "Attorney's and the Department of Consumer Affairs' details have not been "
      + 'supplied — so the notice does not exist to be given. Recording a delivery '
      + 'would put a statement in the compliance record that nobody could have made.',
    );
  }

  const handle = await consoleDb();
  await handle.transaction(async (tx) => {
    const [before] = await tx.query<{
      case_id: string; required: boolean; sent_on: string | Date | null; full_name: string;
    }>(
      `SELECT d.case_id, d.nurse_disclosure_required AS required,
              d.complaint_contacts_sent_on AS sent_on, p.full_name
         FROM disclosures d
         LEFT JOIN providers p ON p.id = d.for_provider_id
        WHERE d.id = $1
        FOR UPDATE OF d`,
      [disclosureId],
    );
    if (!before) throw new ReferralError('Disclosure not found.');
    if (!before.required) {
      /*
       * The same gate as the residence disclosure, reading the same derived flag, and
       * for the same reason: § 1812.533(b)(4) is a Chapter 7 obligation, so recording
       * one against a referral Chapter 7 does not reach would record an obligation that
       * was never owed. The flag is derived from who was referred (core 0027, widened by
       * 0029), never supplied by a caller.
       */
      throw new ReferralError(
        'This referral is not a nurses\' registry referral, so § 1812.533(b)(4) requires '
        + 'no complaint contacts for it. Recording them would be a record of an '
        + 'obligation that does not exist.',
      );
    }
    if (before.sent_on !== null) {
      throw new ReferralError(
        'The complaint contacts are already recorded as delivered. That date is part of '
        + 'the permanent record and is not corrected in place.',
      );
    }

    await tx.query(
      `UPDATE disclosures SET complaint_contacts_sent_on = $2 WHERE id = $1`,
      [disclosureId, deliveredOn],
    );
    await insertTimeline(tx, {
      caseId: before.case_id,
      type: 'disclosure',
      author: actor,
      body:
        'Complaint contacts under Civil Code § 1812.533(b)(4) delivered to the patient '
        + `on ${deliveredOn}`
        + (before.full_name ? `, for the referral of ${before.full_name}.` : '.'),
    });
    await audit({
      ...ctx,
      action: 'update',
      entity: 'disclosure',
      entityId: disclosureId,
      diff: { complaintContactsSentOn: deliveredOn, caseId: before.case_id },
    }, tx);
  });
}

/**
 * Record what came of a referral. Spec § 4.6, § 8.
 *
 * Migration 0001 anticipated this write — "Referrals may be updated only to record an
 * outcome", enforced by trg_referral_guard — and the app never made it. The referral
 * could be created and never resolved, which had three consequences that all look like
 * missing data rather than a missing feature:
 *
 *  - `cases.primary_provider_id` was never set by anything, so endEngagement read it as
 *    null and `engagement_ended` carried no provider. That is the LEAKAGE series in § 8,
 *    unattributable.
 *  - `engagement_started` was declared in MetricName and emitted by nothing, so there
 *    was no start to measure a duration from.
 *  - the roster's placement count is `count(*) FILTER (WHERE outcome = 'engaged')`, so
 *    every provider showed zero engagements and a null average, permanently.
 *
 * I4: none of the four outcomes is one the registry can cause. The household engaged
 * someone or declined, the provider declined, or nobody answered. There is no value here
 * for the registry ending anything, and `endEngagement` remains the only way an
 * engagement closes.
 *
 * Write-once. The outcome is part of the permanent referral record, and the trigger
 * allows the update whether or not one is already there, so the guard is here.
 */
export type ReferralOutcome =
  | 'engaged' | 'declined_by_household' | 'declined_by_provider' | 'no_response';

const OUTCOME_WORDING: Record<ReferralOutcome, string> = {
  engaged: 'The household engaged this provider.',
  declined_by_household: 'The household declined this provider.',
  declined_by_provider: 'The provider declined this referral.',
  no_response: 'No response to this referral.',
};

export async function recordReferralOutcome(
  ctx: AuditContext,
  input: {
    referralId: string;
    outcome: ReferralOutcome;
    note?: string;
    /** The operator recording it, by name, for the timeline the household may be shown. */
    actor: string;
  },
): Promise<{ caseId: string; providerId: string; engaged: boolean }> {
  const handle = await consoleDb();
  const result = await handle.transaction(async (tx) => {
    const [referral] = await tx.query<{
      case_id: string; provider_id: string; outcome: string | null;
      full_name: string; status: string; primary_provider_id: string | null;
    }>(
      `SELECT r.case_id, r.provider_id, r.outcome, p.full_name,
              c.status, c.primary_provider_id
         FROM referrals r
         JOIN providers p ON p.id = r.provider_id
         JOIN cases c ON c.id = r.case_id
        WHERE r.id = $1
        FOR UPDATE OF r`,
      [input.referralId],
    );
    if (!referral) throw new ReferralError('Referral not found.');
    if (referral.outcome) {
      throw new ReferralError(
        `An outcome is already recorded for this referral (${referral.outcome.replace(/_/g, ' ')}). `
        + 'The referral record is permanent and is not corrected in place.',
      );
    }

    const [updated] = await tx.query<{ id: string }>(
      `UPDATE referrals SET outcome = $2, outcome_note = $3, outcome_at = now()
        WHERE id = $1 AND outcome IS NULL
        RETURNING id`,
      [input.referralId, input.outcome, input.note?.trim() || null],
    );
    if (!updated) throw new ReferralError('This referral was resolved by someone else.');

    const engaged = input.outcome === 'engaged';
    if (engaged) {
      /*
       * § 1812.533(b)(4) is a precondition, not a follow-up: the residence disclosure
       * must reach the patient BEFORE care begins. `assert_nurse_disclosure` refuses the
       * transition to `active` while one is outstanding, and since core 0027 armed the
       * flag it reads, that refusal is reachable — it had never once fired before.
       *
       * Asserted here so the operator gets a sentence naming the step instead of a
       * raised exception from a trigger four frames away.
       */
      const [outstanding] = await tx.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM disclosures
          WHERE case_id = $1 AND nurse_disclosure_required
            AND nurse_disclosure_sent_on IS NULL`,
        [referral.case_id],
      );
      if (Number(outstanding?.n ?? 0) > 0) {
        throw new ReferralError(
          'Civil Code § 1812.533(b)(4) requires the residence disclosure to reach the '
          + 'patient before care begins, and this case has one outstanding. Record the '
          + 'delivery on the referral first; the engagement cannot be entered until then.',
        );
      }

      /*
       * THE OTHER HALF OF § 1812.533(b)(4), and the same argument. Core 0047 widened the
       * gate on `active` to the complaint contacts, which are owed before the nurse is
       * in the house. Without this check the trigger refuses it instead, and the
       * operator reads a raised plpgsql exception — which is the exact failure the
       * comment above the residence-disclosure check describes, arriving by a second
       * route the day the migration landed.
       *
       * The two sentences are not interchangeable, and that is why this reads
       * `hasTextToDeliver` rather than telling everyone to go and record a delivery. The
       * contacts document has no text until counsel supplies the District Attorney's and
       * the Department of Consumer Affairs' addresses, so today the honest sentence
       * names the blocker and whose it is. Pointing the operator at a form the screen
       * deliberately does not show would be a dead end dressed as an instruction.
       */
      const [contacts] = await tx.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM disclosures
          WHERE case_id = $1 AND nurse_disclosure_required
            AND complaint_contacts_sent_on IS NULL`,
        [referral.case_id],
      );
      if (Number(contacts?.n ?? 0) > 0) {
        throw new ReferralError(
          hasTextToDeliver('complaints')
            ? 'Civil Code § 1812.533(b)(4) also requires the complaint contacts to reach '
              + 'the patient before care begins, and this case has them outstanding. '
              + 'Record that delivery on the referral first.'
            : 'Civil Code § 1812.533(b)(4) requires the complaint contacts — the District '
              + "Attorney's and the Department of Consumer Affairs' details — to reach "
              + 'the patient BEFORE the nurse is in the house, and that notice has no '
              + 'text yet. It is counsel\'s item, not an operator step: until the two '
              + 'addresses are supplied, no nursing case can be entered as active.',
        );
      }

      /**
       * The case moves forward only out of the pre-engagement statuses, for the same
       * reason makeReferral does: an alternate engaged mid-engagement must not drag an
       * active or paused case backwards, and an ended one stays ended.
       */
      await tx.query(
        `UPDATE cases
            SET primary_provider_id = $2,
                status = CASE WHEN status IN ('inquiry','matching','referred')
                              THEN 'active'::case_status ELSE status END
          WHERE id = $1`,
        [referral.case_id, referral.provider_id],
      );
      await emit('engagement_started',
        { caseId: referral.case_id, providerId: referral.provider_id }, {}, tx);
    }

    await insertTimeline(tx, {
      caseId: referral.case_id,
      type: engaged ? 'status_change' : 'referral',
      author: input.actor,
      body: `${OUTCOME_WORDING[input.outcome]}${input.note?.trim() ? ` ${input.note.trim()}` : ''}`,
      providerId: referral.provider_id,
    });

    await audit({
      ...ctx,
      action: 'update',
      entity: 'referral',
      entityId: input.referralId,
      diff: {
        outcome: { from: null, to: input.outcome },
        caseId: referral.case_id,
        providerId: referral.provider_id,
        ...(engaged
          ? { primaryProviderId: { from: referral.primary_provider_id, to: referral.provider_id } }
          : {}),
        recordedBy: input.actor,
      },
    }, tx);

    return { caseId: referral.case_id, providerId: referral.provider_id, engaged };
  });
  return result;
}

/**
 * I4: the registry cannot end a household–provider relationship. Only the household
 * ending the engagement, the provider declining, or a mutual end is recordable, and the
 * `ended_by` enum has no `registry` member. There is deliberately no terminateProvider
 * function in this codebase.
 *
 * § 8: end_reason is required and comes from a fixed list, one option being the
 * direct-arrangement case. As free text it would be left blank, and the number that
 * matters most would not exist.
 */
export type EndReasonCode =
  | 'moved_to_direct_arrangement' | 'care_no_longer_needed' | 'hospitalized'
  | 'moved_to_facility' | 'deceased' | 'cost' | 'household_dissatisfied'
  | 'provider_unavailable' | 'moved_to_another_agency' | 'other';

export async function endEngagement(ctx: AuditContext, input: {
  caseId: string;
  endedBy: 'household' | 'provider' | 'mutual';
  endReason: EndReasonCode;
  note?: string;
  endedOn: string;
  actor: string;
}): Promise<void> {
  const handle = await consoleDb();
  await handle.transaction(async (tx) => {
    const [before] = await tx.query<{ created_at: string; primary_provider_id: string | null }>(
      `SELECT created_at, primary_provider_id FROM cases WHERE id = $1`, [input.caseId],
    );
    if (!before) throw new ReferralError('Case not found.');

    await tx.query(
      `UPDATE cases
          SET status = 'ended', ended_on = $2, ended_by = $3,
              end_reason = $4, end_reason_note = $5
        WHERE id = $1`,
      [input.caseId, input.endedOn, input.endedBy, input.endReason, input.note ?? null],
    );
    await insertTimeline(tx, {
      caseId: input.caseId,
      type: 'status_change',
      author: input.actor,
      body: `Engagement ended ${input.endedOn}, ended by ${input.endedBy}. `
        + `Reason: ${input.endReason.replace(/_/g, ' ')}.${input.note ? ` ${input.note}` : ''}`,
    });

    const weeks = Math.max(
      0,
      Math.round(
        (Date.parse(`${input.endedOn}T12:00:00Z`) - Date.parse(before.created_at)) / 604_800_000,
      ),
    );
    await emit('engagement_ended',
      { caseId: input.caseId, providerId: before.primary_provider_id },
      { endReason: input.endReason, endedBy: input.endedBy, weeks }, tx);

    // I4: the registry did not end this. The log records who recorded it, and that the
    // household, the provider or both are what ended it.
    await audit({
      ...ctx,
      action: 'update',
      entity: 'case',
      entityId: input.caseId,
      diff: {
        status: { from: 'active', to: 'ended' },
        endedOn: input.endedOn,
        endedBy: input.endedBy,
        endReason: input.endReason,
        recordedBy: input.actor,
      },
    }, tx);
  });
}
