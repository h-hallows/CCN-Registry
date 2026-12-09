/**
 * What to say about this deployment's database, in one sentence.
 *
 * EXTRACTED BECAUSE THERE ARE NOW TWO READERS. It was a local function in
 * `app/page.tsx`, which is the page a signed-in operator never saw — so the one place
 * the console could say "4 migrations behind this build" was the one place the operator
 * could not reach. The signed-in layout now carries the same line in a banner, and a
 * second copy of this wording would drift from the first.
 *
 * IT BRANCHES ON `schema`, NOT ON `database`, and that distinction is a bug this file
 * exists to keep fixed. An earlier version printed "schema current" over a database
 * whose schema was absent, and reported a refused connection as "Connected, but no
 * schema has been applied. Run: npm run db:deploy" — wrong in both halves, and it sent
 * the reader off to migrate a database that was not answering.
 */
import type { SchemaState } from '@/lib/schemaState';

export function databaseLine(state: SchemaState): string {
  if (state.database === 'not_configured') {
    return 'No connection string is set on this deployment';
  }
  if (state.database === 'unreachable') return 'Configured, and it did not answer';
  if (state.schema === 'absent') return 'Connected, and no schema has been applied';
  if (state.schema === 'unknown') return 'Connected, and this build cannot tell';
  if (state.pending > 0) {
    return `Connected, ${state.pending} migration${state.pending === 1 ? '' : 's'} `
      + 'behind this build';
  }
  return 'Connected, schema current';
}
