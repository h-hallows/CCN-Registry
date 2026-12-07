import { z } from 'zod';

/**
 * What the operator reads when an action refuses.
 *
 * SEVENTEEN BRANCHES CAME OUT OF HERE, and every one of them was dead code:
 *
 *   if (err instanceof ReferralError)   return err.message;
 *   if (err instanceof BenchError)      return err.message;
 *   … fifteen more …
 *   if (err instanceof Error)           return err.message;
 *
 * Each named class extends `Error`, so each branch returned exactly what the `Error`
 * branch two lines below it returns. The list cost nothing at runtime and a great deal
 * everywhere else: seventeen imports `app/(app)/actions.ts` needed for no other reason,
 * and seventeen lines a reader has to check before concluding they all say the same
 * thing. It is also what made that file hard to split — any new file holding a handful
 * of actions would have had to import the same seventeen classes to reproduce a
 * behaviour that is already the default.
 *
 * `tests/actionErrors.test.ts` holds the rule that makes the deletion safe rather than
 * merely tidy: every `*Error` class exported anywhere under `lib/` must extend `Error`,
 * so the one branch covers all of them, including the next one somebody writes.
 *
 * AND A DATABASE ERROR'S TEXT IS SHOWN DELIBERATELY. A trigger in core raises sentences
 * written for exactly this reader — "Case … cannot start: § 1812.533(b)(4) complaint
 * contacts not yet provided to the patient" — and replacing those with a generic
 * apology would hide the one thing an operator needs in order to act. This console has
 * one user, who is also the person who would have to read the log otherwise.
 *
 * IT LIVES IN ITS OWN FILE BECAUSE OF THE BUILD, and that is worth recording. It was a
 * plain exported function inside `app/(app)/actions.ts`, which carries `'use server'` —
 * and a server-action module may export nothing but async functions. The suite was
 * perfectly happy; `next build` was not:
 *
 *   x Server Actions must be async functions.  app/(app)/actions.ts:116
 *
 * So it is a module of its own, which it should have been anyway: it is a pure function
 * of an unknown, it is the one place the console decides what a refusal says, and
 * `tests/actionErrors.test.ts` can import it without importing the write surface.
 */
export function messageOf(err: unknown): string {
  if (err instanceof z.ZodError) return err.issues[0]?.message ?? 'Check the form.';
  if (err instanceof Error) return err.message;
  return 'Something went wrong.';
}
