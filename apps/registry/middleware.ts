/**
 * One job: a per-request CSP nonce, and the policy that names it.
 *
 * WHY A MIDDLEWARE AT ALL. Next's App Router inlines the hydration payload in a
 * `<script>` on every page, and its content differs per render — so a hash list is a
 * hash list of one render and a static `Content-Security-Policy` in `next.config.ts`
 * cannot name it. Next solves this by reading the request's own CSP header, finding the
 * nonce in it, and putting that nonce on the scripts it emits. Only a middleware runs
 * early enough to generate one.
 *
 * The policy itself, and the reasoning for every directive in it, lives in
 * `@h-hallows/core/csp` because both applications send the same one and a security
 * header that differs between two deployments of one system is a header somebody has to
 * compare by eye.
 *
 * WHAT IS DELIBERATELY NOT HERE. No authentication, no redirects, no session reading.
 * The console's authorisation is `requireOperator()` at the top of every page and
 * `consoleDb()` around every query; a middleware that also decided access would be a
 * second answer to the same question, running on a different runtime, for a set of
 * routes defined by a matcher that is one typo away from exempting a screen — and this
 * console has eighteen screens and one operator. One job.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { contentSecurityPolicy, cspNonce, rendersPerRequest } from '@h-hallows/core/csp';

export function middleware(request: NextRequest): NextResponse {
  /*
   * A NONCE ONLY WHERE IT WILL REACH THE HTML, and this was measured rather than
   * assumed. Next injects the nonce into the markup of a route it renders per request;
   * a PRERENDERED route is served from the full-route cache and its HTML carries none.
   * Since a nonce in `script-src` makes `'unsafe-inline'` inert, sending one for a
   * prerendered page leaves a page that renders perfectly and does nothing at all — no
   * hydration, no client component, no error. `@h-hallows/core/csp` carries the
   * measurement and the route groups.
   */
  const nonce = rendersPerRequest(request.nextUrl.pathname) ? cspNonce() : null;
  const policy = contentSecurityPolicy({
    nonce,
    dev: process.env.NODE_ENV !== 'production',
  });

  /*
   * On the REQUEST headers, which is how Next finds it, and on the response, which is
   * how the browser enforces it. Both, or the page gets a policy it cannot satisfy.
   *
   * `x-nonce` is read by the three pages that render a JSON-LD block of their own: a
   * `<script type="application/ld+json">` is inline script as far as `script-src` is
   * concerned, even though nothing executes it, so it needs the nonce or it is dropped
   * and the page loses its structured data silently.
   */
  const headers = new Headers(request.headers);
  if (nonce) headers.set('x-nonce', nonce);
  headers.set('content-security-policy', policy);

  const response = NextResponse.next({ request: { headers } });
  response.headers.set('content-security-policy', policy);
  return response;
}

export const config = {
  /*
   * Everything except the static asset paths, which are served by the CDN and carry no
   * script of their own. `_next/static` is excluded because a nonce on an immutable
   * asset response is a cache key that changes every request.
   */
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
