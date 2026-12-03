import Link from 'next/link';

/**
 * What anybody gets at an address this console does not have.
 *
 * THE SAME FAILURE THE PUBLIC PLATFORM HAD, found the same way — by requesting an
 * address that does not exist and reading what came back. There was no `not-found.tsx`
 * and no `error.tsx` anywhere under `app/`, so a mistyped URL served Next's unstyled
 * default: "404 / This page could not be found", on a host that otherwise carries this
 * company's name and nothing else. CCN-external's `app/not-found.tsx` documents the
 * public half of this; the console had it too, and an internal tool is not exempt,
 * because the host is on the public internet and a dead end that shows no identity at
 * all is indistinguishable from a deployment that has gone wrong.
 *
 * WHAT IT MAY NOT DO. This renders in the ROOT layout, outside `app/(app)/`, so it
 * never passes through `requireOperator` and is served to anybody who asks. It is
 * therefore copy and a link and nothing else: no navigation, no counts, no suggestion
 * of what the real routes are called. `tests/routeGuards.test.ts` allow-lists this file
 * by name for exactly that reason, and will fail if it starts reading anything.
 */
export default function NotFound() {
  return (
    <div className="flex min-h-screen items-center justify-center px-4">
      <div className="card w-full max-w-sm p-6">
        <h1 className="text-base font-semibold">CCN Registry</h1>
        <p className="mt-1 text-xs leading-relaxed" style={{ color: 'var(--ink-faint)' }}>
          There is no page at that address. Nothing has gone wrong at your end.
        </p>
        <Link href="/today" className="btn btn-primary mt-4 w-full justify-center">
          Go to the console
        </Link>
      </div>
    </div>
  );
}
