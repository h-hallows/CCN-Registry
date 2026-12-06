/**
 * Every `ORDER BY … LIMIT` in this console breaks its ties.
 *
 * WHY THERE IS A SWEEP FOR THIS. An unordered — or tied — `ORDER BY … LIMIT 1` returning a
 * different row than intended has now been found in this project TEN times, and
 * `V1-REVIEW.md § 4.3` keeps the count. Every previous fix was the instance: add a column
 * to that one query. The defect is not in any of those queries, it is in the shape, so
 * this is the rule.
 *
 * What a tie costs, from the three found this round:
 *
 *   - `feeSchedule.ts` picked an arbitrary one of two schedules effective the same day,
 *     and the delivery queue then could not be cleared: the screen named one id and the
 *     unique index refused the other.
 *   - `measure.ts` `failures()` audited a DIFFERENT set of households on two identical
 *     page loads, so the § 3.8 read trail for a family could be missing the read that
 *     happened.
 *   - `applications.ts` named one arbitrary existing provider as the duplicate of an
 *     applicant, and "two caregivers called Maria Garcia is ordinary" is that module's
 *     own comment.
 *
 * WHAT COUNTS AS BROKEN. The last term of the ordering must be something unique within
 * the result: a primary key (`id`, `x.id`, `*_id`), or `version`, which is UNIQUE on
 * `fee_schedules`. A timestamp is not a tiebreak — `created_at` ties in the seed, in
 * fixtures, and in any two rows written by one transaction, which is exactly how this
 * defect has reached production before.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { app } from './paths';

/**
 * Orderings that are total without naming a key, each with the reason. An entry here is a
 * claim that the ordering columns are already unique within the result set.
 */
const ALREADY_TOTAL: Record<string, string> = {
  'lib/queries/measure.ts:month': 'case_month_hours is keyed (case_id, month) and this '
    + 'query is scoped to one case, so month is unique within the result.',
  'lib/queries/feeScheduleSql.ts:version': 'fee_schedules.version is UNIQUE — it is the '
    + 'tiebreak, and this is the module the others were consolidated into.',
};

function sources(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name.startsWith('.')) continue;
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.tsx?$/.test(full)) out.push(full);
    }
  };
  walk(app('lib'));
  walk(app('app'));
  return out;
}

/** `id`, `p.id`, `provider_id`, `version` — something unique in the result. */
function isTiebreak(term: string): boolean {
  const bare = term.trim().toLowerCase().replace(/\s+(asc|desc)$/, '');
  return /(^|\.|_)id$/.test(bare) || /(^|\.)version$/.test(bare);
}

describe('no LIMIT decides between rows by accident', () => {
  const found: { where: string; ordering: string; last: string }[] = [];

  /**
   * Prose out, code in.
   *
   * The first version of this scanned the raw text and flagged
   * `lib/queries/feeScheduleSql.ts`, whose header QUOTES the untied query it exists to
   * replace. A rule that cannot tell an example from the thing it is about has to be
   * satisfied by deleting the explanation, which is the opposite of what is wanted here.
   *
   * Block comments go, and so do lines that are only a line comment or a JSDoc
   * continuation. Nothing inside a template literal starts a line with `//` or `*` in
   * this codebase's SQL, and SQL's own `--` comments are stripped per ordering below.
   */
  const code = (text: string) => text
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .split('\n')
    .filter((l) => !/^\s*(\/\/|\*)/.test(l))
    .join('\n');

  for (const file of sources()) {
    const text = code(readFileSync(file, 'utf8'));
    // An ORDER BY and the LIMIT that follows it inside the same SQL string. `[^`;]` keeps
    // it inside one template literal and one statement.
    for (const m of text.matchAll(/ORDER\s+BY\s+([^`;]*?)\s+LIMIT\b/gis)) {
      const ordering = m[1]!.replace(/--[^\n]*/g, ' ').replace(/\s+/g, ' ').trim();
      // Split on commas that are not inside parentheses: `chapter_7_applies(a, b) DESC`
      // is one term.
      const terms: string[] = [];
      let depth = 0;
      let buf = '';
      for (const ch of ordering) {
        if (ch === '(') depth += 1;
        if (ch === ')') depth -= 1;
        if (ch === ',' && depth === 0) { terms.push(buf); buf = ''; continue; }
        buf += ch;
      }
      terms.push(buf);
      const last = terms[terms.length - 1]!.trim();
      found.push({
        where: `${relative(app('.'), file).split('\\').join('/')}:${last.split(/\s/)[0]}`,
        ordering,
        last,
      });
    }
  }

  it('found the queries at all, so an empty sweep cannot pass', () => {
    expect(found.length, 'no ORDER BY … LIMIT found; the detector has stopped matching')
      .toBeGreaterThan(10);
  });

  it('every one of them ends on something unique', () => {
    const untied = found
      .filter((f) => !isTiebreak(f.last) && !(f.where in ALREADY_TOTAL))
      .map((f) => `${f.where}  ORDER BY ${f.ordering.slice(0, 80)}`);
    expect(untied, 'A LIMIT over a tied ordering returns whichever row the plan produced, '
      + 'and this project has shipped that defect ten times. End the ordering on a key, '
      + 'or add it to ALREADY_TOTAL with the reason its columns are unique.')
      .toEqual([]);
  });

  it('and the detector can tell a tiebreak from a timestamp', () => {
    // Planted. A predicate that stopped matching would report the console clean.
    expect(isTiebreak('id')).toBe(true);
    expect(isTiebreak('p.id')).toBe(true);
    expect(isTiebreak('a.referral_id')).toBe(true);
    expect(isTiebreak('version DESC')).toBe(true);
    expect(isTiebreak('created_at DESC')).toBe(false);
    expect(isTiebreak('full_name')).toBe(false);
    expect(isTiebreak('(p.license_number IS NOT NULL) DESC')).toBe(false);
  });

  it('every exception names a reason', () => {
    for (const [where, why] of Object.entries(ALREADY_TOTAL)) {
      expect(why.length, `${where} is excepted without a reason`).toBeGreaterThan(40);
    }
  });
});
