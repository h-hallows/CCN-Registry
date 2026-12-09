'use server';

/**
 * Server actions. Every mutation the operator can perform goes through one of these, and
 * every one takes the audited operator context.
 *
 * Deliberately absent, and not to be added:
 *  - anything that ends a household–provider relationship on the registry's behalf (I4)
 *  - anything that computes, suggests or caps a provider's rate (I5)
 *  - anything that records task completion or duty verification (I2)
 *  - anything that routes feedback into a corrective workflow (I7)
 */
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { mailConfigured, sendMail } from '@h-hallows/core/mail';
import { requireOperator } from '@/lib/operator';
import { messageOf } from '@/lib/domain/actionMessage';
import { monthLabel } from '@/components/ui';
import { addNote, logCall } from '@/lib/queries/cases';
import { recordReviewRequest } from '@/lib/queries/reviewRequest';
import { recordMonthHours, recordServiceFailure } from '@/lib/metrics';
import { saveShortlistToTimeline } from '@/lib/queries/match';
import {
  publishBench, resolveRequest, withdrawBench,
} from '@/lib/queries/bench';
import {
  AccessError, grantPortalAccess, isPortalSubjectKind, reissuePortalLink,
  restorePortalAccess, revokePortalAccess, type PortalSubjectKind,
} from '@/lib/domain/portalAccess';
import { addPartner, attachReferralToPartner } from '@/lib/queries/partners';
import {
  grantConsoleAccess, withdrawConsoleAccess,
} from '@/lib/queries/consoleAccess';
import { convertInquiry, turnAwayInquiry } from '@/lib/queries/intake';
import {
  declineApplicant, onboardApplicant,
} from '@/lib/queries/applications';
import {
  postFeeSchedule, recordFeeScheduleDelivery,
} from '@/lib/queries/feeSchedule';
import {
  CONSENT_KINDS, recordConsent, revokeConsent,
} from '@/lib/queries/consent';
import {
  fileDocument, redactDocument, setDocumentVisibility,
  type DocumentKind, type Subject,
} from '@/lib/queries/documents';
import { setProviderReferralStatus, upsertCredential } from '@/lib/queries/providers';
import {
  PROVIDER_TYPES, recordProviderFacts, recordStatedRate,
} from '@/lib/queries/providerEdits';
import {
  endEngagement, makeReferral, markComplaintContactsDelivered,
  markNurseDisclosureDelivered, markWrittenStatementSent,
  recordReferralOutcome,
} from '@/lib/domain/referral';
import {
  acceptSubmission, rejectSubmission,
} from '@/lib/domain/credentialSubmissions';
import { fileCorrection, fileMissingEntry } from '@/lib/queries/register';
import {
  correctEntry, recordAdvertisement, withdrawAdvertisement,
} from '@/lib/queries/advertising';
import { postBand } from '@/lib/queries/rates';
import { recordAlternates } from '@/lib/queries/alternates';
import { THIN_BENCH_TARGET } from '@/lib/domain/buckets';
import {
  recordCaseTerms, recordHouseholdFacts,
} from '@/lib/queries/statutoryFacts';

const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected a date');

export interface ActionState {
  error?: string;
  ok?: string;
  /**
   * Something the operator has to copy out of the screen, shown once.
   *
   * There is no mail provider, so an issued sign-in link is handed back here rather than
   * sent. It is never written to the log or the audit diff: only its hash is stored, and
   * this is the only moment it exists in readable form.
   */
  copy?: { label: string; text: string };
}

function fail(message: string): ActionState {
  return { error: message };
}

export async function logCallAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const caseId = uuid.parse(form.get('caseId'));
    const body = z.string().trim().min(3, 'Write what was said.').parse(form.get('body'));
    await logCall(ctx, caseId, body);
    revalidatePath(`/cases/${caseId}`);
    revalidatePath('/today');
    return { ok: 'Call logged.' };
  } catch (err) {
    return fail(messageOf(err));
  }
}

export async function addNoteAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const caseId = uuid.parse(form.get('caseId'));
    const body = z.string().trim().min(3, 'Write the note.').parse(form.get('body'));
    await addNote(ctx, caseId, body);
    revalidatePath(`/cases/${caseId}`);
    return { ok: 'Note added.' };
  } catch (err) {
    return fail(messageOf(err));
  }
}

const CREDENTIAL_TYPES = [
  'rn_license', 'lvn_license', 'cna_cert', 'hca_registry', 'live_scan', 'tb_clearance',
  'cpr_bls', 'auto_insurance', 'drivers_license', 'immunization', 'other',
] as const;

export async function upsertCredentialAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const parsed = z.object({
      providerId: uuid,
      type: z.enum(CREDENTIAL_TYPES),
      identifier: z.string().trim().optional(),
      issuedOn: isoDate.optional().or(z.literal('')),
      expiresOn: isoDate.optional().or(z.literal('')),
      verifiedOn: isoDate,
      verificationSource: z.string().trim().min(3, 'Say how it was verified.'),
      notes: z.string().trim().optional(),
      // § 1812.528. Shown by the form only for a nursing licence, and required there.
      inspectedExpiryNoted: isoDate.optional().or(z.literal('')),
      inspectedOn: isoDate.optional().or(z.literal('')),
    }).parse({
      providerId: form.get('providerId'),
      type: form.get('type'),
      identifier: form.get('identifier') ?? undefined,
      issuedOn: form.get('issuedOn') ?? '',
      expiresOn: form.get('expiresOn') ?? '',
      verifiedOn: form.get('verifiedOn'),
      verificationSource: form.get('verificationSource'),
      notes: form.get('notes') ?? undefined,
      inspectedExpiryNoted: form.get('inspectedExpiryNoted') ?? '',
      inspectedOn: form.get('inspectedOn') ?? '',
    });

    const result = await upsertCredential(ctx, {
      providerId: parsed.providerId,
      type: parsed.type,
      identifier: parsed.identifier || null,
      issuedOn: parsed.issuedOn || null,
      expiresOn: parsed.expiresOn || null,
      verifiedOn: parsed.verifiedOn,
      verificationSource: parsed.verificationSource,
      notes: parsed.notes || null,
      inspection: parsed.inspectedExpiryNoted
        ? { expiryNoted: parsed.inspectedExpiryNoted, on: parsed.inspectedOn || null }
        : null,
    });

    revalidatePath(`/roster/${parsed.providerId}`);
    revalidatePath('/roster');
    revalidatePath('/compliance');
    revalidatePath('/today');
    return { ok: result.renewed ? 'Credential renewed.' : 'Credential recorded.' };
  } catch (err) {
    return fail(messageOf(err));
  }
}

/**
 * I4: forward-only. `do_not_refer` stops future referrals and touches no live engagement.
 */
export async function setReferralStatusAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const providerId = uuid.parse(form.get('providerId'));
    const status = z.enum(['active', 'inactive', 'do_not_refer']).parse(form.get('status'));
    const note = z.string().trim().min(3, 'Record why.').parse(form.get('note'));
    await setProviderReferralStatus(ctx, providerId, status, note);
    revalidatePath(`/roster/${providerId}`);
    revalidatePath('/roster');
    return { ok: 'Referral status updated. No engagement was changed.' };
  } catch (err) {
    return fail(messageOf(err));
  }
}

/**
 * The provider facts a referral depends on.
 *
 * `getAll` for the four list columns, and `get` would be wrong in the way that does not
 * announce itself: `areas` and `availability` arrive as a tick per value, so taking the
 * first would record a provider as covering one area out of five and leave the other
 * four looking saved. An empty list is a real answer for each of them — a provider who
 * has not said where they work or when is a provider the filters should not be offering
 * — so an empty submission is written rather than treated as a form that forgot.
 *
 * `.strict()` because this form posts eleven fields into a statement that names eleven
 * columns, and a field arriving under a name the schema does not have should stop the
 * save rather than be dropped on the way through.
 */
export async function recordProviderFactsAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const text = z.string().trim().max(400).optional();
    const values = (key: string): string[] =>
      form.getAll(key).map(String).filter((v) => v.trim().length > 0);

    const parsed = z.object({
      providerId: uuid,
      type: z.enum(PROVIDER_TYPES),
      // A select, so the absent case is a form that was tampered with rather than a no.
      transports: z.enum(['yes', 'no'], { message: 'Say whether they drive clients.' }),
      areas: z.array(z.string().trim().min(1)).max(20, 'That is a county, not a patch.'),
      maxTravelMin: z.coerce.number().int()
        .positive('How far they will travel is a number of minutes above nothing.')
        .max(240, 'Four hours each way is not a travel limit, it is a different job.')
        .optional(),
      availability: z.array(z.string().trim().min(1)).max(21),
      languages: z.array(z.string().trim().min(1)).max(20),
      specialties: z.array(z.string().trim().min(1)).max(30),
      restrictions: text,
      preferredName: z.string().trim().max(80).optional(),
      phone: z.string().trim().max(40).optional(),
      email: z.string().trim().max(200).optional(),
    }).strict().parse({
      providerId: form.get('providerId'),
      type: form.get('type'),
      transports: form.get('transports'),
      areas: values('areas'),
      maxTravelMin: form.get('maxTravelMin') || undefined,
      availability: values('availability'),
      languages: values('languages'),
      specialties: values('specialties'),
      restrictions: form.get('restrictions') || undefined,
      preferredName: form.get('preferredName') || undefined,
      phone: form.get('phone') || undefined,
      email: form.get('email') || undefined,
    });

    const written = await recordProviderFacts(ctx, parsed.providerId, {
      type: parsed.type,
      transports: parsed.transports === 'yes',
      areas: parsed.areas,
      maxTravelMin: parsed.maxTravelMin ?? null,
      availability: parsed.availability,
      languages: parsed.languages,
      specialties: parsed.specialties,
      restrictions: parsed.restrictions ?? null,
      preferredName: parsed.preferredName ?? null,
      phone: parsed.phone ?? null,
      email: parsed.email ?? null,
    });

    /*
     * Every screen whose numbers move, and there are more of them than for any other
     * write in this file, because these columns are the ones the filters read. The
     * roster badge and its eligible count, the match screen's eligible and excluded
     * lists for every case this provider stands on, the Cover table on those cases,
     * `/today`'s thin-bench section — which counts ELIGIBLE alternates — and
     * `/compliance`, whose queues are keyed off the credential matrix that `type` and
     * `transports` decide.
     */
    revalidatePath(`/roster/${parsed.providerId}`);
    revalidatePath('/roster');
    revalidatePath('/match');
    revalidatePath('/today');
    revalidatePath('/compliance');
    revalidatePath('/cases');
    for (const caseId of written.standingCaseIds) {
      revalidatePath(`/match/${caseId}`);
      revalidatePath(`/cases/${caseId}`);
    }

    if (written.changed.length === 0) {
      return {
        ok: written.notes.length > 0
          ? `Nothing had changed. ${written.notes.map((n) => n.message).join(' ')}`
          : 'Nothing had changed.',
      };
    }

    /*
     * Says which facts moved, not just that something did. The point of the form is that
     * a provider becomes referable, and an operator who reads "Recorded." has to go to
     * another screen to find out whether that happened — so the answer names the columns
     * and then says where the provider now stands.
     */
    if (written.notes.length > 0) {
      return { ok: written.notes.map((n) => n.message).join(' ') };
    }
    return {
      ok: `Recorded: ${written.changed.map((c) => c.replace(/_/g, ' ')).join(', ')}. `
        + `${written.eligible
          ? 'This provider clears the filters and can be offered to a household.'
          : 'This provider is still on no shortlist.'}`,
    };
  } catch (err) {
    return fail(messageOf(err));
  }
}

/**
 * The rate the provider stated, transcribed.
 *
 * I5, § 1812.5095(b)(3), § 1812.530 and § 1812.531. The figure is the nurse's own and the
 * registry's charge is `cases.fee_pct`, a different number read against a different
 * schedule — so this form offers no default, no range, no suggestion and no cap, and the
 * only validation is that a number is a number above nothing. The provider's own screen
 * at `/pro/rate` writes the same column from their own session; this exists because most
 * of the roster has no portal account and states a rate down a telephone, and until now
 * there was nowhere for the operator to put it.
 *
 * The confirmation is `z.literal('yes')` on an un-prechecked box, the same shape as the
 * § 1812.5095(f) disclosure confirmation on the referral, and for the same reason: it is
 * an assertion about something that happened outside the software, so it has to be made
 * rather than assumed.
 */
export async function recordStatedRateAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const parsed = z.object({
      providerId: uuid,
      rateHourly: z.coerce.number()
        .positive('A rate has to be more than nothing. Leave it empty if they would '
          + 'rather talk about it.')
        .max(1000, 'That looks like a typo rather than an hourly rate.')
        .optional(),
      rateNotes: z.string().trim().max(400).optional(),
      stated: z.literal('yes', {
        message: 'Confirm the provider stated this rate. Nothing in this registry sets '
          + 'it, suggests it or takes a share of it.',
      }),
    }).strict().parse({
      providerId: form.get('providerId'),
      rateHourly: form.get('rateHourly') || undefined,
      rateNotes: form.get('rateNotes') || undefined,
      stated: form.get('stated'),
    });

    const written = await recordStatedRate(ctx, parsed.providerId, {
      rateHourly: parsed.rateHourly === undefined ? null : String(parsed.rateHourly),
      rateNotes: parsed.rateNotes ?? null,
      statedByProvider: parsed.stated === 'yes',
    });

    revalidatePath(`/roster/${parsed.providerId}`);
    revalidatePath('/roster');
    // The rate is shown beside every candidate the match screen offers, and classified
    // against the case's band there. It excludes nobody — I5 — but it is read.
    revalidatePath('/match');

    if (!written.changed) return { ok: 'Nothing had changed.' };
    return {
      ok: written.rateHourly === null
        ? 'Recorded that they have not stated a rate. We will say so when they are put '
          + 'forward.'
        : `Recorded $${written.rateHourly} an hour, as stated by the provider. It stays `
          + 'negotiable with the household.',
    };
  } catch (err) {
    return fail(messageOf(err));
  }
}

export async function saveShortlistAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const caseId = uuid.parse(form.get('caseId'));
    const providerIds = form.getAll('providerId').map((v) => uuid.parse(v));
    await saveShortlistToTimeline(ctx, caseId, providerIds);
    revalidatePath(`/cases/${caseId}`);
    revalidatePath(`/match/${caseId}`);
    return { ok: `Shortlist of ${providerIds.length} saved to the timeline.` };
  } catch (err) {
    return fail(messageOf(err));
  }
}

/**
 * Put the bench in front of the household. The one action in this file whose effect is
 * visible outside the console.
 *
 * The screen runs again inside the transaction, so what the operator saw a minute ago
 * does not decide who reaches a client. See publishBench.
 */
export async function publishBenchAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const caseId = uuid.parse(form.get('caseId'));
    const providerIds = form.getAll('providerId').map((v) => uuid.parse(v));
    const note = z.string().trim().max(500, 'Keep the note short.').optional()
      .parse(form.get('note') || undefined);
    const result = await publishBench(ctx, { caseId, providerIds, note });
    revalidatePath(`/cases/${caseId}`);
    revalidatePath(`/match/${caseId}`);
    revalidatePath('/today');
    return {
      ok: result.replaced > 0
        ? `${result.count} put in front of the household. The previous bench was withdrawn.`
        : `${result.count} put in front of the household.`,
    };
  } catch (err) {
    return fail(messageOf(err));
  }
}

export async function withdrawBenchAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const shortlistId = uuid.parse(form.get('shortlistId'));
    const caseId = uuid.parse(form.get('caseId'));
    const reason = z.string().trim().min(3, 'Record why.').parse(form.get('reason'));
    await withdrawBench(ctx, shortlistId, reason);
    revalidatePath(`/cases/${caseId}`);
    revalidatePath(`/match/${caseId}`);
    return { ok: 'Bench withdrawn. The household no longer sees it.' };
  } catch (err) {
    return fail(messageOf(err));
  }
}

/**
 * Close a request that is not becoming a referral. The two outcomes record what happened,
 * and neither is a judgment about the provider — nothing here reaches their record.
 */
export async function resolveRequestAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const requestId = uuid.parse(form.get('requestId'));
    const outcome = z.enum(['declined_by_household', 'withdrawn']).parse(form.get('outcome'));
    const note = z.string().trim().min(3, 'Record what was said.').parse(form.get('note'));
    await resolveRequest(ctx, requestId, outcome, note);
    revalidatePath('/requests');
    revalidatePath('/today');
    const caseId = form.get('caseId');
    if (typeof caseId === 'string' && caseId) revalidatePath(`/cases/${caseId}`);
    return {
      ok: outcome === 'declined_by_household'
        ? 'Recorded: the household decided against it.'
        : 'Recorded: not going ahead.',
    };
  } catch (err) {
    return fail(messageOf(err));
  }
}

/**
 * Portal access. The four actions below are the only way an address gains or loses the
 * ability to sign in to a portal, and each one records who did it.
 *
 * The issued link comes back in `copy` and goes nowhere else — not to the log, not to the
 * audit diff. Until a mail provider is wired, the operator sends it.
 */
/**
 * Record that a household agreed to something.
 *
 * Never inferred — not from them having come through a partner, not as a default on a
 * form. The row names who in the family gave it, because the question a year later is
 * who agreed and when.
 */
export async function recordConsentAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const parsed = z.object({
      householdId: uuid,
      caseId: uuid.optional(),
      kind: z.enum(CONSENT_KINDS),
      grantedBy: z.string().trim().min(2, 'Name the person who agreed.'),
      scopeNote: z.string().trim().optional(),
    }).parse({
      householdId: form.get('householdId'),
      caseId: form.get('caseId') || undefined,
      kind: form.get('kind'),
      grantedBy: form.get('grantedBy'),
      scopeNote: form.get('scopeNote') || undefined,
    });

    await recordConsent(ctx, parsed);
    if (parsed.caseId) revalidatePath(`/cases/${parsed.caseId}`);
    return { ok: 'Recorded.' };
  } catch (err) {
    return fail(messageOf(err));
  }
}

export async function revokeConsentAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const consentId = uuid.parse(form.get('consentId'));
    const caseId = form.get('caseId');
    const reason = z.string().trim().min(3, 'Record what they said.')
      .parse(form.get('reason'));
    await revokeConsent(ctx, consentId, reason);
    if (typeof caseId === 'string' && caseId) revalidatePath(`/cases/${caseId}`);
    return { ok: 'Withdrawn. Anything that depended on it is no longer published.' };
  } catch (err) {
    return fail(messageOf(err));
  }
}

/**
 * Post a fee schedule. § 1812.527.
 *
 * Never an edit. A schedule is posted and superseded, because the embargo exists so
 * terms cannot change under somebody mid-engagement and an editable row would make
 * the posted date a claim rather than a record.
 */
export async function postFeeScheduleAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const parsed = z.object({
      maxFeePct: z.coerce.number(),
      paymentTerms: z.string().trim().min(3, 'Say what the payment terms are.'),
      body: z.string().trim().min(20, 'The schedule cannot be a sentence fragment.'),
      effectiveFrom: isoDate,
    }).parse({
      maxFeePct: form.get('maxFeePct'),
      paymentTerms: form.get('paymentTerms'),
      body: form.get('body'),
      effectiveFrom: form.get('effectiveFrom'),
    });

    const result = await postFeeSchedule(ctx, parsed);
    revalidatePath('/compliance');
    revalidatePath('/roster');
    return {
      ok: `Posted as version ${result.version}. Give it to every nurse on the roster `
        + 'and record that you did — the statute is about what they were given.',
    };
  } catch (err) {
    return fail(messageOf(err));
  }
}

/**
 * Record that a nurse was given it.
 *
 * "Before the interview" is asked rather than assumed: a delivery recorded as after is
 * the evidence of a gap, and a form that only accepts the compliant answer produces a
 * clean record of something that did not happen.
 */
export async function recordFeeDeliveryAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const parsed = z.object({
      providerId: uuid,
      scheduleId: uuid,
      deliveredOn: isoDate,
      beforeInterview: z.enum(['yes', 'no']),
    }).parse({
      providerId: form.get('providerId'),
      scheduleId: form.get('scheduleId'),
      deliveredOn: form.get('deliveredOn'),
      beforeInterview: form.get('beforeInterview'),
    });

    await recordFeeScheduleDelivery(ctx, {
      ...parsed,
      beforeInterview: parsed.beforeInterview === 'yes',
    });
    revalidatePath('/compliance');
    revalidatePath(`/roster/${parsed.providerId}`);
    return {
      ok: parsed.beforeInterview === 'yes'
        ? 'Recorded, before the interview.'
        : 'Recorded — and noted as after the interview, which § 1812.527 asks you to '
          + 'do before.',
    };
  } catch (err) {
    return fail(messageOf(err));
  }
}

/**
 * Put an applicant on the roster.
 *
 * They arrive inactive with no credentials, so nothing about this makes them
 * referable — which is the whole safeguard. What they claimed about their own licence
 * is a claim until somebody checks it against the body that issued it.
 */
export async function onboardApplicantAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const parsed = z.object({
      applicationId: uuid,
      fullName: z.string().trim().min(2, 'Give them a name.'),
      type: z.enum(['RN', 'LVN', 'CNA', 'HCA', 'companion']),
      phone: z.string().trim().optional(),
      email: z.string().trim().optional(),
      licenseNumber: z.string().trim().optional(),
      transports: z.string().optional(),
      notes: z.string().trim().optional(),
    }).parse({
      applicationId: form.get('applicationId'),
      fullName: form.get('fullName'),
      type: form.get('type'),
      phone: form.get('phone') || undefined,
      email: form.get('email') || undefined,
      licenseNumber: form.get('licenseNumber') || undefined,
      transports: form.get('transports') || undefined,
      notes: form.get('notes') || undefined,
    });

    const list = (name: string) => form.getAll(name)
      .map((v) => String(v).trim()).filter(Boolean);

    const result = await onboardApplicant(ctx, {
      ...parsed,
      transports: parsed.transports === 'yes',
      areas: list('areas'),
      languages: list('languages'),
      specialties: list('specialties'),
    });

    revalidatePath('/applications');
    revalidatePath('/roster');
    return {
      ok: 'On the roster, inactive and with nothing verified. Record their documents '
        + 'on the roster screen, then make them active.',
      copy: { label: 'Their record', text: `/roster/${result.providerId}` },
    };
  } catch (err) {
    return fail(messageOf(err));
  }
}

export async function declineApplicantAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const applicationId = uuid.parse(form.get('applicationId'));
    const reason = z.string().trim().min(3, 'Record why.').parse(form.get('reason'));
    await declineApplicant(ctx, applicationId, reason);
    revalidatePath('/applications');
    return { ok: 'Recorded.' };
  } catch (err) {
    return fail(messageOf(err));
  }
}

/**
 * Turn an enquiry into a household and its first case.
 *
 * The one place a household is created. What the operator types is what the registry
 * believes after speaking to them; the enquiry row is left exactly as the family typed
 * it, and `inquiries.household_id` joins the two.
 */
export async function convertInquiryAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const parsed = z.object({
      inquiryId: uuid,
      displayName: z.string().trim().min(2, 'Give the household a name to go by.'),
      dmName: z.string().trim().min(2, 'Name the person engaging care.'),
      dmRelationship: z.string().trim().optional(),
      dmPhone: z.string().trim().optional(),
      dmEmail: z.string().trim().optional(),
      crName: z.string().trim().optional(),
      crArea: z.string().trim().min(2, 'Say which area they are in.'),
      care: z.enum([
        'companion', 'personal_care', 'skilled_nursing', 'post_surgical',
        'overnight_newborn', 'respite', 'hospice_support',
      ]),
      urgency: z.enum(['discharge', 'same_day', 'next_day', 'routine']),
      paymentMethod: z.enum(['private', 'ltc_policy', 'va', 'other']),
      needsNote: z.string().trim().optional(),
    }).parse({
      inquiryId: form.get('inquiryId'),
      displayName: form.get('displayName'),
      dmName: form.get('dmName'),
      dmRelationship: form.get('dmRelationship') || undefined,
      dmPhone: form.get('dmPhone') || undefined,
      dmEmail: form.get('dmEmail') || undefined,
      crName: form.get('crName') || undefined,
      crArea: form.get('crArea'),
      care: form.get('care'),
      urgency: form.get('urgency'),
      paymentMethod: form.get('paymentMethod'),
      needsNote: form.get('needsNote') || undefined,
    });

    const result = await convertInquiry(ctx, parsed);
    revalidatePath('/intake');
    revalidatePath('/today');
    revalidatePath('/cases');
    return {
      ok: `Opened as a case. Their record is at /cases/${result.caseId}.`,
    };
  } catch (err) {
    return fail(messageOf(err));
  }
}

/**
 * Close an enquiry with no household behind it. Counted rather than deleted: turn-aways
 * are part of the baseline the business is measured against.
 */
export async function turnAwayInquiryAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const inquiryId = uuid.parse(form.get('inquiryId'));
    const reason = z.string().trim().min(3, 'Record why.').parse(form.get('reason'));
    await turnAwayInquiry(ctx, inquiryId, reason);
    revalidatePath('/intake');
    revalidatePath('/today');
    return { ok: 'Recorded, and counted as a turn-away.' };
  } catch (err) {
    return fail(messageOf(err));
  }
}

/**
 * Attach a referral that arrived from the public form to the partner who sent it.
 *
 * Deliberately an operator's decision. The email on the form is typed by whoever filled
 * it in, and `partner_id` is what decides who may read the outcome later — so a match
 * on that address is offered as a suggestion and never applied on its own.
 */
export async function attachReferralAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const inquiryId = uuid.parse(form.get('inquiryId'));
    const partnerId = uuid.parse(form.get('partnerId'));
    const { partnerName } = await attachReferralToPartner(ctx, inquiryId, partnerId);
    revalidatePath('/partners');
    revalidatePath('/today');
    return {
      ok: `Attached to ${partnerName}. They can see it on their own page now, and the `
        + 'outcome once the family says we may share it.',
    };
  } catch (err) {
    return fail(messageOf(err));
  }
}

const DOCUMENT_KIND = z.enum([
  'credential', 'registry_agreement', 'written_notice', 'written_statement',
  'nurse_disclosure', 'correspondence', 'other',
]);

function documentSubject(form: FormData): Subject {
  const kind = z.enum(['provider', 'household', 'case']).parse(form.get('subjectKind'));
  return { kind, id: uuid.parse(form.get('subjectId')) } as Subject;
}

function revalidateDocumentSubject(subject: Subject): void {
  if (subject.kind === 'provider') revalidatePath(`/roster/${subject.id}`);
  if (subject.kind === 'case') revalidatePath(`/cases/${subject.id}`);
  if (subject.kind === 'household') revalidatePath('/cases');
}

/**
 * File a document.
 *
 * `visible_to_subject` is an explicit, un-prechecked box and defaults to off: filing
 * something is not the same as showing it to the family, and the operator's diligence
 * record is not theirs to read (I12).
 */
export async function fileDocumentAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const subject = documentSubject(form);
    const kind = DOCUMENT_KIND.parse(form.get('kind')) as DocumentKind;
    const note = z.string().trim().max(300).optional().parse(form.get('note') || undefined);
    const credentialId = form.get('credentialId')
      ? uuid.parse(form.get('credentialId'))
      : undefined;

    const upload = form.get('file');
    if (!(upload instanceof File) || upload.size === 0) {
      return fail('Choose a file.');
    }
    const bytes = Buffer.from(await upload.arrayBuffer());

    const result = await fileDocument(ctx, {
      subject,
      kind,
      filename: upload.name,
      contentType: upload.type,
      bytes,
      note,
      credentialId,
      visibleToSubject: form.get('visibleToSubject') === 'yes',
    });

    revalidateDocumentSubject(subject);
    return {
      ok: result.duplicateOf
        ? 'Filed. The same file is already on this record — both are kept.'
        : 'Filed.',
      copy: {
        label: `SHA-256 of ${upload.name}`,
        text: result.sha256Hex,
      },
    };
  } catch (err) {
    return fail(messageOf(err));
  }
}

export async function setDocumentVisibilityAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const subject = documentSubject(form);
    const documentId = uuid.parse(form.get('documentId'));
    const visible = form.get('visible') === 'yes';
    await setDocumentVisibility(ctx, documentId, visible);
    revalidateDocumentSubject(subject);
    return { ok: visible ? 'They can see it now.' : 'No longer shared with them.' };
  } catch (err) {
    return fail(messageOf(err));
  }
}

/**
 * Drop the bytes and keep the record. The only destructive act in this console, and it
 * exists because append-only cannot un-leak a document filed against the wrong family.
 */
export async function redactDocumentAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const subject = documentSubject(form);
    const documentId = uuid.parse(form.get('documentId'));
    const reason = z.string().trim().min(3, 'Record why.').parse(form.get('reason'));
    await redactDocument(ctx, documentId, reason);
    revalidateDocumentSubject(subject);
    return { ok: 'Redacted. The file is gone; the record that it existed is not.' };
  } catch (err) {
    return fail(messageOf(err));
  }
}

/**
 * Add a referral partner. A name, an organisation and a way to reach them.
 *
 * There is deliberately no amount, rate, percentage or balance in this form, and none
 * should be added: § 1812.531 forbids a nurses' registry from splitting a fee, and what
 * a partner may be compensated for at all is COUNSEL.md question 3.
 */
export async function addPartnerAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const parsed = z.object({
      name: z.string().trim().min(2, 'Give them a name.'),
      org: z.string().trim().optional(),
      role: z.string().trim().optional(),
      phone: z.string().trim().optional(),
      email: z.string().trim().email('That is not an email address.').optional(),
      notes: z.string().trim().optional(),
    }).parse({
      name: form.get('name'),
      org: form.get('org') || undefined,
      role: form.get('role') || undefined,
      phone: form.get('phone') || undefined,
      email: form.get('email') || undefined,
      notes: form.get('notes') || undefined,
    });
    await addPartner(ctx, parsed);
    revalidatePath('/partners');
    return { ok: `${parsed.name} added. Give them access when you are ready.` };
  } catch (err) {
    return fail(messageOf(err));
  }
}

/**
 * Send the link, and say plainly which happened.
 *
 * The link is shown on screen whichever way this goes. The operator issued it
 * deliberately and may want to send it themselves with a sentence of their own — and
 * with no provider configured, handing it over is the only way it reaches anybody.
 *
 * Unlike the public sign-in form, saying "we could not send it" here leaks nothing: the
 * operator is authenticated, chose the address, and is the person who has to do
 * something about it.
 */
async function mailLink(
  kind: PortalSubjectKind, email: string, url: string, expiresAt: string,
): Promise<string> {
  if (!mailConfigured()) return 'No mail provider is configured, so send them this link.';

  const what = kind === 'partner' ? 'the referral screen' : 'your own screen';
  const outcome = await sendMail({
    to: email,
    subject: 'Your sign-in link',
    text:
      `Here is your link to ${what}.\n\n${url}\n\n`
      + `It works once and expires on ${expiresAt.slice(0, 10)}. `
      + 'If you were not expecting this, nothing has happened and you can ignore it.',
  });

  return outcome.delivered
    ? `Sent to ${email}.`
    : `It could not be sent (${outcome.reason}) — send them this link.`;
}

function subjectKind(form: FormData): PortalSubjectKind {
  const kind = form.get('kind');
  if (!isPortalSubjectKind(kind)) throw new AccessError('Unknown portal.');
  return kind;
}

function revalidateSubject(kind: PortalSubjectKind, subjectId: string | null): void {
  if (kind === 'household' && subjectId) revalidatePath(`/cases/${subjectId}`);
  if (kind === 'provider' && subjectId) revalidatePath(`/roster/${subjectId}`);
  if (kind === 'partner') revalidatePath('/partners');
}

export async function grantAccessAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const kind = subjectKind(form);
    const subjectId = uuid.parse(form.get('subjectId'));
    const email = z.string().trim().email('That is not an email address.')
      .parse(form.get('email'));
    const displayName = z.string().trim().min(2, 'Give the person a name.')
      .parse(form.get('displayName'));

    const result = await grantPortalAccess(ctx, { kind, subjectId, email, displayName });
    revalidateSubject(kind, subjectId);
    const sent = await mailLink(kind, email, result.url, result.expiresAt);
    return {
      ok: (result.existing
        ? `A new link for ${email}. The previous one no longer works.`
        : `${email} now has access.`) + ' ' + sent,
      copy: {
        label: `Sign-in link for ${email} — works once, expires ${result.expiresAt.slice(0, 10)}`,
        text: result.url,
      },
    };
  } catch (err) {
    return fail(messageOf(err));
  }
}

export async function reissueLinkAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const userId = uuid.parse(form.get('userId'));
    const result = await reissuePortalLink(ctx, userId);
    const sent = await mailLink(result.kind, result.email, result.url, result.expiresAt);
    return {
      ok: `New link issued. The previous one no longer works. ${sent}`,
      copy: {
        label: `Sign-in link — works once, expires ${result.expiresAt.slice(0, 10)}`,
        text: result.url,
      },
    };
  } catch (err) {
    return fail(messageOf(err));
  }
}

export async function revokeAccessAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const kind = subjectKind(form);
    const userId = uuid.parse(form.get('userId'));
    const reason = z.string().trim().min(3, 'Record why.').parse(form.get('reason'));
    await revokePortalAccess(ctx, userId, reason);
    revalidateSubject(kind, (form.get('subjectId') as string | null) ?? null);
    return { ok: 'Access withdrawn. Any open session is already gone.' };
  } catch (err) {
    return fail(messageOf(err));
  }
}

export async function restoreAccessAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const kind = subjectKind(form);
    const userId = uuid.parse(form.get('userId'));
    const reason = z.string().trim().min(3, 'Record why.').parse(form.get('reason'));
    await restorePortalAccess(ctx, userId, reason);
    revalidateSubject(kind, (form.get('subjectId') as string | null) ?? null);
    return { ok: 'Access restored. Issue a link when you are ready.' };
  } catch (err) {
    return fail(messageOf(err));
  }
}

/**
 * The referral. The spoken disclosure confirmation is a required, un-prechecked checkbox
 * and the recipient's name is required. There is no skip path and no "record later".
 */
export async function makeReferralAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { operator, ctx } = await requireOperator();
  try {
    const parsed = z.object({
      caseId: uuid,
      providerId: uuid,
      disclosedTo: z.string().trim().min(2, 'Name the person the disclosure was given to.'),
      method: z.enum(['phone', 'in_person']),
      confirm: z.literal('yes', {
        errorMap: () => ({ message: 'Confirm that the spoken disclosure was given.' }),
      }),
      note: z.string().trim().optional(),
      fromRequestId: uuid.optional(),
    }).parse({
      caseId: form.get('caseId'),
      providerId: form.get('providerId'),
      disclosedTo: form.get('disclosedTo'),
      method: form.get('method'),
      confirm: form.get('confirm'),
      note: form.get('note') ?? undefined,
      fromRequestId: form.get('fromRequestId') || undefined,
    });

    const result = await makeReferral(ctx, {
      caseId: parsed.caseId,
      providerId: parsed.providerId,
      disclosedTo: parsed.disclosedTo,
      disclosedBy: operator.displayName,
      method: parsed.method,
      spokenDisclosureGiven: true,
      note: parsed.note,
      fromRequestId: parsed.fromRequestId,
    });

    revalidatePath(`/cases/${parsed.caseId}`);
    revalidatePath(`/match/${parsed.caseId}`);
    revalidatePath('/today');
    revalidatePath('/requests');
    revalidatePath('/compliance');
    return { ok: `Referral recorded. Written statement due ${result.writtenDueOn}.` };
  } catch (err) {
    return fail(messageOf(err));
  }
}

export async function markWrittenSentAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { operator, ctx } = await requireOperator();
  try {
    const parsed = z.object({
      disclosureId: uuid,
      sentOn: isoDate,
      method: z.string().trim().min(2, 'Say how it was sent.'),
      caseId: uuid,
    }).parse({
      disclosureId: form.get('disclosureId'),
      sentOn: form.get('sentOn'),
      method: form.get('method'),
      caseId: form.get('caseId'),
    });

    const upload = form.get('sentStatement');
    const sentStatement = upload instanceof File && upload.size > 0
      ? {
        filename: upload.name,
        contentType: upload.type,
        bytes: Buffer.from(await upload.arrayBuffer()),
      }
      : undefined;

    await markWrittenStatementSent(
      ctx, parsed.disclosureId, parsed.sentOn, parsed.method, operator.displayName,
      sentStatement,
    );
    revalidatePath(`/cases/${parsed.caseId}`);
    revalidatePath('/today');
    revalidatePath('/compliance');
    return {
      ok: sentStatement
        ? 'Recorded as sent, with a copy of what went out.'
        : 'Written statement recorded as sent. No copy was attached, so the record '
          + 'says it was sent and cannot produce it.',
    };
  } catch (err) {
    return fail(messageOf(err));
  }
}

/**
 * The § 1812.533(b)(4) residence disclosure, recorded as delivered.
 *
 * A different obligation from the § 1812.5095(f) written statement above, and the timing
 * is why it has its own form: the written statement is due within three California
 * business days AFTER the referral, and this one must reach the patient BEFORE care
 * begins. It is a precondition, so recording it is a step in making the referral work
 * rather than closing one out.
 *
 * Until core 0027 the flag this satisfies was never set by anything, so there was
 * nothing to record and no screen to record it on. Arming the gate without this form
 * would have left an operator unable to engage a nurse at all.
 */
export async function markNurseDisclosureDeliveredAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { operator, ctx } = await requireOperator();
  try {
    const parsed = z.object({
      disclosureId: uuid,
      deliveredOn: isoDate,
      method: z.string().trim().min(2, 'Say how it was delivered.'),
      caseId: uuid,
    }).parse({
      disclosureId: form.get('disclosureId'),
      deliveredOn: form.get('deliveredOn'),
      method: form.get('method'),
      caseId: form.get('caseId'),
    });

    await markNurseDisclosureDelivered(
      ctx, parsed.disclosureId, parsed.deliveredOn, parsed.method, operator.displayName);
    revalidatePath(`/cases/${parsed.caseId}`);
    revalidatePath('/today');
    revalidatePath('/compliance');
    return {
      ok: 'Residence disclosure recorded as delivered. The engagement can be entered now.',
    };
  } catch (err) {
    return fail(messageOf(err));
  }
}

/**
 * The § 1812.533(b)(4) complaint contacts, recorded as delivered.
 *
 * The third § 1812.533(b)(4) form on this screen and the one that had no form at all:
 * `complaint_contacts_sent_on` has existed since migration 0004 and nothing in this
 * product ever wrote it, while CCN-external read it to tell the household whether they
 * had the document. That panel said "due" for every household, permanently.
 *
 * No `method` field, deliberately, and this is the one place it differs from the
 * residence disclosure above. That column does not exist: migration 0004 gave the
 * residence disclosure a `nurse_disclosure_method` and gave this one only a date. Adding
 * a method here would mean a migration, and inventing a column to hold a fact nobody has
 * asked for is how a schema fills up with fields nothing writes — which is the defect
 * this whole action exists to repair.
 */
export async function markComplaintContactsDeliveredAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { operator, ctx } = await requireOperator();
  try {
    const parsed = z.object({
      disclosureId: uuid,
      deliveredOn: isoDate,
      caseId: uuid,
    }).parse({
      disclosureId: form.get('disclosureId'),
      deliveredOn: form.get('deliveredOn'),
      caseId: form.get('caseId'),
    });

    await markComplaintContactsDelivered(
      ctx, parsed.disclosureId, parsed.deliveredOn, operator.displayName);
    revalidatePath(`/cases/${parsed.caseId}`);
    revalidatePath('/compliance');
    return { ok: 'Complaint contacts recorded as delivered.' };
  } catch (err) {
    return fail(messageOf(err));
  }
}

/**
 * What came of a referral. § 8: this is the start of the engagement clock, and the only
 * thing that sets cases.primary_provider_id.
 *
 * I4: every option is something the household or the provider did. There is no outcome
 * here for the registry ending a relationship, and adding one would be an invariant
 * change, not a new enum member.
 */
const REFERRAL_OUTCOMES = [
  'engaged', 'declined_by_household', 'declined_by_provider', 'no_response',
] as const;

export async function recordReferralOutcomeAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { operator, ctx } = await requireOperator();
  try {
    const parsed = z.object({
      referralId: uuid,
      caseId: uuid,
      outcome: z.enum(REFERRAL_OUTCOMES, {
        errorMap: () => ({ message: 'Choose what came of the referral.' }),
      }),
      note: z.string().trim().optional(),
    }).parse({
      referralId: form.get('referralId'),
      caseId: form.get('caseId'),
      outcome: form.get('outcome'),
      note: form.get('note') ?? undefined,
    });

    const result = await recordReferralOutcome(ctx, {
      referralId: parsed.referralId,
      outcome: parsed.outcome,
      note: parsed.note,
      actor: operator.displayName,
    });

    revalidatePath(`/cases/${parsed.caseId}`);
    revalidatePath('/cases');
    revalidatePath(`/roster/${result.providerId}`);
    revalidatePath('/roster');
    revalidatePath('/today');
    return {
      ok: result.engaged
        ? 'Engagement recorded. The provider is now this case\u2019s primary.'
        : 'Outcome recorded. No engagement was started.',
    };
  } catch (err) {
    return fail(messageOf(err));
  }
}

const END_REASONS = [
  'moved_to_direct_arrangement', 'care_no_longer_needed', 'hospitalized',
  'moved_to_facility', 'deceased', 'cost', 'household_dissatisfied',
  'provider_unavailable', 'moved_to_another_agency', 'other',
] as const;

/**
 * I4: only the household ending the engagement, the provider declining, or a mutual end.
 * § 8: the reason comes from a fixed list and is required, because as free text it would
 * be left blank and the leakage number would not exist.
 */
export async function endEngagementAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { operator, ctx } = await requireOperator();
  try {
    const parsed = z.object({
      caseId: uuid,
      endedBy: z.enum(['household', 'provider', 'mutual']),
      endReason: z.enum(END_REASONS),
      endedOn: isoDate,
      note: z.string().trim().optional(),
    }).parse({
      caseId: form.get('caseId'),
      endedBy: form.get('endedBy'),
      endReason: form.get('endReason'),
      endedOn: form.get('endedOn'),
      note: form.get('note') ?? undefined,
    });

    await endEngagement(ctx, { ...parsed, actor: operator.displayName });
    revalidatePath(`/cases/${parsed.caseId}`);
    revalidatePath('/cases');
    revalidatePath('/today');
    return { ok: 'Engagement recorded as ended.' };
  } catch (err) {
    return fail(messageOf(err));
  }
}

/**
 * Reviewing a credential submission. Migration 0008.
 *
 * Note what this form does NOT do: it takes no default from the submission. The expiry
 * and the verification source are typed by the operator from what they checked against
 * the issuing body, and `identifier` is re-keyed rather than carried over. A provider's
 * assertion about their own document is not evidence — prefilling these would give the
 * provider back, through the form, the write that 0008 took away from them.
 */
export async function acceptSubmissionAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const parsed = z.object({
      submissionId: uuid,
      identifier: z.string().trim().optional(),
      issuedOn: isoDate.optional().or(z.literal('')),
      expiresOn: isoDate.optional().or(z.literal('')),
      verifiedOn: isoDate,
      verificationSource: z.string().trim().min(3, 'Say how it was verified.'),
      reviewNote: z.string().trim().optional(),
      // § 1812.528. Present on the form only for a nursing licence, where the
      // `nurse_license_inspected` CHECK makes it mandatory.
      inspectedExpiryNoted: isoDate.optional().or(z.literal('')),
      inspectedOn: isoDate.optional().or(z.literal('')),
    }).parse({
      submissionId: form.get('submissionId'),
      identifier: form.get('identifier') ?? undefined,
      issuedOn: form.get('issuedOn') ?? '',
      expiresOn: form.get('expiresOn') ?? '',
      verifiedOn: form.get('verifiedOn'),
      verificationSource: form.get('verificationSource'),
      reviewNote: form.get('reviewNote') ?? undefined,
      inspectedExpiryNoted: form.get('inspectedExpiryNoted') ?? '',
      inspectedOn: form.get('inspectedOn') ?? '',
    });

    const result = await acceptSubmission(ctx, {
      submissionId: parsed.submissionId,
      identifier: parsed.identifier || null,
      issuedOn: parsed.issuedOn || null,
      expiresOn: parsed.expiresOn || null,
      verifiedOn: parsed.verifiedOn,
      verificationSource: parsed.verificationSource,
      reviewNote: parsed.reviewNote || null,
      inspection: parsed.inspectedExpiryNoted
        ? { expiryNoted: parsed.inspectedExpiryNoted, on: parsed.inspectedOn || null }
        : null,
    });

    revalidatePath('/submissions');
    revalidatePath(`/roster/${result.providerId}`);
    revalidatePath('/roster');
    revalidatePath('/compliance');
    revalidatePath('/today');
    return {
      ok: result.renewed
        ? 'Accepted. The credential was renewed from what you verified.'
        : 'Accepted. The credential was recorded from what you verified.',
    };
  } catch (err) {
    return fail(messageOf(err));
  }
}

/** Rejecting writes no credential. Nothing the provider sent changes their standing. */
export async function rejectSubmissionAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const parsed = z.object({
      submissionId: uuid,
      reviewNote: z.string().trim().min(3, 'Record why it was not accepted.'),
    }).parse({
      submissionId: form.get('submissionId'),
      reviewNote: form.get('reviewNote'),
    });

    const result = await rejectSubmission(ctx, parsed);

    revalidatePath('/submissions');
    revalidatePath(`/roster/${result.providerId}`);
    return { ok: 'Rejected. No credential was recorded.' };
  } catch (err) {
    return fail(messageOf(err));
  }
}

/**
 * § 8: record a day the household did not get the care they were expecting.
 *
 * This is the denominator of the capacity measure — whether the operator holds twelve
 * concurrent cases where they held six WITHOUT one of these. It is also the record of a
 * bad day for a particular family, which is why it is audited against them.
 *
 * I7: recording one routes nothing. No corrective workflow, no provider standing
 * changes, nothing reaches anybody's record. It is a measurement, and a measurement that
 * triggers a process stops being recorded honestly.
 */
export async function recordServiceFailureAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const parsed = z.object({
      caseId: uuid,
      kind: z.enum([
        'missed_shift', 'unanswered_discharge_call',
        'lapsed_credential_reached_household', 'no_eligible_provider_available', 'other',
      ]),
      onDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Give the date it happened.'),
      note: z.string().trim().min(3, 'Say what happened, in your own words.'),
    }).parse({
      caseId: form.get('caseId'),
      kind: form.get('kind'),
      onDate: form.get('onDate'),
      note: form.get('note'),
    });

    await recordServiceFailure(ctx, parsed.caseId, parsed.kind, parsed.onDate, parsed.note);

    revalidatePath(`/cases/${parsed.caseId}`);
    revalidatePath('/measure');
    return { ok: 'Recorded. It reaches no provider’s record and starts nothing.' };
  } catch (err) {
    return fail(messageOf(err));
  }
}

/**
 * § 8: a month's billed hours for one case.
 *
 * The leakage leading indicator. Corrections overwrite, because the figure changes when
 * the invoices land — the audit row carries the previous value so a correction reads as
 * a correction rather than as the only number there ever was.
 */
export async function recordMonthHoursAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const parsed = z.object({
      caseId: uuid,
      month: z.string().regex(/^\d{4}-\d{2}$/, 'Pick a month.'),
      hours: z.coerce.number().min(0, 'Hours cannot be negative.'),
    }).parse({
      caseId: form.get('caseId'),
      month: form.get('month'),
      hours: form.get('hours'),
    });

    await recordMonthHours(ctx, parsed.caseId, `${parsed.month}-01`, parsed.hours);

    revalidatePath(`/cases/${parsed.caseId}`);
    revalidatePath('/measure');
    return { ok: `Recorded ${parsed.hours} hours for ${monthLabel(`${parsed.month}-01`)}.` };
  } catch (err) {
    return fail(messageOf(err));
  }
}

/**
 * § 1812.529 — file a correction to a log sheet.
 *
 * Nothing is edited. The correction is a new entry naming what the old one should have
 * said, pointing at it, with a note that is required by a CHECK constraint as well as by
 * the function behind this. Both sheets stay in the register, which is the point: "no
 * false entries" is easier to answer for when nothing can be rewritten.
 */
export async function fileAssignmentCorrectionAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const parsed = z.object({
      entryId: uuid,
      patientName: z.string().trim().min(2, 'Name the patient.'),
      patientAddress: z.string().trim().min(5, 'Give the address care is given at.'),
      attendingPhysician: z.string().trim().min(2, 'Name the attending physician.'),
      serviceFrom: isoDate,
      serviceTo: isoDate.or(z.literal('')),
      feeBasis: z.string().trim().min(3, 'State the fee charged, as it was charged.'),
      note: z.string().trim().min(10, 'Say what was wrong with the original entry.'),
    }).parse({
      entryId: form.get('entryId'),
      patientName: form.get('patientName'),
      patientAddress: form.get('patientAddress'),
      attendingPhysician: form.get('attendingPhysician'),
      serviceFrom: form.get('serviceFrom'),
      serviceTo: form.get('serviceTo') ?? '',
      feeBasis: form.get('feeBasis'),
      note: form.get('note'),
    });

    await fileCorrection(ctx, {
      entryId: parsed.entryId,
      patientName: parsed.patientName,
      patientAddress: parsed.patientAddress,
      attendingPhysician: parsed.attendingPhysician,
      serviceFrom: parsed.serviceFrom,
      serviceTo: parsed.serviceTo || null,
      feeBasis: parsed.feeBasis,
      note: parsed.note,
    });

    revalidatePath('/register');
    return { ok: 'Correction filed. The entry it replaces stays in the register.' };
  } catch (err) {
    return fail(messageOf(err));
  }
}

/**
 * § 1812.529 — file the entry a referral made before the commit check should have had.
 *
 * The facts come from the household record and `created_at` is today, so the register
 * shows the entry as filed late. There is no backdating here, deliberately: a sheet
 * claiming to have been written at the time would be the clearest false entry there is.
 */
export async function fileMissingAssignmentEntryAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const referralId = uuid.parse(form.get('referralId'));
    await fileMissingEntry(ctx, referralId);
    revalidatePath('/register');
    return { ok: 'Entered, dated today. The register shows it was filed late.' };
  } catch (err) {
    return fail(messageOf(err));
  }
}


/**
 * § 1812.533(c) — record an advertisement.
 *
 * `carriedName` and `carriedContact` are required because § 1812.533(b)(2) requires them
 * in the advertisement itself, and the record is the only thing that can show they were
 * there. The validation below asks for a shape; `recordAdvertisement` asks whether they
 * are real, and the database refuses a placeholder regardless.
 */
export async function recordAdvertisementAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const parsed = z.object({
      medium: z.string().trim().min(2, 'Choose where it appeared.'),
      publication: z.string().trim().min(2, 'Name the publication it appeared in.'),
      appearedFrom: isoDate,
      appearedTo: isoDate.or(z.literal('')),
      reference: z.string().trim(),
      carriedName: z.string().trim().min(2, 'Give the name the advertisement carried.'),
      carriedContact: z.string().trim().min(5,
        'Give the address or telephone number it carried — § 1812.533(b)(2) requires one.'),
    }).parse({
      medium: form.get('medium'),
      publication: form.get('publication'),
      appearedFrom: form.get('appearedFrom'),
      appearedTo: form.get('appearedTo') ?? '',
      reference: form.get('reference') ?? '',
      carriedName: form.get('carriedName'),
      carriedContact: form.get('carriedContact'),
    });

    await recordAdvertisement(ctx, {
      medium: parsed.medium,
      publication: parsed.publication,
      appearedFrom: parsed.appearedFrom,
      appearedTo: parsed.appearedTo || null,
      reference: parsed.reference || null,
      carriedName: parsed.carriedName,
      carriedContact: parsed.carriedContact,
    });

    revalidatePath('/advertising');
    return { ok: 'Recorded. The trailing year now accounts for those days.' };
  } catch (err) {
    return fail(messageOf(err));
  }
}

/**
 * An advertisement stops appearing. The one mutation the record permits, and it is
 * permitted once — the day something came down is a fact, not a draft.
 */
export async function withdrawAdvertisementAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const parsed = z.object({ entryId: uuid, on: isoDate })
      .parse({ entryId: form.get('entryId'), on: form.get('on') });
    await withdrawAdvertisement(ctx, parsed.entryId, parsed.on);
    revalidatePath('/advertising');
    return { ok: 'Closed. The entry stays in the record with the day it came down.' };
  } catch (err) {
    return fail(messageOf(err));
  }
}

/** A correction supersedes an entry. The original stays, struck through and legible. */
export async function correctAdvertisementAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const parsed = z.object({
      entryId: uuid,
      appearedFrom: isoDate,
      appearedTo: isoDate.or(z.literal('')),
      reference: z.string().trim(),
      carriedName: z.string().trim().min(2, 'Give the name the advertisement carried.'),
      carriedContact: z.string().trim().min(5, 'Give the address or telephone number.'),
      note: z.string().trim().min(10, 'Say what was wrong with the original entry.'),
    }).parse({
      entryId: form.get('entryId'),
      appearedFrom: form.get('appearedFrom'),
      appearedTo: form.get('appearedTo') ?? '',
      reference: form.get('reference') ?? '',
      carriedName: form.get('carriedName'),
      carriedContact: form.get('carriedContact'),
      note: form.get('note'),
    });

    await correctEntry(ctx, {
      entryId: parsed.entryId,
      appearedFrom: parsed.appearedFrom,
      appearedTo: parsed.appearedTo || null,
      reference: parsed.reference || null,
      carriedName: parsed.carriedName,
      carriedContact: parsed.carriedContact,
      note: parsed.note,
    });

    revalidatePath('/advertising');
    return { ok: 'Correction filed. The entry it replaces stays in the record.' };
  } catch (err) {
    return fail(messageOf(err));
  }
}


/**
 * § 1812.533(b)(1) — publish a rate band.
 *
 * The numbers are validated for shape here and for truthfulness in `postBand`, which
 * refuses only what cannot be true and returns the rest as notes. A band that sits
 * outside what the roster charges is posted with a warning, not refused: the observation
 * is by credential level and the band is by service, and refusing on that gap would be
 * the system claiming knowledge it does not have.
 */
export async function postRateBandAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const money = z.coerce.number()
      .positive('A rate has to be more than nothing.')
      .max(1000, 'That looks like a typo rather than an hourly rate.');

    const parsed = z.object({
      serviceKey: z.string().trim().min(2, 'Choose a service.'),
      level: z.string().trim().min(2, 'Choose a credential level.'),
      low: money,
      high: money,
      effectiveFrom: isoDate,
      note: z.string().trim(),
    }).parse({
      serviceKey: form.get('serviceKey'),
      level: form.get('level'),
      low: form.get('low'),
      high: form.get('high'),
      effectiveFrom: form.get('effectiveFrom'),
      note: form.get('note') ?? '',
    });

    const posted = await postBand(ctx, {
      serviceKey: parsed.serviceKey,
      level: parsed.level,
      low: parsed.low,
      high: parsed.high,
      effectiveFrom: parsed.effectiveFrom,
      note: parsed.note || null,
    });

    revalidatePath('/rates');
    /*
     * The warnings come back with the band and are said here. They do not stop the post
     * — the observation is by credential level and the band is by service — but an
     * operator who publishes a number to the public is entitled to read what the system
     * noticed about it, at the moment it happened rather than in the audit log later.
     */
    if (posted.notes.length > 0) {
      return {
        ok: `Posted, and worth knowing: ${posted.notes.map((n) => n.message).join(' ')}`,
      };
    }
    return { ok: 'Posted. The public pages read this table directly.' };
  } catch (err) {
    return fail(messageOf(err));
  }
}

/**
 * The § 1812.529 facts that live on the household.
 *
 * Optional in the schema and required by the referral, which is the right way round: a
 * household enquires before anybody knows the address, and the gate is at the referral.
 * So every field here may be submitted empty, and the refusals for taking a fact away
 * that a record already stands on are in the query module, with the reasons.
 */
export async function recordHouseholdFactsAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const text = z.string().trim().max(400).optional();
    const parsed = z.object({
      householdId: uuid,
      caseId: uuid,
      crName: text,
      crAge: z.coerce.number().int().min(0, 'An age cannot be negative.')
        .max(120, 'That looks like a typo rather than an age.').optional(),
      crAddress: text,
      crAccessNotes: text,
      physicianName: text,
      physicianPractice: text,
      physicianPhone: text,
      physicianFax: text,
    }).parse({
      householdId: form.get('householdId'),
      caseId: form.get('caseId'),
      crName: form.get('crName') || undefined,
      crAge: form.get('crAge') || undefined,
      crAddress: form.get('crAddress') || undefined,
      crAccessNotes: form.get('crAccessNotes') || undefined,
      physicianName: form.get('physicianName') || undefined,
      physicianPractice: form.get('physicianPractice') || undefined,
      physicianPhone: form.get('physicianPhone') || undefined,
      physicianFax: form.get('physicianFax') || undefined,
    });

    const written = await recordHouseholdFacts(ctx, parsed.householdId, {
      crName: parsed.crName ?? null,
      crAge: parsed.crAge ?? null,
      crAddress: parsed.crAddress ?? null,
      crAccessNotes: parsed.crAccessNotes ?? null,
      physicianName: parsed.physicianName ?? null,
      physicianPractice: parsed.physicianPractice ?? null,
      physicianPhone: parsed.physicianPhone ?? null,
      physicianFax: parsed.physicianFax ?? null,
    });

    revalidatePath(`/cases/${parsed.caseId}`);
    revalidatePath(`/match/${parsed.caseId}`);
    revalidatePath('/register');
    revalidatePath('/today');

    if (written.changed.length === 0) return { ok: 'Nothing had changed.' };
    if (written.notes.length > 0) {
      return { ok: written.notes.map((n) => n.message).join(' ') };
    }
    return { ok: 'Recorded on the household.' };
  } catch (err) {
    return fail(messageOf(err));
  }
}

/** The § 1812.529 facts that live on the case, and the terms read beside them. */
export async function recordCaseTermsAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const parsed = z.object({
      caseId: uuid,
      startsOn: isoDate.optional(),
      endsOn: isoDate.optional(),
      hoursPerWeek: z.coerce.number().int()
        .positive('Hours per week has to be more than nothing.')
        .max(168, 'There are 168 hours in a week.').optional(),
      feePct: z.coerce.number()
        .positive('A fee of nothing is not a fee. Leave it empty until it is agreed.')
        .max(100, 'A fee cannot be more than the whole job cost.').optional(),
      rateAgreed: z.coerce.number()
        .positive('A rate has to be more than nothing.')
        .max(1000, 'That looks like a typo rather than an hourly rate.').optional(),
    }).parse({
      caseId: form.get('caseId'),
      startsOn: form.get('startsOn') || undefined,
      endsOn: form.get('endsOn') || undefined,
      hoursPerWeek: form.get('hoursPerWeek') || undefined,
      feePct: form.get('feePct') || undefined,
      rateAgreed: form.get('rateAgreed') || undefined,
    });

    const written = await recordCaseTerms(ctx, parsed.caseId, {
      startsOn: parsed.startsOn ?? null,
      endsOn: parsed.endsOn ?? null,
      hoursPerWeek: parsed.hoursPerWeek ?? null,
      feePct: parsed.feePct ?? null,
      rateAgreed: parsed.rateAgreed ?? null,
    });

    revalidatePath(`/cases/${parsed.caseId}`);
    revalidatePath(`/match/${parsed.caseId}`);
    revalidatePath('/register');
    revalidatePath('/today');
    revalidatePath('/cases');

    if (written.changed.length === 0) return { ok: 'Nothing had changed.' };
    if (written.notes.length > 0) {
      return { ok: written.notes.map((n) => n.message).join(' ') };
    }
    return { ok: 'Recorded on the case.' };
  } catch (err) {
    return fail(messageOf(err));
  }
}

/**
 * Set the alternates on a case to what the match screen's boxes say.
 *
 * `getAll` rather than `get`: this is a checkbox list, and `get` would take the first
 * box and silently discard the rest — a case recorded with one alternate out of two, on
 * the screen whose whole subject is how thin the bench is.
 *
 * An empty submission is a real instruction. Unticking everybody says this case has no
 * cover, which is a thing an operator may need to record, so it is written rather than
 * treated as a form that forgot to say anything.
 */
export async function recordAlternatesAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const parsed = z.object({
      caseId: uuid,
      providerIds: z.array(uuid).max(8, 'That is a shortlist, not a bench.'),
    }).parse({
      caseId: form.get('caseId'),
      providerIds: form.getAll('providerId').map(String).filter(Boolean),
    });

    const written = await recordAlternates(ctx, parsed.caseId, parsed.providerIds);

    revalidatePath(`/match/${parsed.caseId}`);
    revalidatePath(`/cases/${parsed.caseId}`);
    revalidatePath('/today');
    revalidatePath('/cases');

    if (written.added.length === 0 && written.removed.length === 0) {
      return { ok: 'Nothing had changed.' };
    }

    /*
     * Says which names moved, not just that something did. Every other save on these
     * screens answers "Recorded on the case." and leaves the operator to go and look —
     * and this is the one write whose whole purpose is a count somebody is watching on
     * another screen.
     */
    const parts: string[] = [];
    if (written.added.length > 0) parts.push(`Added ${written.added.join(', ')}`);
    if (written.removed.length > 0) parts.push(`removed ${written.removed.join(', ')}`);
    const short = THIN_BENCH_TARGET - written.standing.length;
    return {
      ok: `${parts.join(', ')}. ${written.standing.length === 0
        ? 'This case now has no alternate recorded.'
        : `Standing as alternates: ${written.standing.join(', ')}.`}${short > 0
        ? ` Still ${short} short of the target of ${THIN_BENCH_TARGET}.`
        : ''}`,
    };
  } catch (err) {
    return fail(messageOf(err));
  }
}

/**
 * Record that a review request went out — work order 04 T58.
 *
 * NO MAIL IS SENT FROM HERE, and that is the state of the whole system rather than a
 * gap in this action: there is no mail provider configured, so every other outbound
 * message in this console is a link or a text the operator copies and sends themselves.
 * This records the fact and renders the registered wording for them to send. When a
 * provider arrives, the send goes through `notifyOperator`'s outbox and this action
 * does not change.
 *
 * THE RECIPIENT KIND IS NOT IN THE FORM. It is derived from the address, in
 * `recordReviewRequest`, by comparing it with the household's own — the same decision
 * the enquiry form's disclosure branch got, and for the same reason: a client-supplied
 * "this is the household contact" is the caller's characterisation of the question the
 * column exists to answer.
 */
export async function recordReviewRequestAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const parsed = z.object({
      caseId: uuid,
      recipientName: z.string().trim().min(1, 'Who is it going to?'),
      recipientEmail: z.string().trim().email('That is not an address we could send to.'),
      overrideReason: z.string().trim().optional(),
    }).parse({
      caseId: form.get('caseId'),
      recipientName: form.get('recipientName'),
      recipientEmail: form.get('recipientEmail'),
      overrideReason: form.get('overrideReason') ?? undefined,
    });

    await recordReviewRequest(ctx, parsed);

    revalidatePath(`/cases/${parsed.caseId}`);
    return {
      ok: 'Recorded. Send the wording above as it stands — it is the registered text, '
        + 'and it is what keeps the request from asking for something we could not '
        + 'publish.',
    };
  } catch (err) {
    return fail(messageOf(err));
  }
}

/**
 * Console access — the grant that lets another person read every household here.
 *
 * NO EMAIL IS SENT FROM THIS ACTION, deliberately, and the screen says so. Granting
 * access and delivering a sign-in link are two acts, and on a deployment with no mail
 * provider the second one cannot happen at all — so an action that tried to do both
 * would either fail halfway, leaving a grant nobody knows about, or report success for
 * something that did not occur. The grant is recorded; the person then asks for their
 * own link from the sign-in page, which is the path that works whether or not mail is
 * configured today.
 */
export async function grantConsoleAccessAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const parsed = z.object({
      email: z.string().trim().email('That is not an address somebody could sign in with.'),
      displayName: z.string().trim().max(120).optional(),
    }).parse({
      email: form.get('email'),
      displayName: form.get('displayName') ?? undefined,
    });

    await grantConsoleAccess(ctx, {
      email: parsed.email,
      displayName: parsed.displayName ?? '',
    });

    revalidatePath('/people');
    return {
      ok: `${parsed.email.trim().toLowerCase()} may now sign in. Tell them to open the `
        + 'sign-in page and ask for a link — the link goes to their address, not to '
        + 'yours, and nothing was sent by this screen.',
    };
  } catch (err) {
    return fail(messageOf(err));
  }
}

export async function withdrawConsoleAccessAction(
  _prev: ActionState | undefined, form: FormData,
): Promise<ActionState> {
  const { ctx } = await requireOperator();
  try {
    const userId = uuid.parse(form.get('userId'));
    await withdrawConsoleAccess(ctx, userId);
    revalidatePath('/people');
    return { ok: 'Access withdrawn, and their sessions ended.' };
  } catch (err) {
    return fail(messageOf(err));
  }
}
