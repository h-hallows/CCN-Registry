/**
 * What an operator reads when an action refuses, and the rule that let seventeen
 * branches be deleted.
 *
 * WHAT WAS THERE. `app/(app)/actions.ts` opened with a seventeen-branch allow-list:
 *
 *   if (err instanceof ReferralError)   return err.message;
 *   if (err instanceof BenchError)      return err.message;
 *   … fifteen more …
 *   if (err instanceof Error)           return err.message;
 *
 * Every named class extends `Error`, so every branch returned exactly what the `Error`
 * branch below it returns. Dead code, and expensive dead code: seventeen imports the
 * file needed for nothing else, seventeen lines a reader has to check before concluding
 * they are all the same, and the thing that made the file hard to split — any new file
 * holding a few actions would have had to import the same seventeen classes to
 * reproduce the default.
 *
 * WHAT MAKES THE DELETION SAFE RATHER THAN TIDY. The sweep below: every `*Error` class
 * exported anywhere under `lib/` must extend `Error`. That is what the one branch rests
 * on, and it covers the eighteenth class somebody writes next year, which the allow-list
 * never would have — adding a class and forgetting the branch was a refusal that
 * reported "Something went wrong" instead of the sentence somebody had written for it.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { messageOf } from '@/lib/domain/actionMessage';

const APP = join(import.meta.dirname, '..');

function sources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry.startsWith('.')) continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) sources(path, out);
    else if (/\.tsx?$/.test(entry)) out.push(path);
  }
  return out;
}

describe('every domain error is shown to the operator', () => {
  /** `export class SomethingError extends X` across lib/. */
  const declarations = sources(join(APP, 'lib')).flatMap((path) => {
    const text = readFileSync(path, 'utf8');
    return [...text.matchAll(/export class (\w*Error) extends (\w+)/g)]
      .map((m) => ({ file: path.replace(APP, ''), name: m[1]!, base: m[2]! }));
  });

  it('finds the error classes, so an empty sweep cannot pass', () => {
    // Seventeen were named in the deleted allow-list. Fewer than that and this sweep is
    // reading the wrong directory.
    expect(declarations.length).toBeGreaterThanOrEqual(15);
  });

  it('is an Error when constructed, which is what the one branch rests on', async () => {
    /*
     * CONSTRUCTED AND TESTED, not read. An earlier version of this asserted that the
     * declaration said `extends Error` literally, and that rule was both too strict and
     * too weak: `extends TypeError` would have failed it while working perfectly, and a
     * class that reached `Error` through two hops would have failed it too. What
     * `messageOf` actually needs is `instanceof Error`, so that is the question asked.
     */
    const broken: string[] = [];
    for (const d of declarations) {
      const specifier = `@${d.file.replace(/\.tsx?$/, '')}`;
      const module = await import(specifier) as Record<string, unknown>;
      const Cls = module[d.name] as (new (message: string) => unknown) | undefined;
      if (typeof Cls !== 'function') {
        broken.push(`${d.file}: ${d.name} is not exported as a constructor`);
        continue;
      }
      const instance = new Cls('a sentence written for the operator');
      if (!(instance instanceof Error)) {
        broken.push(`${d.file}: ${d.name} is not an Error`);
        continue;
      }
      /*
       * Against the instance's OWN message, not against the string passed in.
       * `InspectionRequiredError` takes no argument — it carries the § 1812.528 sentence
       * itself, which is better than letting each call site word it — and an earlier
       * version of this check reported that as "loses its message". What must hold is
       * that whatever sentence the class carries is the sentence the operator reads.
       */
      if (!instance.message.trim()) broken.push(`${d.file}: ${d.name} carries no message`);
      else if (messageOf(instance) !== instance.message) {
        broken.push(`${d.file}: ${d.name} does not reach the operator`);
      }
    }
    expect(
      broken,
      'an error class under lib/ is not an Error, so messageOf answers "Something went '
      + 'wrong." instead of the sentence written for the operator',
    ).toEqual([]);
  });

  it('carries its message through unchanged', () => {
    /*
     * One instance of the behaviour, driven rather than read: a class declared the way
     * the sweep requires, with a sentence of the kind these classes carry.
     */
    class SampleError extends Error {}
    const sentence = 'Record the delivery on the referral first.';
    expect(messageOf(new SampleError(sentence))).toBe(sentence);
  });
});

describe('the other three answers', () => {
  it('shows a database refusal, because those sentences are written for this reader', () => {
    /*
     * A core trigger raises sentences meant for exactly this person — "Case … cannot
     * start: § 1812.533(b)(4) complaint contacts not yet provided to the patient". A
     * generic apology would hide the one thing an operator needs in order to act, and
     * this console has one user, who is also whoever would otherwise read the log.
     */
    const raised = new Error(
      'Case 1 cannot start: § 1812.533(b)(4) complaint contacts not yet provided');
    expect(messageOf(raised)).toMatch(/1812\.533\(b\)\(4\)/);
  });

  it('gives the first field error from a form, not a JSON dump', () => {
    const schema = z.object({ startsOn: z.string().regex(/^\d{4}$/, 'Expected a date') });
    const parsed = schema.safeParse({ startsOn: 'tomorrow' });
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(messageOf(parsed.error)).toBe('Expected a date');
  });

  it('says something rather than nothing when what was thrown is not an error', () => {
    // `throw 'oops'` from a dependency, or a rejected promise with no reason.
    expect(messageOf('oops')).toBe('Something went wrong.');
    expect(messageOf(undefined)).toBe('Something went wrong.');
  });
});
