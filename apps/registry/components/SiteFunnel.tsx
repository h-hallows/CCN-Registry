/**
 * The public site's funnel, on the measure screen — work order 04 T71.
 *
 * THE WHOLE DESIGN IS ABOUT WHAT A READER WILL CONCLUDE, because every figure here has
 * a plausible wrong reading and acting on any of them costs real money.
 *
 * A high cost-page view with a low enquiry rate reads as "our rates are scaring people
 * off", and acting on that means putting prices on the site — which this registry
 * cannot do, because the rate is the provider's and is negotiated with the household
 * (I5). COST_PAGE_NOTE says so beside the number rather than in a wiki, because the
 * figure will outlive anybody's memory of what it does not mean.
 *
 * A revealed number that was never tapped reads as a lost caller and is usually a
 * desktop reader writing it down. PHONE_NOTE.
 *
 * And a conversion rate computed from a handful of visits reads as a fact. It is not
 * shown at all below the sample floor; the counts are, with the shortfall named.
 */
import {
  COST_PAGE_NOTE, MIN_FUNNEL_SAMPLE, PHONE_NOTE,
} from '@h-hallows/core/domain';
import type { SiteFunnel as Figures } from '@/lib/queries/siteFunnel';
import { WINDOW_DAYS } from '@/lib/queries/siteFunnel';
import { Banner, Empty, Section } from '@/components/ui';

function Figure({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="px-4 py-3">
      <div className="text-xs uppercase tracking-wide" style={{ color: 'var(--ink-faint)' }}>
        {label}
      </div>
      <div className="nums text-2xl" style={{ color: 'var(--ink)' }}>{value}</div>
      {note ? (
        <div className="mt-1 text-xs leading-relaxed" style={{ color: 'var(--ink-faint)' }}>
          {note}
        </div>
      ) : null}
    </div>
  );
}

export function SiteFunnel({ figures }: { figures: Figures }) {
  const { counts, conversion, abandonment } = figures;
  const nothing = figures.visits === 0;

  return (
    <Section
      title="The public site"
      blurb={`What happens before an enquiry exists. Trailing ${WINDOW_DAYS} days — the `
        + 'database refuses to delete anything younger, so that is the longest window '
        + 'these rows can cover in full.'}
    >
      {nothing ? (
        /*
         * An empty state that says what it means, because this one will be the true
         * state for a while. Part VI.2 of the review: nothing about the current site's
         * architecture can produce enquiries, so the first figures here are a baseline
         * being established rather than a performance being judged.
         */
        <Empty>
          Nothing recorded yet. These are first-party events from the public site, and
          there is no baseline to compare against until there is traffic — which is the
          reason the measurement went in before launch rather than after.
        </Empty>
      ) : (
        <>
          {/*
            * THE HEADLINE, OR ITS ABSENCE. A ratio is noisier than a median and a
            * percentage looks like a fact, so below the floor there is no percentage on
            * this screen at all — not greyed out, not "provisional". The counts are
            * there and the shortfall is named.
            */}
          {conversion.known ? (
            <div className="grid gap-px sm:grid-cols-3" style={{ background: 'var(--line-soft)' }}>
              <div style={{ background: 'var(--bg)' }}>
                <Figure
                  label="Started and sent"
                  value={`${conversion.percent}%`}
                  note={`${counts.submitted} of ${counts.started} enquiries begun. `
                    + 'Starts is the denominator, not starts plus sends.'}
                />
              </div>
              <div style={{ background: 'var(--bg)' }}>
                <Figure label="Forms begun" value={String(counts.started)}
                  note={`across ${figures.visits} visits`} />
              </div>
              <div style={{ background: 'var(--bg)' }}>
                <Figure label="Abandoned" value={String(counts.abandoned)}
                  note="left the page with the form started and unsent" />
              </div>
            </div>
          ) : (
            <Banner tone="note" title="Not enough yet to divide one of these by another">
              <p>
                {counts.started} {counts.started === 1 ? 'person has' : 'people have'}{' '}
                started the enquiry form and {counts.submitted} sent one. A rate needs{' '}
                {MIN_FUNNEL_SAMPLE} starts before it says anything: at this sample a
                single extra submission moves the figure by several points, and a
                percentage on this screen would be read as a fact about the site rather
                than as noise.
              </p>
            </Banner>
          )}

          {/*
            * NOT FOLDED INTO THE RATE, and worth its own line when it happens. A
            * submission with no start means JavaScript did not run and the form posted
            * natively to its real `action` — which is a path with a long comment behind
            * it in `components/EnquiryForm.tsx`, and this is the only evidence anywhere
            * that it works.
            */}
          {figures.submittedWithoutStart > 0 ? (
            <Banner tone="note" title="Some enquiries arrived with no form interaction recorded">
              <p>
                {figures.submittedWithoutStart} of {counts.submitted} came in without a
                start in the same visit. That is the no-JavaScript path working: the
                form posts to a real endpoint when the page&rsquo;s script has not run,
                so the enquiry arrives and the measurement does not. It is not a fault,
                and those are not counted in the rate above.
              </p>
            </Banner>
          ) : null}

          <div className="grid gap-px sm:grid-cols-2" style={{ background: 'var(--line-soft)' }}>
            <div style={{ background: 'var(--bg)' }}>
              <Figure
                label="Number on screen → tapped"
                value={`${counts.phoneRevealed} → ${counts.phoneTapped}`}
                note={PHONE_NOTE}
              />
            </div>
            <div style={{ background: 'var(--bg)' }}>
              <Figure
                label="Read the rate table"
                value={String(counts.costBandViewed)}
                note={COST_PAGE_NOTE}
              />
            </div>
            <div style={{ background: 'var(--bg)' }}>
              <Figure
                label="Read the statutory notice"
                value={String(counts.disclosureViewed)}
                note="The footer carrying the referral-agency line. This is the only
                  measure of whether the disclosure the statute requires is actually
                  read."
              />
            </div>
            <div style={{ background: 'var(--bg)' }}>
              <Figure
                label="Read the 14-day paragraph"
                value={String(counts.rereferralCopyViewed)}
                note="Eighth in the FAQ on /how-it-works. If this stays low beside the
                  others, the strongest thing offered to a household is buried."
              />
            </div>
          </div>

          {/*
            * WHERE PEOPLE STOP, counts only. An abandonment is split across eleven
            * fields, so each one's sample is a fraction of an already small number —
            * the ORDER is the finding and a percentage beside it would be theatre.
            */}
          {abandonment.length > 0 ? (
            <div className="border-t hair">
              <div className="px-4 py-3 text-xs uppercase tracking-wide"
                style={{ color: 'var(--ink-faint)' }}>
                Last field reached before leaving
              </div>
              <table className="w-full">
                <tbody>
                  {abandonment.map(({ field, count }) => (
                    <tr key={field} className="border-t hair">
                      <td className="px-4 py-2">
                        {field === 'unknown' ? (
                          <span style={{ color: 'var(--ink-faint)' }}>
                            not recorded — they left before touching a field, or the
                            field has since been renamed
                          </span>
                        ) : field}
                      </td>
                      <td className="nums px-4 py-2 text-right">{count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="border-t hair px-4 py-3 text-xs leading-relaxed"
                style={{ color: 'var(--ink-faint)' }}>
                Counts, not shares. The order is the finding; with eleven fields and a
                small total, a percentage per field would be noise dressed as precision.
                The one to watch is <span className="nums">message</span> — it is
                optional and the only free-text field, so a cluster there means the form
                is asking for an essay from somebody who is in a hurry.
              </p>
            </div>
          ) : null}
        </>
      )}

      <p className="border-t hair px-4 py-3 text-xs leading-relaxed"
        style={{ color: 'var(--ink-faint)' }}>
        These come from the site&rsquo;s own records and from no third party. There is no
        address, no browser fingerprint, no referring page and nothing from the web
        address after the page name — so none of this can be traced to a person, and
        nothing here joins to an enquiry, a household or a case.
      </p>
    </Section>
  );
}
