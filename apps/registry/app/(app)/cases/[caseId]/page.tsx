import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { EndReasonValue } from '@h-hallows/core/schema';
import { requireOperator } from '@/lib/operator';
import { getCase } from '@/lib/queries/cases';
import { getProvidersWithStanding } from '@/lib/queries/providers';
import { benchesFor, feedbackForCase } from '@/lib/queries/bench';
import { portalUsersFor } from '@/lib/domain/portalAccess';
import { documentsForCase } from '@/lib/queries/documents';
import {
  CONSENT_KINDS, CONSENT_LABEL, CONSENT_MEANS, consentsFor,
} from '@/lib/queries/consent';
import { Documents } from '@/components/Documents';
import { PortalAccess } from '@/components/PortalAccess';
import { ReviewRequest } from '@/components/ReviewRequest';
import { reviewRequestState } from '@/lib/queries/reviewRequest';
import { dueWording, URGENCY_LABEL } from '@/lib/domain/buckets';
import {
  COMPLAINT_CONTACTS_BLOCKED, complaintContactsPanel,
} from '@/lib/domain/complaintContacts';
import {
  ASSIGNMENT_FIELDS, assignmentMissing, chapter7Applies, civilLA, formatISODate,
} from '@h-hallows/core/domain';
import {
  addNoteAction, endEngagementAction, logCallAction,
  markComplaintContactsDeliveredAction, markNurseDisclosureDeliveredAction,
  markWrittenSentAction,
  recordCaseTermsAction, recordConsentAction, recordHouseholdFactsAction,
  recordMonthHoursAction, recordReferralOutcomeAction, recordServiceFailureAction,
  revokeConsentAction, withdrawBenchAction,
} from '@/app/(app)/actions';
import { measureForCase } from '@/lib/queries/measure';
import { postedFeeMaximum } from '@/lib/queries/statutoryFacts';
import { currentMonthISO, SERVICE_FAILURE_KINDS, SERVICE_FAILURE_LABEL } from '@/lib/metrics';
import { ActionForm, Disclose } from '@/components/ActionForm';
import { CopyBox } from '@/components/CopyBox';
import {
  Banner, CARE_LABEL, Eligibility, Empty, END_REASON_LABEL, Field, formatBlocks,
  monthLabel, Rate, RowLink, Section, shortDate, shortDateTime, STATUS_LABEL,
} from '@/components/ui';

export const dynamic = 'force-dynamic';

const END_REASONS = Object.keys(END_REASON_LABEL) as EndReasonValue[];

export default async function CasePage({
  params,
}: { params: Promise<{ caseId: string }> }) {
  const { caseId } = await params;
  const { ctx } = await requireOperator();
  const now = new Date();
  const found = await getCase(ctx, caseId);
  if (!found) notFound();

  const { kase, timeline, referrals } = found;
  const h = kase.household;
  const todayISO = formatISODate(civilLA(now));
  // The month in California, which is where every one of these hours was worked.
  const thisMonth = currentMonthISO(now).slice(0, 7);

  /*
   * Whether Chapter 7 reaches this case, by the referred provider as well as the care
   * type. It was the care type alone, so a case filed as `companion` with an RN
   * referred on it showed "No log sheet required" and no physician banner — while
   * § 1812.529 and § 1812.524 both applied, and since core 0029 the database refuses
   * the referral without them.
   *
   * The nurse, where there is one: preferred over a non-nurse referral on the same
   * case, because what the record must supply is decided by the strictest person on it.
   */
  const referredType = referrals
    .map((r) => r.providerType)
    .find((t) => chapter7Applies(t as never, kase.care)) ?? null;
  const inChapter7 = chapter7Applies(referredType as never, kase.care);
  const physicianMissing = inChapter7 && !h.physicianName?.trim();

  /*
   * The § 1812.529 facts this record still cannot supply, from the same list the
   * referral transaction refuses on and the match screen reports. Three of them live on
   * the household and two on the case, which is why the section that writes them is one
   * section with two forms rather than a field buried in each.
   */
  const missingFacts = assignmentMissing({
    care: kase.care,
    providerType: referredType as never,
    patientName: h.crName,
    patientAddress: h.crAddress,
    attendingPhysician: h.physicianName,
    startsOn: kase.startsOn,
    feePct: kase.feePct,
  });

  /*
   * Ten independent reads. They ran one after another, which on this screen — the
   * densest in the console — meant the page could not start rendering until the last
   * of six serial round trips came back. Nothing below depends on anything else below.
   */
  const [
    benches, feedback, portalUsers, consents, docs, measure, standing, feeMax,
    review,
  ] = await Promise.all([
    benchesFor(ctx, caseId),
    feedbackForCase(ctx, caseId),
    portalUsersFor(ctx, 'household', h.id),
    consentsFor(ctx, h.id),
    documentsForCase(ctx, caseId, h.id),
    measureForCase(ctx, caseId),
    /*
     * ONE READ FOR THE PRIMARY AND EVERY ALTERNATE. This was one call per provider —
     * each three statements plus an audit write, each its own `withRole` transaction of
     * six round trips. A case with four alternates issued twenty transactions and wanted
     * twenty pooled connections for five rows, against a ceiling of sixteen. The
     * `Promise.all` over the alternates was right and is exactly what turned the latency
     * into a connection problem instead.
     *
     * `getProvidersWithStanding` still writes one audit row per provider that resolved,
     * and still returns nothing for an id that does not, so a dangling alternate renders
     * as it did.
     */
    getProvidersWithStanding(ctx, [
      ...(kase.primaryProviderId ? [kase.primaryProviderId] : []),
      ...kase.alternateProviderIds,
    ], now),
    postedFeeMaximum(),
    // T58. Reads the case's first referral, the household contact and what has already
    // been asked; the verdict it returns is the same pre-check the trigger enforces.
    reviewRequestState(ctx, caseId),
  ]);
  const liveBench = benches.find((b) => !b.withdrawnAt) ?? null;
  const pastBenches = benches.filter((b) => b.withdrawnAt);
  /*
   * The two shapes the rest of this page reads, from the one map. `alternates` keeps its
   * nullable entries in the order `alternateProviderIds` names them, because a dangling
   * id must still render as a dash in the position the household was told about.
   */
  const primary = kase.primaryProviderId
    ? standing.get(kase.primaryProviderId) ?? null
    : null;
  const alternates = kase.alternateProviderIds.map((id) => standing.get(id) ?? null);

  const eligibleAlternates = alternates.filter((a) => a?.eligibility.eligible).length;

  const dmLocal = h.dmTimezone
    ? now.toLocaleString('en-GB', {
        timeZone: h.dmTimezone, hour: '2-digit', minute: '2-digit', weekday: 'short',
      })
    : null;

  return (
    <>
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight">{h.displayName}</h1>
          <p className="mt-0.5 text-xs" style={{ color: 'var(--ink-faint)' }}>
            {CARE_LABEL[kase.care] ?? kase.care} · {STATUS_LABEL[kase.status]} ·{' '}
            {URGENCY_LABEL[kase.urgency]} · opened {shortDate(kase.createdAt.slice(0, 10))}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href={`/match/${kase.id}`} className="btn btn-primary">Build a shortlist</Link>
        </div>
      </div>

      {physicianMissing ? (
        <Banner tone="alert" title="No ordering physician on the household record">
          This is a skilled case. Under Civil Code § 1812.524 it cannot reach referred
          status until an ordering physician is recorded. The database refuses the status
          change, so this is not advisory.{' '}
          <Link href={`/cases/${kase.id}#facts`} className="underline underline-offset-4">
            Record it below
          </Link>.
        </Banner>
      ) : null}

      {kase.status !== 'ended' && (kase.status === 'active' || kase.status === 'referred')
        && eligibleAlternates < 2 ? (
        <Banner tone="note" title="Thin bench">
          {eligibleAlternates === 0
            ? 'No eligible alternate is recorded for this case.'
            : 'One eligible alternate is recorded for this case.'}
          {' '}Two is the target. One illness away from a service failure.
        </Banner>
      ) : null}

      <Section
        title="Household"
        right={
          <Link
            href={`/audit?household=${h.id}`}
            className="text-xs underline underline-offset-4"
            style={{ color: 'var(--ink-faint)' }}
            title="Everything recorded about this household, its cases, its referrals and its documents — reads included."
          >
            Who has looked at this household
          </Link>
        }
      >
        <div className="grid gap-x-6 gap-y-4 px-4 py-4 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="Person engaging care">
            {h.dmName}
            {h.dmRelationship ? (
              <span style={{ color: 'var(--ink-faint)' }}> · {h.dmRelationship}</span>
            ) : null}
          </Field>
          <Field label="Their phone">{h.dmPhone ?? '—'}</Field>
          <Field label="Their email">{h.dmEmail ?? '—'}</Field>
          <Field label="Where they are">
            {h.dmLocation ?? '—'}
            {dmLocal ? (
              <span className="nums block text-xs" style={{ color: 'var(--color-upcoming)' }}>
                their local time now: {dmLocal}
              </span>
            ) : null}
          </Field>
          <Field label="Care recipient">
            {h.crName ?? '—'}{h.crAge ? `, ${h.crAge}` : ''}
          </Field>
          <Field label="Area">{h.crArea}</Field>
          <Field label="Address">{h.crAddress ?? '—'}</Field>
          <Field label="Access notes">{h.crAccessNotes ?? '—'}</Field>
          <Field label="NDA on file">{h.ndaOnFile ? 'Yes' : 'No'}</Field>
          <Field label="Source">{h.source ?? '—'}</Field>
          <Field label="Payment">
            {h.paymentMethod === 'ltc_policy'
              ? `Long-term care policy — ${h.ltcCarrier ?? 'carrier not recorded'}${
                  h.ltcPolicyNumber ? ` · ${h.ltcPolicyNumber}` : ''}`
              : h.paymentMethod === 'va' ? 'VA'
              : h.paymentMethod === 'private' ? 'Private pay' : 'Other'}
          </Field>
          <Field label="Physician of record">
            {h.physicianName ? (
              <>
                {h.physicianName}
                <span className="block text-xs" style={{ color: 'var(--ink-faint)' }}>
                  {[h.physicianPractice, h.physicianPhone, h.physicianFax && `fax ${h.physicianFax}`]
                    .filter(Boolean).join(' · ')}
                </span>
              </>
            ) : (
              <span style={{ color: physicianMissing ? 'var(--color-expired)' : 'var(--ink-faint)' }}>
                Not recorded
              </span>
            )}
          </Field>
        </div>
      </Section>

      <Section title="Engagement terms">
        <div className="grid gap-x-6 gap-y-4 px-4 py-4 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="Requested pattern" wide>
            <span className="nums">{formatBlocks(kase.schedule)}</span>
          </Field>
          <Field label="Hours per week">{kase.hoursPerWeek ?? '—'}</Field>
          <Field label="Starts">{shortDate(kase.startsOn)}</Field>
          <Field label="Ends">{shortDate(kase.endsOn)}</Field>
          <Field label="Rate agreed">
            <Rate hourly={kase.rateAgreed} notes="Agreed between the household and the provider." />
          </Field>
          <Field label="Referral fee">
            {kase.feePct ? (
              <>
                <span className="nums">{Number(kase.feePct).toFixed(1)}%</span> of job cost
                <span className="block text-xs" style={{ color: 'var(--ink-faint)' }}>
                  charged to the household
                </span>
              </>
            ) : '—'}
          </Field>
          <Field label="Rate band discussed">
            {kase.rateBandLow && kase.rateBandHigh ? (
              <span className="nums">
                ${Number(kase.rateBandLow).toFixed(0)}–${Number(kase.rateBandHigh).toFixed(0)}/hr
              </span>
            ) : '—'}
          </Field>
          <Field label="Language preference">{kase.languagePref ?? 'None stated'}</Field>
          <Field label="Stated needs">
            {kase.adlNeeds.map((a) => a.replace(/_/g, ' ')).join(', ') || '—'}
          </Field>
        </div>
      </Section>

      {/*
        * The writer for the five facts Civil Code § 1812.529 requires a log sheet to
        * state. Three are on the household, two on the case, and until now none of the
        * five had a writer anywhere in the application: `convertInquiry` is the only
        * INSERT into `households` and it names eleven columns, `cr_address` and
        * `physician_name` not among them, and no UPDATE of that table existed. So the
        * match screen printed "Open the case to fill them in" and this screen had
        * nothing to fill them in with. This is that screen.
        */}
      <Section
        id="facts"
        title="The facts a referral needs"
        blurb="Civil Code § 1812.529 requires a permanent log sheet for every
          private duty nursing referral, stating who the patient is, where they live,
          the ordering physician, when service begins and the fee charged. It is refused
          without them, by the database as well as by the screen. Nothing on this form
          has a default: a date or a fee the household never agreed to is the false entry
          the section prohibits."
        /*
         * THREE STATES, BECAUSE AN EMPTY LIST MEANS TWO DIFFERENT THINGS.
         *
         * `assignmentMissing` returns [] for a case that is not skilled, and it is right
         * to: § 1812.529 attaches to a private duty nursing referral, and a companion
         * referral has no attending physician to name. This badge read that [] as
         * success and said "All five on the record" — directly above an empty ORDERING
         * PHYSICIAN field and a household panel reading "Not recorded". Nothing was on
         * the record and nothing needed to be.
         *
         * The badge is otherwise live and accurate, counting down as the fields are
         * filled, which is exactly what made the false one worth fixing: an operator
         * learns to trust it, and then it certifies a statutory record that does not
         * exist. `inChapter7` is already computed above for the physician banner, and
         * reads the referred provider's type as well as the care type: an RN on a
         * companion case is inside § 1812.529, and this badge used to say otherwise.
         */
        right={
          !inChapter7 ? (
            <span className="text-xs" style={{ color: 'var(--ink-faint)' }}>
              No log sheet required
            </span>
          ) : missingFacts.length === 0 ? (
            <span className="text-xs" style={{ color: 'var(--color-ok)' }}>
              All five on the record
            </span>
          ) : (
            <span className="nums text-xs" style={{ color: 'var(--color-expired)' }}>
              {missingFacts.length} of 5 missing
            </span>
          )
        }
      >
        {!inChapter7 ? (
          <p
            className="border-b hair px-4 py-3 text-xs leading-relaxed"
            style={{ color: 'var(--ink-faint)' }}
          >
            The care on this case is not private duty nursing, so § 1812.529 requires no
            log sheet for it and none of the five fields is refused for being blank. The
            forms below still record what is known — the physician, where applicable, is
            also what § 1812.524 asks for before a skilled referral, and the care type on
            a case can change.
          </p>
        ) : missingFacts.length > 0 ? (
          <ul className="border-b hair px-4 py-3 text-xs leading-relaxed">
            {missingFacts.map((f) => {
              const def: { label: string; fix?: string } = ASSIGNMENT_FIELDS[f];
              return (
                <li key={f} className="flex flex-wrap gap-x-2">
                  <span style={{ color: 'var(--color-expired)' }}>
                    {def.label.replace(/^The /, 'The ')}
                  </span>
                  {def.fix ? (
                    <span style={{ color: 'var(--ink-faint)' }}>{def.fix}</span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}

        <div className="border-b hair px-4 py-4">
          <h3 className="mb-0.5 text-xs font-semibold">On the household</h3>
          <p className="mb-3 text-xs leading-relaxed" style={{ color: 'var(--ink-faint)' }}>
            The patient, the address care is given at, and the physician who ordered it.
            A name the register has already stated cannot be emptied here — only
            corrected, and the register has its own way of following a correction.
          </p>
          <ActionForm action={recordHouseholdFactsAction} submitLabel="Record on the household">
            <input type="hidden" name="householdId" value={h.id} />
            <input type="hidden" name="caseId" value={kase.id} />
            <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
              <label className="block">
                <span className="label">Care recipient</span>
                <input type="text" name="crName" className="input mt-1"
                  defaultValue={h.crName ?? ''} autoComplete="off" />
              </label>
              <label className="block">
                <span className="label">Their age</span>
                <input type="number" name="crAge" min="0" max="120" className="input mt-1"
                  defaultValue={h.crAge ?? ''} />
              </label>
              <label className="block lg:col-span-1">
                <span className="label">Address care is given at</span>
                <input type="text" name="crAddress" className="input mt-1"
                  defaultValue={h.crAddress ?? ''} autoComplete="off" />
              </label>
              <label className="block sm:col-span-2 lg:col-span-3">
                <span className="label">Getting in — gate, parking, who is there</span>
                <input type="text" name="crAccessNotes" className="input mt-1"
                  defaultValue={h.crAccessNotes ?? ''} autoComplete="off" />
              </label>
              <label className="block">
                <span className="label">Ordering physician</span>
                <input type="text" name="physicianName" className="input mt-1"
                  defaultValue={h.physicianName ?? ''} autoComplete="off" />
              </label>
              <label className="block">
                <span className="label">Their practice</span>
                <input type="text" name="physicianPractice" className="input mt-1"
                  defaultValue={h.physicianPractice ?? ''} autoComplete="off" />
              </label>
              <label className="block">
                <span className="label">Their phone</span>
                <input type="text" name="physicianPhone" className="input mt-1"
                  defaultValue={h.physicianPhone ?? ''} autoComplete="off" />
              </label>
              <label className="block">
                <span className="label">Their fax</span>
                <input type="text" name="physicianFax" className="input mt-1"
                  defaultValue={h.physicianFax ?? ''} autoComplete="off" />
              </label>
            </div>
          </ActionForm>
        </div>

        <div className="px-4 py-4">
          <h3 className="mb-0.5 text-xs font-semibold">On the case</h3>
          <p className="mb-3 text-xs leading-relaxed" style={{ color: 'var(--ink-faint)' }}>
            When service begins, and the fee. An open end date is the normal kind and is
            left empty — the log sheet states one where the household gave one, and
            ending an engagement is its own record.
          </p>
          <ActionForm action={recordCaseTermsAction} submitLabel="Record on the case">
            <input type="hidden" name="caseId" value={kase.id} />
            <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
              <label className="block">
                <span className="label">Service begins</span>
                <input type="date" name="startsOn" className="input mt-1"
                  defaultValue={kase.startsOn ?? ''} />
              </label>
              <label className="block">
                <span className="label">Service ends, if they gave a date</span>
                <input type="date" name="endsOn" className="input mt-1"
                  defaultValue={kase.endsOn ?? ''} />
              </label>
              <label className="block">
                <span className="label">Hours per week</span>
                <input type="number" name="hoursPerWeek" min="1" max="168"
                  className="input mt-1" defaultValue={kase.hoursPerWeek ?? ''} />
              </label>
              <label className="block">
                <span className="label">Referral fee, % of job cost</span>
                <input type="number" name="feePct" min="0.1" max="100" step="0.1"
                  className="input mt-1"
                  defaultValue={kase.feePct ? Number(kase.feePct) : ''} />
                <span className="mt-0.5 block text-xs" style={{ color: 'var(--ink-faint)' }}>
                  {feeMax
                    ? `The posted schedule, version ${feeMax.version}, states a maximum of `
                      + `${feeMax.maxFeePct}%. Charged to the household, never deducted `
                      + 'from what the provider earns.'
                    : 'No fee schedule is posted. Charged to the household, never deducted '
                      + 'from what the provider earns.'}
                </span>
              </label>
              <label className="block">
                <span className="label">Hourly rate agreed</span>
                <input type="number" name="rateAgreed" min="1" max="1000" step="0.5"
                  className="input mt-1"
                  defaultValue={kase.rateAgreed ? Number(kase.rateAgreed) : ''} />
                <span className="mt-0.5 block text-xs" style={{ color: 'var(--ink-faint)' }}>
                  What the household and the provider settled on, recorded after the fact.
                  Nothing here proposes it.
                </span>
              </label>
            </div>
          </ActionForm>
        </div>
      </Section>

      <Section
        title="Needs, in the household's own words"
        blurb="Recorded as stated. The system does not generate, suggest or template clinical content."
      >
        <p className="whitespace-pre-wrap px-4 py-4 text-sm leading-relaxed">
          {kase.needsProfile ?? 'Not yet recorded.'}
        </p>
      </Section>

      {kase.householdProfile ? (
        <Section
          title="Household profile"
          blurb="Routine, access and preferences. This is what travels to a substitute."
        >
          <div className="px-4 py-4">
            <CopyBox label="Copy for a substitute" text={kase.householdProfile} />
          </div>
        </Section>
      ) : null}

      <Section
        title="Cover"
        blurb={`Primary and alternates. ${eligibleAlternates} of 2 alternates currently eligible.`}
      >
        <div className="scroller">
          <table>
            <thead>
              <tr><th>Role</th><th>Provider</th><th>Type</th><th>Rate</th><th>Standing</th></tr>
            </thead>
            <tbody>
              <tr>
                <td style={{ color: 'var(--ink-faint)' }}>Primary</td>
                <td>
                  {primary
                    ? <RowLink href={`/roster/${primary.provider.id}`}>{primary.provider.fullName}</RowLink>
                    : <span style={{ color: 'var(--ink-faint)' }}>None referred</span>}
                </td>
                <td style={{ color: 'var(--ink-soft)' }}>{primary?.provider.type ?? '—'}</td>
                <td>{primary ? <Rate hourly={primary.provider.rateHourly} /> : '—'}</td>
                <td>
                  {primary ? (
                    <Eligibility
                      eligible={primary.eligibility.eligible}
                      reason={primary.eligibility.reason}
                    />
                  ) : '—'}
                </td>
              </tr>
              {alternates.map((a, i) => (
                <tr key={a?.provider.id ?? i}>
                  <td style={{ color: 'var(--ink-faint)' }}>Alternate</td>
                  <td>
                    {a ? <RowLink href={`/roster/${a.provider.id}`}>{a.provider.fullName}</RowLink> : '—'}
                  </td>
                  <td style={{ color: 'var(--ink-soft)' }}>{a?.provider.type ?? '—'}</td>
                  <td>{a ? <Rate hourly={a.provider.rateHourly} /> : '—'}</td>
                  <td>
                    {a ? <Eligibility eligible={a.eligibility.eligible} reason={a.eligibility.reason} /> : '—'}
                  </td>
                </tr>
              ))}
              {alternates.length === 0 ? (
                <tr>
                  <td style={{ color: 'var(--ink-faint)' }}>Alternate</td>
                  <td colSpan={4} style={{ color: 'var(--color-critical)' }}>
                    None recorded.{' '}
                    <RowLink href={`/match/${kase.id}#cover`}>Record an alternate</RowLink>
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </Section>

      {/*
        * § 3.5. `household_shares_outcome_with_partner()` reads these rows and nothing
        * wrote one, so the partner portal's outcome column was NULL for every referral
        * ever sent — and its promise that "where a family has told us we may share how
        * it went, you will see that here" described something that could not happen.
        *
        * Never inferred. Not from the family having come through a partner, not as a
        * ticked default. The row names who gave it, because the question a year later
        * is who agreed and when.
        */}
      <Section
        title="What the family has agreed we may share"
        blurb="Recorded only when somebody said so, by name. Nothing here is assumed, and withdrawing one leaves the record that it existed."
      >
        <div className="divide-y hair-soft">
          {consents.length === 0 ? (
            <div className="px-4 py-4">
              <Empty>
                Nothing agreed. That is the default and a perfectly ordinary state —
                it means nobody outside the registry learns anything about them.
              </Empty>
            </div>
          ) : (
            <ul className="divide-y hair-soft">
              {consents.map((c) => (
                <li key={c.id} className="px-4 py-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="text-sm font-medium">
                      {CONSENT_LABEL[c.kind] ?? c.kind}
                    </span>
                    <span className="text-xs" style={{
                      color: c.revokedAt ? 'var(--color-expired)' : 'var(--color-ok)',
                    }}>
                      {c.revokedAt
                        ? `withdrawn ${shortDate(c.revokedAt)}`
                        : `agreed by ${c.grantedBy}, ${shortDate(c.grantedAt)}`}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs" style={{ color: 'var(--ink-faint)' }}>
                    {CONSENT_MEANS[c.kind] ?? ''}
                    {c.scopeNote ? ` · ${c.scopeNote}` : null}
                  </p>
                  {!c.revokedAt ? (
                    <div className="mt-2">
                      <Disclose summary="They have changed their mind" tone="quiet">
                        <ActionForm action={revokeConsentAction} submitLabel="Withdraw it">
                          <input type="hidden" name="consentId" value={c.id} />
                          <input type="hidden" name="caseId" value={kase.id} />
                          <label className="label" htmlFor={`rev-${c.id}`}>
                            What they said
                          </label>
                          <input id={`rev-${c.id}`} name="reason" className="input"
                            required />
                          <p className="mt-2 text-[0.6875rem] leading-relaxed"
                            style={{ color: 'var(--ink-faint)' }}>
                            The grant stays on the record and gains a withdrawal date.
                            Anything published under it comes down on its own.
                          </p>
                        </ActionForm>
                      </Disclose>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}

          <div className="px-4 py-4">
            <Disclose summary="Record something they have agreed to">
              <ActionForm action={recordConsentAction} submitLabel="Record it" resetOnSuccess>
                <input type="hidden" name="householdId" value={h.id} />
                <input type="hidden" name="caseId" value={kase.id} />
                <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
                  <div>
                    <label className="label" htmlFor="consent-kind">What they agreed to</label>
                    <select id="consent-kind" name="kind" className="select" required
                      defaultValue="">
                      <option value="" disabled>Choose one</option>
                      {CONSENT_KINDS.map((k) => (
                        <option key={k} value={k}>{CONSENT_LABEL[k]}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="label" htmlFor="consent-by">Who agreed</label>
                    <input id="consent-by" name="grantedBy" className="input" required
                      defaultValue={h.dmName} />
                  </div>
                </div>
                <div className="mt-3">
                  <label className="label" htmlFor="consent-note">
                    Anything they qualified it with
                  </label>
                  <input id="consent-note" name="scopeNote" className="input"
                    placeholder="Optional. Their words." />
                </div>
                <p className="mt-3 text-[0.6875rem] leading-relaxed"
                  style={{ color: 'var(--ink-faint)' }}>
                  Only record what somebody actually said, on a call you had. Telling
                  a partner how it went is the one that reaches outside the registry;
                  it shares that care was arranged and nothing else — not who with, not
                  what it costs, nothing clinical.
                </p>
              </ActionForm>
            </Disclose>
          </div>
        </div>
      </Section>

      <Section
        title="Who can sign in for this family"
        blurb="There is no sign-up. An address reaches the family's own screen only because it was given access here."
      >
        <PortalAccess
          kind="household"
          subjectId={h.id}
          users={portalUsers}
          defaultName={h.dmName}
        />
      </Section>

      {/*
        * T58, after portal access and before what the household can see, because the
        * order on this page follows the arc of the case: give them a way in, ask them
        * how it went, then everything they can read.
        */}
      <Section
        title="Ask them how it went"
        blurb="A public review, addressed to the person who arranged the care. Not before day fourteen, and never about the individual caregiver — I13."
      >
        <ReviewRequest caseId={caseId} state={review} />
      </Section>

      <Section
        title="What the household can see"
        blurb="Their portal shows one bench and the requests they have made against it. Publishing and withdrawing happen on the match screen."
      >
        {!liveBench && pastBenches.length === 0 ? (
          <Empty>
            Nothing has been put in front of this household.{' '}
            <Link href={`/match/${kase.id}`} className="underline underline-offset-4">
              Draw a bench
            </Link>{' '}
            and publish it, and their short list page fills in.
          </Empty>
        ) : (
          <div className="divide-y hair-soft">
            {liveBench ? (
              <div className="px-4 py-4">
                <p className="text-xs" style={{ color: 'var(--ink-faint)' }}>
                  Live since {shortDateTime(liveBench.publishedAt)}, published by{' '}
                  {liveBench.publishedBy}
                  {liveBench.note ? ` · note sent: ${liveBench.note}` : null}
                </p>
                <ul className="mt-3 space-y-2.5">
                  {liveBench.items.map((i) => (
                    <li key={i.providerId}>
                      <div className="flex flex-wrap items-baseline gap-2 text-sm">
                        <RowLink href={`/roster/${i.providerId}`}>{i.providerName}</RowLink>
                        <span className="text-xs" style={{ color: 'var(--ink-soft)' }}>
                          {i.type}
                        </span>
                        {i.providerStatus !== 'active' ? (
                          <span className="text-xs" style={{ color: 'var(--color-expired)' }}>
                            now {i.providerStatus.replace(/_/g, ' ')} on the roster
                          </span>
                        ) : null}
                      </div>
                      {i.requests.length === 0 ? null : (
                        <ul className="mt-1 space-y-1">
                          {i.requests.map((r) => (
                            <li key={r.requestId} className="text-xs"
                              style={{
                                color: r.status === 'pending'
                                  ? 'var(--color-soon)' : 'var(--ink-faint)',
                              }}>
                              asked {shortDateTime(r.requestedAt)} ·{' '}
                              {r.status.replace(/_/g, ' ')}
                              {r.note ? ` · “${r.note}”` : null}
                              {r.status === 'pending' ? (
                                <>
                                  {' · '}
                                  <Link href="/requests" className="underline underline-offset-4">
                                    answer it
                                  </Link>
                                </>
                              ) : null}
                            </li>
                          ))}
                        </ul>
                      )}
                    </li>
                  ))}
                </ul>
                <div className="mt-4">
                  <Disclose summary="Withdraw this bench" tone="quiet">
                    <ActionForm
                      action={withdrawBenchAction}
                      submitLabel="Withdraw it"
                      confirm="The household stops seeing this bench and the providers on it. Continue?"
                    >
                      <input type="hidden" name="shortlistId" value={liveBench.shortlistId} />
                      <input type="hidden" name="caseId" value={kase.id} />
                      <label className="label" htmlFor="bench-withdraw-reason">Why</label>
                      <input id="bench-withdraw-reason" name="reason" className="input"
                        required placeholder="What changed" />
                    </ActionForm>
                  </Disclose>
                </div>
              </div>
            ) : (
              <div className="px-4 py-4">
                <p className="text-sm" style={{ color: 'var(--ink-soft)' }}>
                  No bench is live. The household sees an empty short list.{' '}
                  <Link href={`/match/${kase.id}`} className="underline underline-offset-4">
                    Publish one
                  </Link>
                  .
                </p>
              </div>
            )}

            {pastBenches.length > 0 ? (
              <div className="px-4 py-4">
                <Disclose
                  summary={`${pastBenches.length} withdrawn ${pastBenches.length === 1 ? 'bench' : 'benches'}`}
                  tone="quiet"
                >
                  <ul className="space-y-2 text-xs" style={{ color: 'var(--ink-faint)' }}>
                    {pastBenches.map((b) => (
                      <li key={b.shortlistId}>
                        {shortDateTime(b.publishedAt)} – {shortDateTime(b.withdrawnAt!)} ·{' '}
                        {b.items.map((i) => i.providerName).join(', ')}
                        {b.items.some((i) => i.requests.length > 0) ? (
                          <span>
                            {' · '}
                            {b.items.flatMap((i) => i.requests).length} request(s), kept on
                            the record
                          </span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </Disclose>
              </div>
            ) : null}
          </div>
        )}
      </Section>

      <Section
        id="disclosures"
        title="Referrals and disclosures"
        blurb="Every referral carries the spoken disclosure it was made under. These records are permanent."
      >
        {referrals.length === 0 ? (
          <Empty>No referral has been recorded for this case.</Empty>
        ) : (
          <div className="divide-y hair-soft">
            {referrals.map((r) => (
              <div key={r.id} className="px-4 py-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div>
                    <RowLink href={`/roster/${r.providerId}`}>{r.providerName}</RowLink>
                    <span className="ml-2 text-xs" style={{ color: 'var(--ink-faint)' }}>
                      referred {shortDateTime(r.referredAt)} by {r.referredBy}
                      {r.outcome ? ` · ${r.outcome.replace(/_/g, ' ')}` : ' · no outcome recorded'}
                    </span>
                  </div>
                  <span className="nums text-xs" style={{
                    color: r.writtenSentOn ? 'var(--color-ok)' : 'var(--color-critical)',
                  }}>
                    {r.writtenSentOn
                      ? `written statement sent ${shortDate(r.writtenSentOn)}`
                      : `written statement ${dueWording(r.writtenDueOn, now)}`}
                  </span>
                </div>
                <p className="mt-1 text-xs leading-relaxed" style={{ color: 'var(--ink-soft)' }}>
                  Spoken disclosure given to <strong>{r.disclosedTo}</strong> by{' '}
                  {r.method === 'phone' ? 'phone' : 'in person'} on {shortDateTime(r.disclosedAt)}.
                  Written statement due {shortDate(r.writtenDueOn)} — three California
                  business days, per § 1812.5095(f).
                </p>

                {/*
                  * § 1812.533(b)(4), which is a different obligation from the written
                  * statement above and has the opposite timing: the statement is due
                  * three business days AFTER the referral, and this one must reach the
                  * patient BEFORE care begins. So it is shown first, and it blocks the
                  * engagement rather than aging into a breach.
                  *
                  * The flag is derived from who was referred, so it appears for a nurse
                  * referral and not for any other. Nothing had ever set it before core
                  * 0027 — which meant this form had nothing to show and the gate had
                  * never fired.
                  */}
                {r.nurseDisclosureRequired ? (
                  r.nurseDisclosureSentOn ? (
                    <p className="mt-2 text-xs leading-relaxed"
                      style={{ color: 'var(--color-ok)' }}>
                      Residence disclosure under § 1812.533(b)(4) delivered{' '}
                      {shortDate(r.nurseDisclosureSentOn)}
                      {r.nurseDisclosureMethod ? ` by ${r.nurseDisclosureMethod}` : ''}.
                    </p>
                  ) : (
                    <div className="mt-3 rounded px-3 py-3"
                      style={{ background: 'var(--page)', border: '1px solid var(--line-soft)' }}>
                      <p className="text-xs leading-relaxed"
                        style={{ color: 'var(--color-critical)' }}>
                        <strong>The residence disclosure has not gone out.</strong>{' '}
                        {r.providerName} is a nurse, so Civil Code § 1812.533(b)(4)
                        requires the patient to be told, in their residence, before care
                        begins — not within three days afterwards. This engagement cannot
                        be entered until the delivery is recorded, and the database
                        refuses the status change as well as this screen.
                      </p>
                      <ActionForm
                        action={markNurseDisclosureDeliveredAction}
                        submitLabel="Record the residence disclosure"
                      >
                        <input type="hidden" name="disclosureId" value={r.disclosureId} />
                        <input type="hidden" name="caseId" value={kase.id} />
                        <div className="mt-2 grid gap-x-4 gap-y-3 sm:grid-cols-2">
                          <div>
                            <label className="label" htmlFor={`nurseOn-${r.id}`}>
                              Delivered on
                            </label>
                            <input id={`nurseOn-${r.id}`} name="deliveredOn" type="date"
                              className="input" required defaultValue={todayISO} />
                          </div>
                          <div>
                            <label className="label" htmlFor={`nurseHow-${r.id}`}>How</label>
                            <input id={`nurseHow-${r.id}`} name="method" className="input"
                              required placeholder="in person, phone" />
                          </div>
                        </div>
                        <p className="mt-2 text-[0.6875rem] leading-relaxed"
                          style={{ color: 'var(--ink-faint)' }}>
                          Settable once. There is no correcting this date afterwards, for
                          the same reason as every other delivery fact on this record.
                        </p>
                      </ActionForm>
                    </div>
                  )
                ) : null}

                {/*
                  * § 1812.533(b)(4)'s OTHER document, and the one this product could not
                  * record at all. `complaint_contacts_sent_on` has been in the schema
                  * since migration 0004 and in 0018's allow-list of settable delivery
                  * fields, and nothing ever wrote it — while CCN-external read it to
                  * tell the household whether they had the contacts, so that panel said
                  * "due" for every household from the day it was built.
                  *
                  * The decision about what to show is `complaintContactsPanel`, not a
                  * ternary here, because one of its branches is unreachable today and
                  * must become reachable on its own the day counsel supplies the two
                  * addresses. A control gated on a condition nobody can reach is this
                  * project's most repeated defect; one that stays hidden after the
                  * condition clears is the same defect with the sign flipped. Both
                  * branches are tested in complaintContacts.test.ts without rendering.
                  */}
                {r.nurseDisclosureRequired ? (() => {
                  const panel = complaintContactsPanel(r.complaintContactsSentOn);
                  if (panel.show === 'delivered') {
                    return (
                      <p className="mt-2 text-xs leading-relaxed"
                        style={{ color: 'var(--color-ok)' }}>
                        Complaint contacts under § 1812.533(b)(4) delivered{' '}
                        {shortDate(panel.on)}.
                      </p>
                    );
                  }
                  if (panel.show === 'blocked') {
                    return (
                      <p className="mt-2 text-xs leading-relaxed"
                        style={{ color: 'var(--ink-faint)' }}>
                        <strong>Complaint contacts: not yet deliverable.</strong>{' '}
                        {COMPLAINT_CONTACTS_BLOCKED}
                      </p>
                    );
                  }
                  return (
                    <div className="mt-3 rounded px-3 py-3"
                      style={{ background: 'var(--page)', border: '1px solid var(--line-soft)' }}>
                      <p className="text-xs leading-relaxed"
                        style={{ color: 'var(--color-critical)' }}>
                        <strong>The complaint contacts have not gone out.</strong>{' '}
                        Civil Code § 1812.533(b)(4) asks for two things, and this is the
                        second: where to complain about licensed nursing care. It is a
                        separate record from the residence disclosure above.
                      </p>
                      <ActionForm
                        action={markComplaintContactsDeliveredAction}
                        submitLabel="Record the complaint contacts"
                      >
                        <input type="hidden" name="disclosureId" value={r.disclosureId} />
                        <input type="hidden" name="caseId" value={kase.id} />
                        <div className="mt-2">
                          <label className="label" htmlFor={`contactsOn-${r.id}`}>
                            Delivered on
                          </label>
                          <input id={`contactsOn-${r.id}`} name="deliveredOn" type="date"
                            className="input" required defaultValue={todayISO} />
                        </div>
                        <p className="mt-2 text-[0.6875rem] leading-relaxed"
                          style={{ color: 'var(--ink-faint)' }}>
                          Settable once, like every other delivery fact on this record.
                        </p>
                      </ActionForm>
                    </div>
                  );
                })() : null}

                {!r.writtenSentOn ? (
                  <div className="mt-3">
                    <ActionForm action={markWrittenSentAction} submitLabel="Record as sent">
                      <input type="hidden" name="disclosureId" value={r.disclosureId} />
                      <input type="hidden" name="caseId" value={kase.id} />
                      <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
                        <div>
                          <label className="label" htmlFor={`sentOn-${r.id}`}>Sent on</label>
                          <input id={`sentOn-${r.id}`} name="sentOn" type="date" className="input"
                            required defaultValue={todayISO} />
                        </div>
                        <div>
                          <label className="label" htmlFor={`method-${r.id}`}>How</label>
                          <input id={`method-${r.id}`} name="method" className="input" required
                            placeholder="post, email, both" />
                        </div>
                        <div>
                          <label className="label" htmlFor={`copy-${r.id}`}>
                            A copy of what you sent
                          </label>
                          <input id={`copy-${r.id}`} name="sentStatement" type="file"
                            className="input"
                            accept="application/pdf,image/jpeg,image/png,image/heic,image/tiff" />
                        </div>
                      </div>
                      <p className="mt-2 text-[0.6875rem] leading-relaxed"
                        style={{ color: 'var(--ink-faint)' }}>
                        Optional, and worth doing. Without it this record says a
                        statement was sent and cannot produce it — § 1812.5095(f) is a
                        thing somebody may ask you to show years from now. A copy
                        attached here is filed against the case, shared with the family,
                        and cannot be swapped afterwards.
                      </p>
                    </ActionForm>
                  </div>
                ) : (
                  <p className="mt-1 text-xs" style={{ color: 'var(--ink-faint)' }}>
                    Sent by {r.writtenMethod ?? 'method not recorded'}.{' '}
                    {r.writtenStatementDocumentId ? (
                      <a href={`/documents/${r.writtenStatementDocumentId}`}
                        className="underline underline-offset-4">
                        A copy of what went out is on file.
                      </a>
                    ) : (
                      <span style={{ color: 'var(--color-soon)' }}>
                        No copy on file, so this record cannot produce what was sent.
                      </span>
                    )}
                  </p>
                )}

                {/*
                  § 8: recording 'engaged' here is what starts the engagement clock and
                  sets this case's primary provider. Until it is recorded the referral
                  counts as nothing — not towards the provider's placements, and not
                  towards the leakage series, which needs a start to measure from.

                  I4: every option is something the household or the provider did. The
                  registry ending a relationship is not among them and never will be;
                  an engagement closes through "End engagement" and nowhere else.
                */}
                {r.outcome === null ? (
                  <div className="mt-3">
                    <Disclose summary="Record what came of this referral">
                      <ActionForm
                        action={recordReferralOutcomeAction}
                        submitLabel="Record outcome"
                      >
                        <input type="hidden" name="referralId" value={r.id} />
                        <input type="hidden" name="caseId" value={kase.id} />
                        <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
                          <div>
                            <label className="label" htmlFor={`outcome-${r.id}`}>Outcome</label>
                            <select id={`outcome-${r.id}`} name="outcome" className="select"
                              required defaultValue="">
                              <option value="" disabled>Choose…</option>
                              <option value="engaged">Household engaged this provider</option>
                              <option value="declined_by_household">Household declined</option>
                              <option value="declined_by_provider">Provider declined</option>
                              <option value="no_response">No response</option>
                            </select>
                          </div>
                          <div className="sm:col-span-1 lg:col-span-2">
                            <label className="label" htmlFor={`outcome-note-${r.id}`}>Note</label>
                            <input id={`outcome-note-${r.id}`} name="note" className="input"
                              placeholder="Optional" />
                          </div>
                        </div>
                        <p className="mt-2 text-[0.6875rem] leading-relaxed"
                          style={{ color: 'var(--ink-faint)' }}>
                          Recorded once and kept. The referral record is permanent, so an
                          outcome is not corrected in place.
                        </p>
                      </ActionForm>
                    </Disclose>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </Section>

      <Section
        title="Documents on this case"
        blurb="What the record points at. Every file downloads rather than opening in the page, and nothing here can be edited once filed."
      >
        <Documents
          subject={{ kind: 'case', id: kase.id }}
          documents={docs.onTheCase}
          defaultKind="written_statement"
          shareLabel="the family"
        />
      </Section>

      <Section
        title="Documents on the household"
        blurb="Filed against the family rather than this case, so they follow them across cases."
      >
        <Documents
          subject={{ kind: 'household', id: h.id }}
          documents={docs.onTheHousehold}
          defaultKind="nurse_disclosure"
          shareLabel="the family"
        />
      </Section>

      <Section
        title="What the household said about the referral"
        blurb="§ 1812.533(b)(5)(B). This is a rating of the registry's referral, not of the person referred, and it informs future referral decisions only."
      >
        {feedback.length === 0 ? (
          <Empty>
            Nothing yet. The household is offered the form on their own screen once a
            referral has been made, and may skip it.
          </Empty>
        ) : (
          <div className="divide-y hair-soft">
            {feedback.map((f) => (
              <div key={f.id} className="px-4 py-3">
                <p className="text-xs" style={{ color: 'var(--ink-faint)' }}>
                  {shortDateTime(f.at)} · about the referral of {f.providerName}
                  {f.referralServiceRating === null
                    ? null
                    : ` · ${f.referralServiceRating} of 5`}
                  {f.wouldReferAgain === null
                    ? null
                    : f.wouldReferAgain
                      ? ' · would use us again'
                      : ' · would not use us again'}
                </p>
                {f.notes ? <p className="mt-1 text-sm">{f.notes}</p> : null}
              </div>
            ))}
            <p className="px-4 py-3 text-[0.6875rem] leading-relaxed"
              style={{ color: 'var(--ink-faint)' }}>
              There is no action to take here and none is offered. I7 and § 687.2(e): this
              must never reach a provider, their record or their standing on the roster.
            </p>
          </div>
        )}
      </Section>

      <Section
        id="measure"
        title="Hours and service failures"
        blurb="§ 8. These two series are what say whether the registry is working: how much can be held at once, and whether a household is quietly going elsewhere."
        right={
          <Link href="/measure" className="text-xs underline underline-offset-4"
            style={{ color: 'var(--ink-faint)' }}>
            All of it
          </Link>
        }
      >
        <div className="grid gap-4 border-b hair px-4 py-4 lg:grid-cols-2">
          <ActionForm
            action={recordMonthHoursAction}
            submitLabel="Record hours"
            primary
            resetOnSuccess
          >
            <input type="hidden" name="caseId" value={kase.id} />
            <span className="label">A month&rsquo;s billed hours</span>
            <div className="mt-1 flex flex-wrap items-end gap-3">
              <div>
                <label className="label" htmlFor="hours-month">Month</label>
                <input id="hours-month" name="month" type="month" className="input"
                  required defaultValue={thisMonth} max={thisMonth} />
              </div>
              <div>
                <label className="label" htmlFor="hours-value">Hours</label>
                <input id="hours-value" name="hours" type="number" className="input"
                  required min={0} max={744} step="0.1" placeholder="86.6" />
              </div>
            </div>
            <p className="mt-2 text-[0.6875rem] leading-relaxed"
              style={{ color: 'var(--ink-faint)' }}>
              The figure the invoices produce, not an estimate. Recording a month again
              overwrites it, and the audit log keeps what it was.
            </p>
          </ActionForm>

          <Disclose summary="Record a service failure" tone="quiet">
            <ActionForm action={recordServiceFailureAction} submitLabel="Record it" resetOnSuccess>
              <input type="hidden" name="caseId" value={kase.id} />
              <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
                <div>
                  <label className="label" htmlFor="sf-kind">What happened</label>
                  <select id="sf-kind" name="kind" className="select" required>
                    {SERVICE_FAILURE_KINDS.map((k) => (
                      <option key={k} value={k}>{SERVICE_FAILURE_LABEL[k]}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="label" htmlFor="sf-date">The day it happened</label>
                  <input id="sf-date" name="onDate" type="date" className="input" required
                    max={todayISO} />
                </div>
              </div>
              <div className="mt-3">
                <label className="label" htmlFor="sf-note">In your own words</label>
                <textarea id="sf-note" name="note" className="textarea" rows={2} required
                  placeholder="What the household experienced, and what was done about it." />
              </div>
              <p className="mt-2 text-[0.6875rem] leading-relaxed"
                style={{ color: 'var(--ink-faint)' }}>
                I7: this starts nothing. It reaches no provider&rsquo;s record and changes
                nobody&rsquo;s standing on the roster. It is a measurement, and a
                measurement that triggers a process stops being recorded honestly.
              </p>
            </ActionForm>
          </Disclose>
        </div>

        {measure.hours.length === 0 && measure.failures.length === 0 ? (
          <Empty>Nothing recorded for this case yet.</Empty>
        ) : (
          <div className="grid gap-x-6 gap-y-4 px-4 py-4 sm:grid-cols-2">
            <div>
              <span className="label">Hours by month</span>
              {measure.hours.length === 0 ? (
                <p className="text-sm" style={{ color: 'var(--ink-faint)' }}>None recorded.</p>
              ) : (
                <ul className="mt-1 space-y-0.5">
                  {measure.hours.map((h) => (
                    <li key={h.month} className="nums text-sm">
                      {monthLabel(h.month)} — {h.hours}
                      <span className="ml-1.5 text-[0.6875rem]" style={{ color: 'var(--ink-faint)' }}>
                        recorded {shortDateTime(h.recordedAt)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <span className="label">Service failures</span>
              {measure.failures.length === 0 ? (
                <p className="text-sm" style={{ color: 'var(--ink-faint)' }}>None recorded.</p>
              ) : (
                <ul className="mt-1 space-y-1.5">
                  {measure.failures.map((f) => (
                    <li key={f.id} className="text-sm">
                      <span className="nums">{shortDate(f.onDate)}</span>
                      {' — '}{SERVICE_FAILURE_LABEL[f.kind]}
                      {f.note ? (
                        <span className="block text-xs" style={{ color: 'var(--ink-soft)' }}>
                          {f.note}
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </Section>

      <Section title="Timeline" blurb="Append-only. Entries cannot be edited or removed, by anyone.">
        <div className="border-b hair px-4 py-4">
          <div className="grid gap-4 lg:grid-cols-2">
            <ActionForm action={logCallAction} submitLabel="Log call" primary resetOnSuccess>
              <input type="hidden" name="caseId" value={kase.id} />
              <label className="label" htmlFor="call-body">Log a call</label>
              <textarea id="call-body" name="body" className="textarea" rows={3} required
                placeholder="Who you spoke to and what was agreed." />
            </ActionForm>
            <ActionForm action={addNoteAction} submitLabel="Add note" resetOnSuccess>
              <input type="hidden" name="caseId" value={kase.id} />
              <label className="label" htmlFor="note-body">Add a note</label>
              <textarea id="note-body" name="body" className="textarea" rows={3} required
                placeholder="Anything else worth the record." />
            </ActionForm>
          </div>
        </div>
        {timeline.length === 0 ? (
          <Empty>Nothing recorded yet.</Empty>
        ) : (
          <ol className="divide-y hair-soft">
            {timeline.map((t) => (
              <li key={t.id} className="px-4 py-3">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-xs font-semibold uppercase tracking-wide"
                    style={{ color: 'var(--ink-faint)' }}>
                    {t.type.replace(/_/g, ' ')}
                  </span>
                  <span className="nums text-xs" style={{ color: 'var(--ink-faint)' }}>
                    {shortDateTime(t.at)}
                  </span>
                  <span className="text-xs" style={{ color: 'var(--ink-faint)' }}>{t.author}</span>
                  {t.providerName ? (
                    <RowLink href={`/roster/${t.providerId}`}>{t.providerName}</RowLink>
                  ) : null}
                </div>
                <p className="mt-0.5 whitespace-pre-wrap text-sm leading-relaxed">{t.body}</p>
              </li>
            ))}
          </ol>
        )}
      </Section>

      {kase.status === 'ended' ? (
        <Section title="Engagement ended">
          <div className="grid gap-x-6 gap-y-4 px-4 py-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Ended on">{shortDate(kase.endedOn)}</Field>
            <Field label="Ended by">{kase.endedBy ?? '—'}</Field>
            <Field label="Reason">
              {kase.endReason ? END_REASON_LABEL[kase.endReason] ?? kase.endReason : '—'}
            </Field>
            {kase.endReasonNote ? <Field label="Note" wide>{kase.endReasonNote}</Field> : null}
          </div>
        </Section>
      ) : (
        <Section
          title="Record the end of an engagement"
          blurb="Only the household ending it, the provider declining, or a mutual end. The registry cannot end a household–provider relationship."
        >
          <div className="px-4 py-4">
            <Disclose summary="Record that this engagement has ended" tone="quiet">
              <ActionForm
                action={endEngagementAction}
                submitLabel="Record the end"
                confirm="This records that the engagement ended. It cannot be undone from the timeline, which is append-only. Continue?"
              >
                <input type="hidden" name="caseId" value={kase.id} />
                <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
                  <div>
                    <label className="label" htmlFor="endedOn">Ended on</label>
                    <input id="endedOn" name="endedOn" type="date" className="input" required
                      defaultValue={todayISO} />
                  </div>
                  <div>
                    <label className="label" htmlFor="endedBy">Ended by</label>
                    <select id="endedBy" name="endedBy" className="select" required>
                      <option value="household">The household</option>
                      <option value="provider">The provider declined</option>
                      <option value="mutual">Mutual</option>
                    </select>
                  </div>
                  <div className="sm:col-span-2">
                    <label className="label" htmlFor="endReason">Reason</label>
                    <select id="endReason" name="endReason" className="select" required>
                      {END_REASONS.map((r) => (
                        <option key={r} value={r}>{END_REASON_LABEL[r]}</option>
                      ))}
                    </select>
                  </div>
                  <div className="sm:col-span-2 lg:col-span-4">
                    <label className="label" htmlFor="end-note">Note</label>
                    <input id="end-note" name="note" className="input" placeholder="Optional" />
                  </div>
                </div>
                <p className="mt-2 text-[0.6875rem] leading-relaxed" style={{ color: 'var(--ink-faint)' }}>
                  The reason is required and comes from a fixed list. It is the only
                  measure of whether households are moving to direct arrangements.
                </p>
              </ActionForm>
            </Disclose>
          </div>
        </Section>
      )}
    </>
  );
}
