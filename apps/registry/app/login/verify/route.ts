/**
 * Magic-link verification.
 *
 * A route handler rather than a page: setting the session cookie is only permitted in a
 * server action or a route handler, and this is the one place a GET legitimately starts a
 * session. The token is single-use and expires after fifteen minutes.
 */
import { redirect } from 'next/navigation';
import type { NextRequest } from 'next/server';
import { consumeMagicLink } from '@/lib/auth';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest): Promise<void> {
  const token = request.nextUrl.searchParams.get('token');
  if (!token) redirect('/login?error=link');

  const outcome = await consumeMagicLink(token);
  if (outcome.ok) redirect('/today');

  /*
   * THE REASON TRAVELS, and the reason it may is that the person reading it has already
   * proved they hold the mailbox the link was sent to. This said `?error=link` for all
   * three — so an operator whose address is also a portal account was told their link
   * had expired, every time, and the only advice on the page was to request another.
   *
   * `error=link` stays the answer for a bad or spent token, which is also the answer a
   * stranger guessing tokens gets. The other two are only reachable by somebody holding
   * a live one.
   */
  redirect(`/login?error=${outcome.why === 'invalid' ? 'link' : outcome.why}`);
}
