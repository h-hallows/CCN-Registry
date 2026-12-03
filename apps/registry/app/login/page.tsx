import { redirect } from 'next/navigation';
import { headers } from 'next/headers';
import { mailConfigured, sendMail } from '@h-hallows/core/mail';
import { getOperator, requestMagicLink } from '@/lib/auth';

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
    const h = await headers();
    const host = h.get('host') ?? 'localhost:3000';
    const proto = h.get('x-forwarded-proto') ?? 'http';
    const result = await requestMagicLink(email, `${proto}://${host}`);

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
          <p
            className="mt-4 rounded-md border px-3 py-2 text-xs leading-relaxed"
            style={{ borderColor: 'var(--color-expired)', color: 'var(--color-expired)' }}
          >
            Signing in is unavailable: this console cannot send mail yet, so a link
            cannot be issued. Whoever set up this deployment has one more step to
            finish, and <code>LAUNCH.md</code> lists it. Sign-in links are deliberately
            never written to the server log, so there is nowhere else one could appear.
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
