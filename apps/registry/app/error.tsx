'use client';

/**
 * What anybody gets when a page under the root layout throws.
 *
 * Written with `not-found.tsx`, for the same reason: without an error boundary the
 * framework's own page is what a failure looks like. Next does not pass the error
 * message to the browser in a production build — `error.message` is replaced with a
 * generic string and only a digest survives — and this component does not try to show
 * it anyway. The digest is rendered because it is the one thing that lets somebody
 * reading the server log find the request they are being told about.
 *
 * `reset()` re-renders the segment. It is offered because the most common cause here is
 * a database that was briefly unreachable, where trying again is the correct response
 * and a reload loses nothing.
 */
export default function ErrorPage({
  error, reset,
}: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="flex min-h-screen items-center justify-center px-4">
      <div className="card w-full max-w-sm p-6">
        <h1 className="text-base font-semibold">Something went wrong</h1>
        <p className="mt-1 text-xs leading-relaxed" style={{ color: 'var(--ink-faint)' }}>
          This page could not be loaded. Trying again is worth doing — a database that was
          briefly unreachable looks exactly like this.
        </p>
        {error.digest ? (
          <p className="mt-3 text-xs" style={{ color: 'var(--ink-faint)' }}>
            Reference <code>{error.digest}</code>, which appears in the server log beside
            the cause.
          </p>
        ) : null}
        <button
          type="button" onClick={reset}
          className="btn btn-primary mt-4 w-full justify-center"
        >
          Try again
        </button>
        {/*
          * A SECOND MOVE, because a retry button on its own is a loop. If the database
          * is down, "try again" fails again, and the operator at 2am has nothing else on
          * the screen. The front page is the readiness panel — it never throws, by
          * design — and /api/health is the same facts as JSON. Plain anchors rather than
          * `Link`, because this boundary renders when the router is already unhappy.
          */}
        <p className="mt-4 text-xs leading-relaxed" style={{ color: 'var(--ink-faint)' }}>
          If it keeps failing, the{' '}
          <a href="/" className="underline">deployment page</a> says whether the database
          and the sign-in mail are reachable, and never needs them to say so.{' '}
          <a href="/api/health" className="underline">The same as JSON.</a>
        </p>
      </div>
    </div>
  );
}
