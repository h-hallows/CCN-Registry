/**
 * Asking a household for a review — work order 04 T58.
 *
 * WHAT THIS SCREEN IS FOR IS MOSTLY REFUSING. All three of the work order's constraints
 * are in migration 0058 and would hold with no screen at all; what a screen adds is the
 * ARGUMENT, at the moment somebody is about to do the thing. A refusal that says
 * "review_request_override_has_a_reason" teaches an operator to find a way round it. A
 * refusal that says who the default recipient is and why gets agreed with.
 *
 * THE RECIPIENT KIND IS NOT A FIELD. There is no "is this the household contact?"
 * checkbox: the address is compared with the household's own on the server. A checkbox
 * would be the operator's characterisation of the question the column exists to answer,
 * and it would be ticked by whoever is in a hurry.
 *
 * AND THERE IS NO INCENTIVE FIELD, which is the one thing on this screen it is worth
 * noticing the absence of. Not greyed out, not "coming soon" — there is no column
 * behind it, so adding one takes a migration and a decision. `tests/reviewRequest.test
 * .ts` in core sweeps the table for seven names somebody would reach for.
 */
import { ActionForm, Disclose } from '@/components/ActionForm';
import { recordReviewRequestAction } from '@/app/(app)/actions';
import { Banner, Empty, shortDateTime } from '@/components/ui';
import { CopyBox } from '@/components/CopyBox';
import type { ReviewRequestState } from '@/lib/queries/reviewRequest';

export function ReviewRequest({
  caseId, state,
}: { caseId: string; state: ReviewRequestState }) {
  const { verdict, history } = state;

  return (
    <div className="divide-y hair-soft">
      {history.length > 0 ? (
        <div className="px-4 py-3">
          <div className="text-xs uppercase tracking-wide"
            style={{ color: 'var(--ink-faint)' }}>
            Already asked
          </div>
          <ul className="mt-2 space-y-2 text-sm">
            {history.map((h) => (
              <li key={h.requestedAt}>
                {shortDateTime(h.requestedAt)} — {h.recipientName}{' '}
                <span style={{ color: 'var(--ink-faint)' }}>({h.recipientEmail})</span>
                {h.recipientKind === 'other' ? (
                  /*
                   * The override and its reason are shown together and permanently. The
                   * row cannot be edited or deleted, so this is the record, and the
                   * reason is only worth requiring if somebody will read it.
                   */
                  <div style={{ color: 'var(--color-expired)' }}>
                    Not the household contact — {h.overrideReason}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {verdict.ok ? (
        <>
          <div className="px-4 py-3">
            <div className="text-xs uppercase tracking-wide"
              style={{ color: 'var(--ink-faint)' }}>
              Send this, as it stands
            </div>
            {/*
              * THE WORDING COMES FROM THE REGISTER AND IS NOT EDITABLE HERE. The
              * sentence most review requests contain is "tell us about your caregiver",
              * and it asks for exactly what I13 refuses to publish — so the template is
              * a registered claim bound to migration 0051's trigger, and the operator
              * copies it rather than composing one.
              *
              * It is shown rather than sent because there is no mail provider
              * configured; every outbound message in this console is text an operator
              * sends themselves.
              */}
            <CopyBox text={state.templateText} label="the registered wording" />
            <p className="mt-2 text-xs leading-relaxed" style={{ color: 'var(--ink-faint)' }}>
              The second half of that sentence is not politeness. We do not publish
              anything that identifies the person who did the work, and if a household
              writes their name anyway the database refuses to store it — so the request
              says so up front rather than letting somebody write a review we cannot use.
            </p>
          </div>

          <ActionForm
            action={recordReviewRequestAction}
            submitLabel="Record that it went out"
            className="px-4 py-4"
            resetOnSuccess
          >
            <input type="hidden" name="caseId" value={caseId} />
            <label className="block text-sm">
              Who it goes to
              <input
                name="recipientName"
                defaultValue={state.contactName}
                className="mt-1 w-full"
                required
              />
            </label>
            <label className="mt-3 block text-sm">
              Their address
              <input
                name="recipientEmail"
                type="email"
                defaultValue={state.contactEmail ?? ''}
                className="mt-1 w-full"
                required
              />
            </label>
            <p className="mt-2 text-xs leading-relaxed" style={{ color: 'var(--ink-faint)' }}>
              Filled in with the person who arranged the care. That is the default on
              purpose: the person receiving the care may be recovering from surgery, in a
              hospice, or living with dementia, and a request for a public review is not
              a thing to send them without a reason on the record.
            </p>
            {/*
              * The override reason is behind a disclosure rather than on the form. A
              * field that is always visible is a field that gets filled in; one that has
              * to be opened is a decision somebody made.
              */}
            <Disclose summary="It is going to somebody else">
              <label className="block text-sm">
                Why
                <textarea
                  name="overrideReason"
                  rows={2}
                  className="mt-1 w-full"
                  placeholder="In your own words — this goes on the record and stays there."
                />
              </label>
              <p className="mt-2 text-xs leading-relaxed" style={{ color: 'var(--ink-faint)' }}>
                Leave this empty if the address above is the household contact&rsquo;s.
                It is only recorded when the address differs from theirs, and whether it
                differs is decided here rather than by anything you tick.
              </p>
            </Disclose>
          </ActionForm>
        </>
      ) : (
        /*
         * THE REFUSAL IS THE ARGUMENT, not a constraint name. The database would refuse
         * this anyway; what the screen adds is the reason, before somebody has typed
         * anything.
         */
        <Banner tone="note" title="Not yet">
          <p>{verdict.message}</p>
          {verdict.reason === 'too_soon' ? (
            <p className="mt-2">
              Ready on {verdict.readyOn.toISOString().slice(0, 10)}. A case that ends
              before then can be asked straight away — an arrangement that did not work
              out is a household worth hearing from, and leaving them out is how a review
              page comes to describe a service nobody received.
            </p>
          ) : null}
        </Banner>
      )}

      {history.length === 0 && !verdict.ok ? <Empty>Nobody has been asked yet.</Empty> : null}
    </div>
  );
}
