import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireOperator } from '@/lib/operator';
import { getCase } from '@/lib/queries/cases';
import { shortlistFor } from '@/lib/queries/match';
import { benchesFor } from '@/lib/queries/bench';
import { SKILLED_CARE_TYPES } from '@/lib/domain/referral';
import { assignmentBlockersFor, ASSIGNMENT_FIELDS } from '@/lib/queries/register';
import { standingAlternates } from '@/lib/queries/alternates';
import { THIN_BENCH_TARGET } from '@/lib/domain/buckets';
import { PERMITTED } from '@h-hallows/core/domain';
import {
  makeReferralAction, publishBenchAction, recordAlternatesAction, saveShortlistAction,
  withdrawBenchAction,
} from '@/app/(app)/actions';
import { ActionForm, Disclose } from '@/components/ActionForm';
import {
  Banner, CARE_LABEL, Empty, formatBlocks, Rate, RowLink, Section, shortDateTime,
} from '@/components/ui';

export const dynamic = 'force-dynamic';

export default async function MatchCasePage({
  params,
}: { params: Promise<{ caseId: string }> }) {
  const { caseId } = await params;
  const { ctx } = await requireOperator();
  const now = new Date();

  // The screen and the bench do not depend on each other, and neither depends on the
  // case read beyond it existing — so all three go out together.
  const [found, shortlist, benches, standing, missingForLog] = await Promise.all([
    getCase(ctx, caseId),
    shortlistFor(ctx, caseId, now),
    benchesFor(ctx, caseId),
    standingAlternates(caseId),
    /*
     * § 1812.529's log sheet is written in the referral transaction and the database
     * refuses the referral without it, so a missing patient address is a missing
     * referral. The operator finds that out HERE. The alternative is finding out after
     * giving the spoken disclosure out loud to a person, and § 1812.5095(f) asks for the
     * record of that act, not a second attempt at it.
     */
    assignmentBlockersFor(caseId),
  ]);
  if (!found || !shortlist) notFound();
  const { kase } = found;
  const live = benches.find((b) => !b.withdrawnAt) ?? null;
  const openRequests = live?.items.flatMap(
    (i) => i.requests.filter((r) => r.status === 'pending'),
  ) ?? [];

  const isSkilled = (SKILLED_CARE_TYPES as readonly string[]).includes(kase.care);
  const physicianMissing = isSkilled && !kase.household.physicianName?.trim();
  const alreadyReferred = new Set(found.referrals.map((r) => r.providerId));

  /*
   * THE COVER FORM'S CANDIDATES. Everyone who clears this case's filters, plus anyone
   * already standing who no longer does — see `standingAlternates` for why the second
   * group has to be here. The primary is in neither: the writer refuses a case that
   * names one person as both, because that case has no cover at all.
   */
  const recorded = new Set(standing.map((s) => s.providerId));
  /*
   * RECORDED AND ELIGIBLE ARE DIFFERENT NUMBERS, and the badge below used to show only
   * the first one — in green.
   *
   * `/today`'s thin-bench bucket counts ELIGIBLE alternates, and `lib/queries/alternates.ts`
   * says why in as many words: "a credential lapses after the fact; that is the entire
   * reason /today counts eligible alternates rather than recorded ones." So a case with
   * two alternates recorded, one of whom has since lapsed, showed a green "2 of 2
   * recorded" on this screen while /today still listed it as thin and the case page said
   * "1 of 2 alternates currently eligible".
   *
   * Three statements of one fact, and the reassuring one appeared in exactly the case
   * the bucket exists for. This is the only place in the console that told the operator
   * they were finished when a household was still one illness from a service failure.
   */
  const eligibleStanding = standing.filter(
    (st) => shortlist.eligible.some((e) => e.providerId === st.providerId),
  ).length;
  const coverCandidates = [
    ...shortlist.eligible
      .filter((e) => e.providerId !== kase.primaryProviderId)
      .map((e) => ({
        providerId: e.providerId,
        fullName: e.fullName,
        type: e.type as string,
        rateHourly: e.rateHourly,
        clears: true,
        recorded: recorded.has(e.providerId),
      })),
    ...standing
      .filter((s) => s.providerId !== kase.primaryProviderId)
      .filter((s) => !shortlist.eligible.some((e) => e.providerId === s.providerId))
      .map((s) => ({
        providerId: s.providerId,
        fullName: s.fullName,
        type: '—',
        rateHourly: null as string | null,
        clears: false,
        recorded: true,
      })),
  ];

  return (
    <>
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight">
            Match — {kase.household.displayName}
          </h1>
          <p className="mt-0.5 text-xs" style={{ color: 'var(--ink-faint)' }}>
            {CARE_LABEL[kase.care] ?? kase.care} in {kase.household.crArea} ·{' '}
            {PERMITTED[kase.care].join(', ')} may be referred ·{' '}
            <span className="nums">{formatBlocks(kase.schedule)}</span>
          </p>
        </div>
        <Link href={`/cases/${kase.id}`} className="btn">Open the case</Link>
      </div>

      {missingForLog.length > 0 ? (
        <Banner
          tone="alert"
          title={`A referral on this case will be refused: ${missingForLog.length === 1
            ? '1 statutory field is missing' : `${missingForLog.length} statutory fields are missing`}`}
        >
          <p>
            Private duty nursing is Civil Code Chapter 7, and § 1812.529 asks for a
            permanent log sheet for every assignment. It is written in the same
            transaction as the referral, so the database refuses a referral it cannot
            write. These come from the household and the case:
          </p>
          <ul className="mt-2 space-y-1">
            {missingForLog.map((f) => {
              const def: { label: string; fix?: string } = ASSIGNMENT_FIELDS[f];
              return (
                <li key={f}>
                  <strong>{def.label.replace(/^The /, '')}</strong>
                  {def.fix ? ` — ${def.fix}` : null}
                </li>
              );
            })}
          </ul>
          <p className="mt-2">
            <Link href={`/cases/${caseId}#facts`} className="underline">
              Open the case
            </Link>
            {' to fill them in — the form is under “The facts a referral needs”. '}
            {physicianMissing
              ? 'The physician is required twice over: § 1812.524 and I11 refuse a '
                + 'skilled referral without one, whatever the log sheet needs.'
              : ''}
          </p>
        </Banner>
      ) : null}

      <Section
        title={`Eligible — ${shortlist.eligible.length}`}
        blurb="Hard filters only: eligibility, scope of practice, area, stated availability, and the household's own exclusions. The columns are the raw observations; the judgment is yours."
      >
        {shortlist.eligible.length === 0 ? (
          <Empty>
            No provider on the roster clears the filters for this case. Check the excluded
            list below — the reason is given for each.
          </Empty>
        ) : (
          <ActionForm action={saveShortlistAction} submitLabel="Save shortlist to the timeline" className="px-4 py-4">
            <input type="hidden" name="caseId" value={kase.id} />
            <div className="scroller">
              <table>
                <thead>
                  <tr>
                    <th>Shortlist</th><th>Provider</th><th>Type</th><th>Rate</th>
                    <th>Pattern cover</th><th>Specialty overlap</th><th>Language</th>
                    <th>Prior here</th><th>Avg weeks</th><th>Area rank</th>
                  </tr>
                </thead>
                <tbody>
                  {shortlist.eligible.map((e) => (
                    <tr key={e.providerId}>
                      <td>
                        <input type="checkbox" name="providerId" value={e.providerId}
                          aria-label={`Shortlist ${e.fullName}`} />
                      </td>
                      <td>
                        <RowLink href={`/roster/${e.providerId}`}>{e.fullName}</RowLink>
                        {alreadyReferred.has(e.providerId) ? (
                          <span className="ml-1.5 text-[0.6875rem]" style={{ color: 'var(--ink-faint)' }}>
                            already referred
                          </span>
                        ) : null}
                        {e.restrictions ? (
                          <span className="block text-[0.6875rem]" style={{ color: 'var(--color-soon)' }}>
                            stated restriction: {e.restrictions}
                          </span>
                        ) : null}
                      </td>
                      <td style={{ color: 'var(--ink-soft)' }}>{e.type}</td>
                      <td>
                        <Rate hourly={e.rateHourly} notes={e.rateNotes} />
                        {e.signals.rateVsBand === 'over' || e.signals.rateVsBand === 'slightly_over' ? (
                          <span className="block text-[0.6875rem]" style={{ color: 'var(--ink-faint)' }}>
                            above the band discussed — negotiable
                          </span>
                        ) : null}
                      </td>
                      <td className="nums" style={{
                        color: e.signals.blocksRequired > 0
                          && e.signals.blocksCovered < e.signals.blocksRequired
                          ? 'var(--color-soon)' : 'var(--ink-soft)',
                      }}>
                        {e.signals.blocksCovered} of {e.signals.blocksRequired}
                      </td>
                      <td style={{ color: 'var(--ink-soft)' }}>
                        {e.signals.specialtyMatches.length > 0
                          ? e.signals.specialtyMatches.map((s) => s.replace(/_/g, ' ')).join(', ')
                          : '—'}
                      </td>
                      <td style={{ color: 'var(--ink-soft)' }}>
                        {e.signals.languageMet === null
                          ? 'none asked'
                          : e.signals.languageMet ? 'met' : 'not met'}
                      </td>
                      <td className="nums" style={{ color: 'var(--ink-soft)' }}>
                        {e.signals.priorReferrals === 0
                          ? '—'
                          : `${e.signals.priorReferrals} (${e.signals.priorEngagementsEndedWell} ended well)`}
                      </td>
                      <td className="nums" style={{ color: 'var(--ink-soft)' }}>
                        {e.signals.avgEngagementWeeks ?? '—'}
                      </td>
                      <td className="nums" style={{ color: 'var(--ink-faint)' }}>
                        {e.signals.areaRank + 1}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-3 text-[0.6875rem] leading-relaxed" style={{ color: 'var(--ink-faint)' }}>
              There is no composite score, and that is deliberate rather than missing.
              Weights have to be fitted to real placement outcomes, and there are not
              enough yet — a confident-looking ranking that disagrees with your judgement
              on day one is the fastest way to stop trusting this screen.
            </p>
          </ActionForm>
        )}
      </Section>

      <Section
        title={`Excluded — ${shortlist.excluded.length}`}
        blurb="Every provider the filters removed, and why. Nothing here can be overridden."
      >
        <div className="px-4 py-4">
          <Disclose summary="Show the excluded providers and the reason for each" tone="quiet">
            <div className="scroller">
              <table>
                <thead><tr><th>Provider</th><th>Type</th><th>Reason</th></tr></thead>
                <tbody>
                  {shortlist.excluded.map((e) => (
                    <tr key={e.providerId}>
                      <td>
                        <RowLink href={`/roster/${e.providerId}`}>{e.fullName}</RowLink>
                      </td>
                      <td style={{ color: 'var(--ink-soft)' }}>{e.type}</td>
                      <td style={{
                        color: e.exclusion.code === 'not_eligible'
                          ? 'var(--color-expired)' : 'var(--ink-soft)',
                      }}>
                        {e.exclusion.detail}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Disclose>
        </div>
      </Section>

      <Section
        title={live ? 'What the household can see now' : 'The household can see nothing yet'}
        blurb="The client portal shows one bench per case. Publishing a new one withdraws this."
      >
        {!live ? (
          <Empty>
            Nothing has been put in front of this household. Their short list page is empty
            until it is.
          </Empty>
        ) : (
          <div className="px-4 py-4">
            <p className="text-xs" style={{ color: 'var(--ink-faint)' }}>
              Published {shortDateTime(live.publishedAt)} by {live.publishedBy}
              {live.note ? ` · note sent: ${live.note}` : null}
            </p>
            <ul className="mt-3 space-y-1.5 text-sm">
              {live.items.map((i) => (
                <li key={i.providerId} className="flex flex-wrap items-baseline gap-2">
                  <RowLink href={`/roster/${i.providerId}`}>{i.providerName}</RowLink>
                  <span className="text-xs" style={{ color: 'var(--ink-soft)' }}>{i.type}</span>
                  {i.providerStatus !== 'active' ? (
                    <span className="text-xs" style={{ color: 'var(--color-expired)' }}>
                      now {i.providerStatus.replace(/_/g, ' ')} on the roster — withdraw this bench
                    </span>
                  ) : null}
                  {i.requests.map((r) => (
                    <span key={r.requestId} className="text-xs"
                      style={{ color: r.status === 'pending' ? 'var(--color-soon)' : 'var(--ink-faint)' }}>
                      asked about · {r.status.replace(/_/g, ' ')}
                    </span>
                  ))}
                </li>
              ))}
            </ul>
            {openRequests.length > 0 ? (
              <p className="mt-3 text-xs" style={{ color: 'var(--color-soon)' }}>
                {openRequests.length === 1
                  ? 'One request on this bench is waiting for a call.'
                  : `${openRequests.length} requests on this bench are waiting for a call.`}{' '}
                <Link href="/requests" className="underline underline-offset-4">Open the queue</Link>
              </p>
            ) : null}
            <div className="mt-4">
              <Disclose summary="Withdraw this bench" tone="quiet">
                <ActionForm
                  action={withdrawBenchAction}
                  submitLabel="Withdraw it"
                  confirm="The household stops seeing this bench and the providers on it. Continue?"
                >
                  <input type="hidden" name="shortlistId" value={live.shortlistId} />
                  <input type="hidden" name="caseId" value={kase.id} />
                  <label className="label" htmlFor="withdraw-reason">Why</label>
                  <input id="withdraw-reason" name="reason" className="input" required
                    placeholder="What changed" />
                  <p className="mt-2 text-[0.6875rem] leading-relaxed" style={{ color: 'var(--ink-faint)' }}>
                    Requests already made stay on the record and stay in the queue. This
                    withdraws the list, not the conversation.
                  </p>
                </ActionForm>
              </Disclose>
            </div>
          </div>
        )}
      </Section>

      <Section
        title="Put a bench in front of the household"
        blurb="This is the one action on this screen the household sees. Everyone named here reaches their portal with a photo, a rate and a stated availability — and nothing from the excluded list above, ever."
      >
        {shortlist.eligible.length === 0 ? (
          <Empty>Nothing eligible to publish.</Empty>
        ) : (
          <div className="px-4 py-4">
            <ActionForm
              action={publishBenchAction}
              submitLabel="Publish to the household"
              primary
              confirm="This puts the people you ticked in front of the household and withdraws any bench already published. Continue?"
            >
              <input type="hidden" name="caseId" value={kase.id} />
              <fieldset>
                <legend className="label">Who goes in front of them</legend>
                <div className="mt-1 grid gap-x-5 gap-y-1.5 sm:grid-cols-2">
                  {shortlist.eligible.map((e) => (
                    <label key={e.providerId} className="flex items-baseline gap-2 text-sm">
                      <input type="checkbox" name="providerId" value={e.providerId}
                        aria-label={`Publish ${e.fullName} to the household`}
                        defaultChecked={live?.items.some((i) => i.providerId === e.providerId)} />
                      <span>
                        {e.fullName}
                        <span className="ml-1.5 text-xs" style={{ color: 'var(--ink-soft)' }}>
                          {e.type}
                        </span>
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <div className="mt-3">
                <label className="label" htmlFor="bench-note">A line for the household</label>
                <input id="bench-note" name="note" className="input"
                  placeholder="Optional. They read this exactly as written." />
              </div>
              <p className="mt-3 text-[0.6875rem] leading-relaxed" style={{ color: 'var(--ink-faint)' }}>
                Eligibility is checked again at the moment you press this, not when the
                list was drawn. If anyone has lapsed since, the publish is refused and
                says who. Publishing is not a referral: no disclosure has been given and
                no referral exists until you record one below.
              </p>
            </ActionForm>
          </div>
        )}
      </Section>

      <Section
        title="Record a referral"
        blurb="A referral is recorded only together with the spoken disclosure it was made under. There is no skip path and no option to record it later."
      >
        {missingForLog.length > 0 ? (
          <Empty>
            Not until the record is complete. A referral writes its § 1812.529 log sheet
            in the same transaction, and this one cannot be written yet — so the form is
            not here to be filled in and refused after the disclosure has been given.
            The banner above says what is missing.
          </Empty>
        ) : shortlist.eligible.length === 0 ? (
          <Empty>Nothing eligible to refer.</Empty>
        ) : (
          <div className="px-4 py-4">
            <ActionForm
              action={makeReferralAction}
              submitLabel="Record referral and disclosure"
              primary
              confirm="This writes the disclosure and the referral together, permanently. Continue?"
            >
              <input type="hidden" name="caseId" value={kase.id} />
              <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
                <div className="sm:col-span-2">
                  <label className="label" htmlFor="providerId">Provider referred</label>
                  <select id="providerId" name="providerId" className="select" required>
                    {shortlist.eligible.map((e) => (
                      <option key={e.providerId} value={e.providerId}>
                        {e.fullName} — {e.type}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="label" htmlFor="disclosedTo">Disclosure given to</label>
                  <input id="disclosedTo" name="disclosedTo" className="input" required
                    defaultValue={kase.household.dmName} />
                </div>
                <div>
                  <label className="label" htmlFor="method">How</label>
                  <select id="method" name="method" className="select" required>
                    <option value="phone">By phone</option>
                    <option value="in_person">In person</option>
                  </select>
                </div>
                <div className="sm:col-span-2 lg:col-span-4">
                  <label className="label" htmlFor="referral-note">Note for the timeline</label>
                  <input id="referral-note" name="note" className="input" placeholder="Optional" />
                </div>
              </div>

              <label
                className="mt-4 flex cursor-pointer items-start gap-2.5 rounded-md border p-3 text-xs leading-relaxed hair"
                style={{ background: 'var(--accent-soft)' }}
              >
                <input type="checkbox" name="confirm" value="yes" required className="mt-0.5" />
                <span>
                  I gave the spoken disclosure to the person named above, live, by phone or
                  in person, before recording this referral. I explained that the provider
                  is a referred provider and not the registry&rsquo;s own, the fee charged
                  to the household, and that the rate is set by the provider and
                  negotiable. The written statement follows within three California
                  business days, as § 1812.5095(f) requires.
                </span>
              </label>
            </ActionForm>
          </div>
        )}
      </Section>

      <Section
        id="cover"
        title="Cover"
        blurb={`Who stands behind the primary if they cannot cover. Recording somebody here does not refer them and does not give a disclosure — it records who this case can fall back on, which is what /today counts when it calls a bench thin.`}
        right={
          <span
            className="nums text-xs"
            style={{
              // Toned on the ELIGIBLE figure, because that is the one /today reads.
              color: eligibleStanding >= THIN_BENCH_TARGET
                ? 'var(--color-ok)'
                : 'var(--color-critical)',
            }}
          >
            {standing.length} recorded &middot; {eligibleStanding} eligible of{' '}
            {THIN_BENCH_TARGET}
          </span>
        }
      >
        {coverCandidates.length === 0 ? (
          <Empty>
            Nobody clears the filters for this case, so there is no cover to record. The
            excluded list above gives the reason for each provider — and until one of
            those reasons changes, this case has no fallback to offer.
          </Empty>
        ) : (
          <ActionForm
            action={recordAlternatesAction}
            submitLabel="Record the alternates"
            className="px-4 py-4"
          >
            <input type="hidden" name="caseId" value={kase.id} />
            <div className="scroller">
              <table>
                <thead>
                  <tr>
                    <th>Alternate</th><th>Provider</th><th>Type</th><th>Rate</th>
                    <th>Standing</th>
                  </tr>
                </thead>
                <tbody>
                  {coverCandidates.map((c) => (
                    <tr key={c.providerId}>
                      <td>
                        {/* The two other provider-selection controls on this page carry
                            an aria-label naming the person; this one did not, so a
                            screen-reader operator heard "checkbox, unchecked" once per
                            candidate with the name in an adjacent cell, which is not an
                            accessible name. */}
                        <input
                          type="checkbox" name="providerId" value={c.providerId}
                          defaultChecked={c.recorded}
                          aria-label={`Record ${c.fullName} as an alternate for this case`}
                        />
                      </td>
                      <td>
                        <RowLink href={`/roster/${c.providerId}`}>{c.fullName}</RowLink>
                      </td>
                      <td style={{ color: 'var(--ink-soft)' }}>{c.type}</td>
                      <td>{c.rateHourly ? <Rate hourly={c.rateHourly} /> : '—'}</td>
                      <td
                        className="text-xs"
                        style={{
                          color: c.clears ? 'var(--ink-soft)' : 'var(--color-expired)',
                        }}
                      >
                        {c.clears
                          ? 'Clears the filters'
                          : 'Recorded, and no longer clears the filters'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-3 text-xs leading-relaxed" style={{ color: 'var(--ink-faint)' }}>
              The boxes are the whole list: whoever is ticked when this is saved is who
              stands, and unticking somebody takes them off the case. A provider already
              standing who no longer clears the filters is listed so that saving this
              form does not quietly drop them — untick them only if you mean it.
            </p>
          </ActionForm>
        )}
      </Section>
    </>
  );
}
