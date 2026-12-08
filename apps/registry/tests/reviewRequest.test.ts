/**
 * The review request as the console presents it — work order 04 T58.
 *
 * The rules themselves are core's and are tested at the database there. What is left
 * here is the half a screen can get wrong: who the form defaults to, what it refuses to
 * ask, and whether the recipient kind is something an operator can assert rather than
 * something the server works out.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DbHandle } from '@h-hallows/core/db';
import { seededDb, TEST_CTX } from '@h-hallows/core/testing';
import { REVIEW_REQUEST_CLAIM_ID } from '@h-hallows/core/domain';
import { recordReviewRequest, reviewRequestState } from '@/lib/queries/reviewRequest';

const ROOT = new URL('..', import.meta.url).pathname;
const source = (p: string) => readFileSync(join(ROOT, p), 'utf8');

/** Code without its prose: block comments, line comments and JSX comments. */
const strip = (text: string) => text
  .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, ' ')
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/^\s*\/\/.*$/gm, ' ');

let db: DbHandle;
beforeAll(async () => { db = await seededDb(); });

async function ripeCase(): Promise<string> {
  const [c] = await db.query<{ id: string }>(
    `SELECT c.id FROM cases c JOIN referrals r ON r.case_id = c.id
      WHERE NOT EXISTS (SELECT 1 FROM review_requests rr WHERE rr.case_id = c.id)
      GROUP BY c.id HAVING min(r.referred_at) < now() - interval '20 days' LIMIT 1`);
  expect(c, 'no unasked case is past the gate, so this would assert nothing').toBeTruthy();
  return c!.id;
}

describe('the form defaults to the person who arranged the care', () => {
  it('offers the household contact, not the care recipient', async () => {
    const id = await ripeCase();
    const state = await reviewRequestState(TEST_CTX, id);
    const [h] = await db.query<{ dm_name: string; cr_name: string | null }>(
      `SELECT h.dm_name, h.cr_name FROM cases c JOIN households h ON h.id = c.household_id
        WHERE c.id = $1`, [id]);

    expect(state.contactName).toBe(h!.dm_name);
    /*
     * And explicitly not the other one. `dm_name` happening to equal the default is not
     * the same assertion as the default not being the care recipient, and on a fixture
     * where both are set only the second one would catch a swapped column.
     */
    if (h!.cr_name && h!.cr_name !== h!.dm_name) {
      expect(state.contactName).not.toBe(h!.cr_name);
    }
  });

  it('renders the registered wording rather than a template of its own', async () => {
    const state = await reviewRequestState(TEST_CTX, await ripeCase());
    expect(state.templateText).toMatch(/work for you, not for us/);
  });
});

describe('the recipient kind is derived and not asserted', () => {
  it('records the household contact when the address matches theirs', async () => {
    const id = await ripeCase();
    const [h] = await db.query<{ dm_name: string; dm_email: string | null }>(
      `SELECT h.dm_name, h.dm_email FROM cases c JOIN households h ON h.id = c.household_id
        WHERE c.id = $1`, [id]);
    expect(h!.dm_email, 'the fixture household has no address').toBeTruthy();

    await recordReviewRequest(TEST_CTX, {
      caseId: id,
      recipientName: h!.dm_name,
      recipientEmail: h!.dm_email!.toUpperCase(),
      /*
       * A reason supplied for a request that is NOT an override. The CHECK forbids both
       * together, and the server drops the reason rather than passing it through and
       * being refused — an operator who typed one into a field they then corrected
       * should not be told off for it.
       */
      overrideReason: 'typed this and then changed my mind',
    });

    const [row] = await db.query<{ kind: string; reason: string | null }>(
      `SELECT recipient_kind AS kind, override_reason AS reason
         FROM review_requests WHERE case_id = $1`, [id]);
    expect(row).toEqual({ kind: 'household_contact', reason: null });
  });

  it('records an override when it does not, whether or not anybody said so', async () => {
    const id = await ripeCase();
    await recordReviewRequest(TEST_CTX, {
      caseId: id,
      recipientName: 'A neighbour',
      recipientEmail: 'someone.else@example.com',
      overrideReason: 'she asked us to send it to her daughter instead',
    });
    const [row] = await db.query<{ kind: string; reason: string | null }>(
      `SELECT recipient_kind AS kind, override_reason AS reason
         FROM review_requests WHERE case_id = $1`, [id]);
    expect(row!.kind).toBe('other');
    expect(row!.reason).toMatch(/daughter/);
  });

  it('is refused by the database when the override has no reason', async () => {
    const id = await ripeCase();
    await expect(recordReviewRequest(TEST_CTX, {
      caseId: id, recipientName: 'Someone', recipientEmail: 'nobody@example.com',
    })).rejects.toThrow();
  });

  /*
   * The shape of the rule, not one instance of it: no form on this screen may carry a
   * field naming the recipient kind. A checkbox would be the operator's own answer to
   * the question the column exists to record, ticked by whoever is in a hurry.
   */
  it('has no field for it on the form', () => {
    const text = source('components/ReviewRequest.tsx');
    expect(text).not.toMatch(/name="recipientKind"|name="isHouseholdContact"/);
  });
});

describe('there is no incentive field, on the screen either', () => {
  it('offers nothing to anybody', () => {
    /*
     * COMMENTS STRIPPED FIRST, because the screen's own header says "there is no
     * incentive field" and the first version of this matched that sentence. Noticing
     * the absence of the field is most of the point of the comment, and a rule that
     * cannot tell its own explanation from a violation gets satisfied by deleting the
     * explanation. The rule is about what renders, so the check is about what renders.
     */
    const text = strip(source('components/ReviewRequest.tsx')).toLowerCase();
    for (const word of [
      'incentive', 'gift card', 'voucher', 'discount', 'reward', 'in exchange',
      'thank you gift',
    ]) {
      expect(text, `the review request screen mentions "${word}"`).not.toContain(word);
    }
  });

  it('writes the registered template id and never a body of its own', () => {
    const text = source('lib/queries/reviewRequest.ts');
    expect(text).toContain('REVIEW_REQUEST_CLAIM_ID');
    expect(REVIEW_REQUEST_CLAIM_ID).toBe('review.request-asks-about-the-registry');
    /*
     * No INSERT writing a body column, because there is no body column — the words live
     * in the register and the row names which ones. This catches the change where
     * somebody adds one "just for a custom note".
     */
    expect(text).not.toMatch(/body\s*[,)]|message_text/);
  });
});

describe('the refusal says why, not which constraint', () => {
  it('carries the argument rather than a constraint name', async () => {
    const [c] = await db.query<{ id: string }>(
      `SELECT id FROM cases WHERE NOT EXISTS (
         SELECT 1 FROM referrals r WHERE r.case_id = cases.id) LIMIT 1`);
    expect(c, 'the seed has no unreferred case').toBeTruthy();
    const state = await reviewRequestState(TEST_CTX, c!.id);
    expect(state.verdict).toMatchObject({ ok: false, reason: 'no_referral' });
    expect((state.verdict as { message: string }).message)
      .not.toMatch(/constraint|CHECK|violates/i);
  });
});
