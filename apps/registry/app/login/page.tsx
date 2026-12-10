import { redirect } from 'next/navigation';
import { headers } from 'next/headers';
import { mailConfigured, sendMail } from '@h-hallows/core/mail';
import { signInOrigin } from '@h-hallows/core/env';
import { getOperator, operatorCount, requestMagicLink } from '@/lib/auth';

export default async function LoginPage({
  searchParams,
}: { searchParams: Promise<{ sent?: string; error?: string }> }) {
  const existing = await getOperator();
  if (existing) redirect('/today');
  const params = await searchParams;

  /*
   * THE BANNER IS DRIVEN BY THE DEPLOYMENT, NOT BY THE QUERY STRING.
   *
   * `?error=mail` used to be enough on its own to render "this deployment has no mail
   * provider configured", naming the two variables to set. Nothing checked whether that
   * was true, so any passer-by could visit `/login?error=mail` and have the console
   * announce to them that it was broken and how. A banner that states a fact about the
   * deployment has to ask the deployment: `mailConfigured()` is the same call the action
   * below makes before it does anything else.
   *
   * `?sent=1` and `?error=link` stay query-driven and that is correct — they are facts
   * about the request that was just redirected here, which is the only thing a query
   * string can honestly carry. The rule is the distinction, not the parameter: a claim
   * about how this deployment is configured is never a claim a visitor may make on its
   * behalf.
   *
   * WHERE THE VARIABLE NAMES WENT, AND NOT INTO A LOG LINE. The first version of this
   * fix moved them to `console.error`, which is the usual answer and is refused here:
   * `tests/noSecretsInLogs.test.ts` allows this page NO console call of any kind. Not
   * because of what that line would have printed, but because the sign-in link passes
   * through this file, and a page that logs is a page where the next log statement
   * prints the wrong variable. The missing step is already written down in LAUNCH.md,
   * which the banner names instead.
   */
  const mailIsDown = params.error === 'mail' && !mailConfigured();

  /*
   * The console's own origin, for the command the banner prints. Resolved here rather
   * than typed, because `operator:link` takes the deployment it is minting a link FOR —
   * and a command in an error message that names the wrong host produces a link that
   * signs somebody in somewhere else. Falls back to the placeholder only when the
   * deployment genuinely cannot name itself, which is the `?error=origin` case below.
   */
  let origin = 'https://your-console.example.com';
  try { origin = signInOrigin(process.env, 'console'); } catch { /* reported below */ }

  /*
   * Same rule as the mail banner directly above: a claim about how this deployment is
   * configured is never a claim a visitor may make on its behalf. `?error=origin` only
   * renders if the origin really cannot be resolved, which is asked by resolving it.
   */
  let originIsUnset = false;
  if (params.error === 'origin') {
    try { signInOrigin(process.env, 'console'); } catch { originIsUnset = true; }
  }

  /*
   * NOBODY AT ALL IS A FACT WORTH SAYING ON THIS PAGE, and LAUNCH.md has warned about it
   * since the day it was written: "Nobody can sign in without it, and the form gives the
   * same answer either way, so an empty value looks like success." That warning lived in
   * a file, and the deployment it was about said "if that address is on file, a sign-in
   * link has been sent" to somebody who could never receive one.
   *
   * A count, never an address. "This console has nobody who may sign in" is a statement
   * about how the deployment is configured, which is the same category as the two
   * banners above and is checked the same way — by asking the deployment. Which
   * addresses are listed is a different question and is not answered here.
   */
  const nobodyMaySignIn = (await operatorCount()) === 0;

  async function sendLink(formData: FormData) {
    'use server';

    /*
     * Configuration is checked BEFORE the address is looked up, and it has to stay that
     * way. Whether a mailer exists is the same fact for every address; whether a link
     * was issued is not. Branching after the lookup would turn this form into a way for
     * an unauthenticated visitor to find out which addresses are on file.
     */
    if (!mailConfigured()) redirect('/login?error=mail');

    const email = String(formData.get('email') ?? '');

    /*
     * THE ORIGIN COMES FROM THE DEPLOYMENT, NEVER FROM THE REQUEST.
     *
     * This used to be the `Host` header:
     *
     *   const host = h.get('host') ?? 'localhost:3000';
     *   const proto = h.get('x-forwarded-proto') ?? 'http';
     *
     * `Host` is whatever the caller sends. So one POST to this form carrying
     * `Host: attacker.example` and an operator's address made this console mint a REAL
     * single-use token, write it to `auth_tokens`, and email the operator a link to the
     * attacker's server. They would see their own address and a link that works;
     * clicking it hands the token over, and the audit log records an ordinary sign-in
     * because that is exactly what it was. No XSS, no interception, nothing to guess.
     *
     * `signInOrigin` takes no request argument — the fix is that there is no parameter
     * to get wrong, rather than a filter on a header somebody can get subtly wrong
     * across `Host`, `x-forwarded-host` and `x-forwarded-proto`. `CONSOLE_URL` was
     * already here for this, used by four operator scripts; this page was one of the two
     * places that did not read it.
     *
     * A ConfigError means no variable is set on a deployment, and it is deliberately not
     * swallowed into a generic failure: the banner names what to set. Nothing was sent
     * and no token was issued, which is what the message says.
     */
    let origin: string;
    try {
      origin = signInOrigin(process.env, 'console');
    } catch {
      redirect('/login?error=origin');
    }
    const result = await requestMagicLink(email, origin);

    /*
     * The outcome of the send is deliberately not inspected. This page must not say
     * whether the address was permitted, and a delivery failure is address-specific.
     * Locally sendMail prints the link because there is nowhere else for it to go; in a
     * deployment it is sent, and in neither case does it reach the server log.
     */
    if (result) {
      await sendMail({
        to: email,
        subject: 'Your sign-in link',
        text:
          'Someone asked for a sign-in link to the registry console.\n\n'
          + `${result.url}\n\n`
          + 'It works once and expires after fifteen minutes. If this was not you, '
          + 'nothing has happened and you can ignore this.',
      });
    }
    redirect('/login?sent=1');
  }

  return (
    <div className="flex min-h-screen items-center justify-center px-4">
      <div className="card w-full max-w-sm p-6">
        <h1 className="text-base font-semibold">CCN Registry</h1>
        <p className="mt-1 text-xs leading-relaxed" style={{ color: 'var(--ink-faint)' }}>
          Internal operations tool. Sign in with the operator address on file.
        </p>

        {mailIsDown ? (
          /*
           * THE REMEDY, NOT A FILENAME. This said "whoever set up this deployment has
           * one more step to finish, and LAUNCH.md lists it", which helps exactly one
           * person: somebody who already has the repository checked out. Everybody else
           * — the second operator, a nurse, a family — reads a dead end.
           *
           * It is also the state EVERY sign-in attempt lands in while no mail provider
           * is configured, because `sendLink` redirects here before it looks anybody up.
           * So this is the most-read paragraph in the console, and it was the least
           * actionable.
           *
           * Two audiences, two next steps, and the page says which is which rather than
           * leaving the reader to work out whether they are the deployer.
           */
          <div
            className="mt-4 rounded-md border px-3 py-2 text-xs leading-relaxed"
            style={{ borderColor: 'var(--color-expired)', color: 'var(--color-expired)' }}
          >
            <p>
              Signing in is unavailable: this console cannot send mail, so no link can be
              issued to anybody. Sign-in links are never written to the server log, so
              there is nowhere else one could appear.
            </p>
            <p className="mt-2" style={{ color: 'var(--ink-soft)' }}>
              <strong>If you are waiting on a link:</strong> nothing you do on this page
              will produce one. Ask whoever set up this deployment to issue you one
              directly.
            </p>
            <p className="mt-2" style={{ color: 'var(--ink-soft)' }}>
              <strong>If you set this deployment up:</strong> two environment variables
              fix it for everybody &mdash; <code>RESEND_API_KEY</code> and{' '}
              <code>MAIL_FROM</code>, on this project and on the public one. Until then
              you can issue a link from a terminal in the repository:
            </p>
            <p className="mt-1">
              <code style={{ color: 'var(--ink)' }}>
                npm run operator:link -- you@example.com {origin}
              </code>
            </p>
            <p className="mt-2" style={{ color: 'var(--ink-soft)' }}>
              It prints a link good for twelve hours and usable once. Only its hash is
              stored, so that is the one time it is readable.
            </p>
          </div>
        ) : null}

        {originIsUnset ? (
          <p
            className="mt-4 rounded-md border px-3 py-2 text-xs leading-relaxed"
            style={{ borderColor: 'var(--color-expired)', color: 'var(--color-expired)' }}
          >
            Signing in is unavailable: this deployment does not know its own address, so
            a link cannot be built. A sign-in link is never built from the address the
            browser asked for, because that address is supplied by whoever is asking.
            Set <code>CONSOLE_URL</code> to this console&rsquo;s origin. Nothing was sent
            and no token was issued.
          </p>
        ) : null}

        {nobodyMaySignIn ? (
          <p
            className="mt-4 rounded-md border px-3 py-2 text-xs leading-relaxed"
            style={{ borderColor: 'var(--color-expired)', color: 'var(--color-expired)' }}
          >
            Nobody may sign in to this console yet. <code>OPERATOR_EMAILS</code> is empty
            and no operator account exists, so a link cannot be issued to any address —
            including yours. <code>LAUNCH.md</code> has the step. The form below will
            answer as though it worked, which is why this says so.
          </p>
        ) : null}

        {params.error === 'not_an_operator' ? (
          <p
            className="mt-4 rounded-md border px-3 py-2 text-xs leading-relaxed"
            style={{ borderColor: 'var(--color-expired)', color: 'var(--color-expired)' }}
          >
            That link is good, and that address is not an operator here. It has an
            account on the family and provider side of the platform instead, and one
            address cannot be both. Your link has not been used up — ask whoever runs
            this console to grant that address console access, then open the same link
            again.
          </p>
        ) : null}

        {params.error === 'disabled' ? (
          <p
            className="mt-4 rounded-md border px-3 py-2 text-xs leading-relaxed"
            style={{ borderColor: 'var(--color-expired)', color: 'var(--color-expired)' }}
          >
            That link is good, and console access for that address has been withdrawn.
            Nothing is wrong with the link; the account is closed. Whoever runs this
            console can restore it.
          </p>
        ) : null}

        {params.error === 'link' ? (
          <p
            className="mt-4 rounded-md border px-3 py-2 text-xs leading-relaxed"
            style={{ borderColor: 'var(--color-expired)', color: 'var(--color-expired)' }}
          >
            That sign-in link is no longer valid. A link works once and expires after
            fifteen minutes. Request a new one.
          </p>
        ) : null}

        {params.sent ? (
          <p
            className="mt-4 rounded-md border px-3 py-2 text-xs leading-relaxed hair"
            style={{ color: 'var(--ink-soft)' }}
          >
            If that address is on file, a sign-in link has been sent. The link is valid for
            fifteen minutes and can be used once.
          </p>
        ) : null}

        <form action={sendLink} className="mt-4">
          <label className="label" htmlFor="email">Operator email</label>
          <input
            id="email" name="email" type="email" required autoComplete="email"
            className="input" placeholder="operator@example.com"
          />
          <button type="submit" className="btn btn-primary mt-3 w-full justify-center">
            Send sign-in link
          </button>
        </form>
      </div>
    </div>
  );
}
