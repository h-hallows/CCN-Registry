/**
 * Every delivery field the database permits writing has something that writes it.
 *
 * WHAT THIS CAUGHT. `disclosures.complaint_contacts_sent_on` was added by core migration
 * 0004, named in 0018's allow-list of settable delivery fields, and read by the public
 * platform — `CCN-external/lib/documents.ts` renders the household's § 1812.533(b)(4)
 * panel as `delivered` when it is set and `due` when it is not. Nothing in either
 * application had ever written it. So that panel read "due" for every household from the
 * day it was built, and no sequence of operator actions could have changed it.
 *
 * WHY THE ALLOW-LIST IS THE RIGHT SOURCE. `disclosure_guard` is an allow-list precisely
 * so that a column added later is refused until somebody names it on purpose. Naming it
 * is a decision that this field is a delivery fact an operator records — which is a
 * promise to write it from somewhere. This test reads the list out of the migration
 * rather than keeping a copy, so the next field added to it is checked by the act of
 * being added.
 *
 * It is a source-level sweep, and that is the right altitude: the question is whether a
 * write exists in the product at all, and a behavioural test can only cover a path
 * somebody already thought to build. The failure here was an absence.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { app, REPO } from './paths';

const GUARD_MIGRATION = join(
  REPO, 'node_modules', '@h-hallows', 'core', 'migrations',
  '0018_a_disclosure_can_produce_what_it_delivered.sql',
);

/** The settable-field list, read out of `disclosure_guard` itself. */
function settableFields(): string[] {
  const sql = readFileSync(GUARD_MIGRATION, 'utf8');
  const block = /DECLARE settable text\[\] := ARRAY\[([\s\S]*?)\]/.exec(sql);
  if (!block) throw new Error('disclosure_guard no longer declares `settable` this way');
  return [...block[1]!.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!).sort();
}

/** Everything in the console that may write to the database. */
function domainSources(): { file: string; source: string }[] {
  const dir = app('lib/domain');
  return readdirSync(dir)
    .filter((f) => f.endsWith('.ts'))
    .map((f) => ({ file: f, source: readFileSync(join(dir, f), 'utf8') }));
}

/**
 * Is there an UPDATE that sets this column? Looks for the column name beside `SET` or a
 * comma in a statement, which is what an assignment looks like in this codebase's SQL.
 * Deliberately loose: a false positive here means somebody wrote the column name in an
 * UPDATE and did not assign it, which is rare, and a false negative would be a rule that
 * fails for the wrong reason.
 */
function hasWriter(column: string, sources: { file: string; source: string }[]): string[] {
  const assignment = new RegExp(`${column}\\s*=`);
  return sources.filter(({ source }) => assignment.test(source)).map(({ file }) => file);
}

describe('the settable delivery fields', () => {
  const fields = settableFields();

  it('reads the allow-list out of the guard, so it cannot drift from a copy', () => {
    expect(fields).toEqual([
      'complaint_contacts_sent_on',
      'nurse_disclosure_method',
      'nurse_disclosure_sent_on',
      'written_method',
      'written_sent_on',
      'written_statement_document_id',
    ]);
  });

  it('every one of them is written by something', () => {
    const sources = domainSources();
    const unwritten = fields.filter((f) => hasWriter(f, sources).length === 0);
    expect(
      unwritten,
      'The database permits an operator to record these delivery facts and nothing in '
      + 'the product records them. A field on the allow-list is a promise that an '
      + 'operator can set it; where the public platform reads one, an unwritten column '
      + 'shows the household "due" forever. Either write it or take it off the list.',
    ).toEqual([]);
  });

  it('names the writer of each, so the sweep is not matching itself', () => {
    const sources = domainSources();
    for (const field of fields) {
      expect(hasWriter(field, sources), field).not.toEqual([]);
    }
    // The two that had writers all along, and the one that did not.
    expect(hasWriter('written_sent_on', sources)).toContain('referral.ts');
    expect(hasWriter('nurse_disclosure_sent_on', sources)).toContain('referral.ts');
    expect(hasWriter('complaint_contacts_sent_on', sources)).toContain('referral.ts');
  });

  it('detects a field that nothing writes', () => {
    /*
     * The planted case. Without it a predicate that had stopped matching — the SQL
     * reformatted, the regex wrong — would report every field as written and this file
     * would pass by checking nothing, which is the precise failure it exists to catch.
     */
    const sources = domainSources();
    expect(hasWriter('a_column_no_migration_ever_added', sources)).toEqual([]);
  });
});
