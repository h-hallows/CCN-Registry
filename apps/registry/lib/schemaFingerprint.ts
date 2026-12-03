import { createHash } from 'node:crypto';

/**
 * A short digest of the applied migration names.
 *
 * Not a secret and not a security control — anybody holding this repository can compute
 * it for any schema. It exists so that "do these two deployments have the same schema"
 * has a one-glance answer that does not require either of them to say what the schema
 * is, which is what `/api/health` used to do by publishing all thirty-nine filenames.
 * Truncated to twelve characters because it is read by eye.
 *
 * WHY IT LIVES HERE AND NOT IN THE ROUTE. It was written in `app/api/health/route.ts`
 * and exported from there, so that the test could reach it. The suite went green, the
 * typecheck went green, and `next build` refused the file: a route module may only
 * export the HTTP verbs and a short list of config fields, and anything else is
 * "not a valid Route export field". Worth recording because of which check caught it —
 * 501 unit tests and `tsc --noEmit` both passed a file that could not be built, and the
 * only thing that knew was the build step. That step is in CI for this reason.
 */
export function fingerprint(appliedNames: readonly string[]): string {
  return createHash('sha256').update(appliedNames.join('\n')).digest('hex').slice(0, 12);
}
