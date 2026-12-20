import { requireOperator } from '@/lib/operator';
import { consoleOperators, unusedBootstrapAddresses } from '@/lib/queries/consoleAccess';
import { grantConsoleAccessAction, withdrawConsoleAccessAction } from '@/app/(app)/actions';
import { ActionForm, Disclose } from '@/components/ActionForm';
import { Banner, Empty, Section } from '@/components/ui';
import { mailConfigured, mailMisconfiguration } from '@h-hallows/core/mail';

export const dynamic = 'force-dynamic';

/**
 * Who may sign in here — and the only screen in the console that is about the console.
 *
 * THE GRANT THIS SCREEN MAKES IS THE LARGEST ONE IN THE SYSTEM. There is no lesser
 * console role: § 4's matrix has four audiences and one of them is "operator", so
 * everybody on this page can read every household, every case and every clinical note
 * on the platform. The screen says that in those words rather than calling it an
 * invitation, because the word "invite" is what makes a grant feel small.
 *
 * WHY IT EXISTS AT ALL. Access used to be an environment variable on a hosting
 * provider: unaudited, invisible from inside the tool, and impossible to withdraw
 * without a deploy. The list is still the bootstrap — it is how the first operator gets
 * in on an empty database — but after that the register is the database, where a grant
 * has an actor, a time and a withdrawal.
 *
 * THE MAIL BANNER IS HERE AND NOT ONLY ON THE SIGN-IN PAGE, because this is where
 * somebody acts on the assumption that mail works. Granting access on a deployment with
 * no mail provider is a grant the person cannot use, and they will be waiting for an
 * email that was never going to arrive.
 */
export default async function People() {
  const { operator, ctx } = await requireOperator();
  const [operators, unused] = await Promise.all([
    consoleOperators(ctx),
    unusedBootstrapAddresses(),
  ]);
  const mailProblem = mailConfigured() ? null : mailMisconfiguration();

  /*
   * NO SECOND `.wrap`. `app/(app)/layout.tsx` already renders `<main className="wrap
   * py-5">`, so the one that used to be here applied the 1320px measure and the 1rem
   * padding twice — every row on this screen sat two rems narrower than the same row on
   * the other twenty-seven, and the page carried vertical padding it did not ask for.
   * The gap between sections is this div's job; the measure is the layout's.
   */
  return (
    <div className="space-y-6">
      <Section title="Who may sign in here">
        {/*
          * `Section` renders its children with no padding of their own — every table in
          * this console pads its own cells, which is why. Prose and banners have to do
          * the same or they sit flush against the card's edge, which is what this
          * paragraph and the banner below were doing.
          */}
        <div className="px-4 pt-3 pb-1">
          <p className="text-xs leading-relaxed" style={{ color: 'var(--ink-soft)' }}>
            Everybody on this list can read every household, every case and every
            clinical note on this platform. There is no lesser console account: the four
            audiences are families, nurses and caregivers, referral partners, and
            operators — and this is the fourth one.
          </p>
        </div>

        {mailProblem ? (
          <div className="px-4 pb-3">
            <Banner tone="note" title="Nobody granted access here can be sent a link yet">
              {mailProblem} Until that is set, a new operator has no way to receive a
              sign-in link, and granting access here will look like it worked. Grant it
              anyway — the account is what the audit trail names — then ask whoever set
              this deployment up to issue them a link directly. That is how the first
              operator got in, and it takes them about a minute.
            </Banner>
          </div>
        ) : null}

        {operators.length === 0 ? (
          <Empty>Nobody has signed in yet.</Empty>
        ) : (
          <ul>
            {/*
              * NOT `.card` on these rows. `Section` is itself `.card`, so each one drew
              * a second bordered, raised surface inside the first — the console's only
              * place where one card sat in another, and it read as a rendering fault
              * rather than a list. A hairline between rows is what the other
              * twenty-seven screens use for exactly this.
              */}
            {operators.map((person) => (
              <li key={person.id} className="border-t hair px-4 py-3 first:border-t-0">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <span className="text-sm font-medium">{person.email}</span>
                  {person.email === operator.email ? (
                    <span className="label">you</span>
                  ) : null}
                  {person.disabledOn ? (
                    <span className="label" style={{ color: 'var(--color-expired)' }}>
                      withdrawn {person.disabledOn}
                    </span>
                  ) : (
                    <span className="label">
                      since {person.createdOn}
                      {person.liveSessions > 0
                        ? ` · ${person.liveSessions} live session${person.liveSessions === 1 ? '' : 's'}`
                        : ' · not signed in'}
                    </span>
                  )}
                </div>

                {person.inEnvironment ? (
                  /*
                   * The one thing this screen cannot undo, said where somebody would
                   * otherwise press the button and believe it. Withdrawing sets
                   * `disabled_at`, which `getOperator` and `consumeMagicLink` both
                   * honour — so the withdrawal is real — but the address stays in
                   * OPERATOR_EMAILS, and a deployment whose database is ever rebuilt
                   * would admit it again.
                   */
                  <p className="mt-2 text-xs" style={{ color: 'var(--ink-faint)' }}>
                    Also listed in this deployment&rsquo;s <code>OPERATOR_EMAILS</code>.
                    Withdrawing here stops them signing in; taking them off that list is
                    a change to the deployment, and until it is made the address is still
                    the way a new database would be bootstrapped.
                  </p>
                ) : null}

                {person.disabledOn ? (
                  /*
                   * THE WAY BACK, which this screen did not have.
                   *
                   * A withdrawn operator was a dead row with a date on it. The restore
                   * path existed the whole time — `grantConsoleAccess` sets
                   * `disabled_at = NULL` and audits it as `{ restored: email }` — and
                   * the only route to it was retyping the address into "Grant console
                   * access" at the foot of the page, under copy warning that an address
                   * already known to the system "will refuse rather than take their
                   * portal away". Which reads exactly like it will refuse this.
                   *
                   * `components/PortalAccess.tsx` offers "Restore this account" for all
                   * four portals, so three of the four surfaces in this codebase had it.
                   *
                   * It matters most in the case this console is designed for: two
                   * people. `consoleAccess.ts` guarantees nobody can withdraw
                   * themselves, "somebody else has to do it" — so a mistaken withdrawal
                   * of the only other operator leaves exactly one person who could
                   * reverse it, looking at a screen with no control to do it with.
                   */
                  <div className="mt-3">
                    <Disclose summary="Restore access">
                      <p className="mb-2 text-xs" style={{ color: 'var(--ink-soft)' }}>
                        Their account was kept, because the audit trail names them.
                        Restoring it lets them sign in again and reads the same as the
                        original grant on the audit screen.
                      </p>
                      <ActionForm
                        action={grantConsoleAccessAction}
                        submitLabel="Restore access"
                        confirm={`Restore console access for ${person.email}? They will `
                          + 'again be able to read every household on this platform.'}
                      >
                        <input type="hidden" name="email" value={person.email} />
                        <input type="hidden" name="displayName" value={person.email} />
                      </ActionForm>
                    </Disclose>
                  </div>
                ) : null}

                {!person.disabledOn && person.email !== operator.email ? (
                  <div className="mt-3">
                    <Disclose summary="Withdraw access">
                      <p className="mb-2 text-xs" style={{ color: 'var(--ink-soft)' }}>
                        They stop being able to sign in immediately and their sessions
                        end. The account is kept, because the audit trail names them.
                      </p>
                      <ActionForm
                        action={withdrawConsoleAccessAction}
                        submitLabel="Withdraw access"
                        confirm={`Withdraw console access for ${person.email}?`}
                      >
                        <input type="hidden" name="userId" value={person.id} />
                      </ActionForm>
                    </Disclose>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}

        {unused.length > 0 ? (
          <div className="px-4 py-3">
            <Banner tone="note" title="Listed in the deployment, never used">
              {unused.join(', ')} — in <code>OPERATOR_EMAILS</code> with no account here.
              Each one may sign in whenever it likes, and this screen cannot stop it. An
              address nobody recognises is a change to the deployment, not to this list.
            </Banner>
          </div>
        ) : null}
      </Section>

      <Section title="Grant console access">
        {/* Padded for the same reason as the section above: Section pads nothing. */}
        <div className="px-4 py-3">
          <p className="text-xs leading-relaxed" style={{ color: 'var(--ink-soft)' }}>
            Use an address that is not already a family&rsquo;s or a nurse&rsquo;s portal
            account — one address cannot be both, and this will refuse rather than take
            their portal away. Nothing is emailed from here: tell them to open the
            sign-in page and ask for a link, which goes to their address rather than
            yours.
          </p>
        </div>
        <div className="px-4 pb-4 max-w-md">
          <ActionForm
            action={grantConsoleAccessAction}
            submitLabel="Grant access"
            primary
            confirm="They will be able to read every household on this platform. Continue?"
          >
            <label className="label" htmlFor="email">Their email</label>
            <input id="email" name="email" type="email" required className="input" />
            <label className="label mt-3 block" htmlFor="displayName">
              Their name (optional)
            </label>
            <input id="displayName" name="displayName" maxLength={120} className="input" />
          </ActionForm>
        </div>
      </Section>
    </div>
  );
}
