/**
 * What the front page says, and what makes each line of it true.
 *
 * WHY THE CONSOLE HAS A FRONT PAGE AT ALL. `/` redirected to `/today`, which redirects
 * to `/login`, so the first thing anybody saw of this tool was a box asking for an
 * address — with no statement of what it is, and, when the deployment could not send
 * mail, no way of learning that either. Somebody who could not get in had nothing to
 * read.
 *
 * THE REFUSALS ARE BOUND TO INVARIANT IDS. Each line below names a test in
 * `@h-hallows/core`'s own suite, and `tests/frontDoor.test.ts` asserts every id here is
 * in `INVARIANT_TEST_IDS` — which core's suite in turn holds to the tests themselves. So
 * a claim on this page cannot outlive the construction that makes it true: retire the
 * invariant and the page fails to build rather than going on asserting it. Same posture
 * as the claims register on the public platform, applied to the one surface that
 * describes the tool rather than the service.
 */
import { INVARIANT_TEST_IDS } from '@h-hallows/core/claims';

export interface Refusal {
  /** The id of the test that makes it true. */
  testId: (typeof INVARIANT_TEST_IDS)[number];
  what: string;
  why: string;
}

/**
 * The things this console has no button for, and could not grow one for without a
 * migration and a failing test.
 *
 * NOT A FEATURE LIST IN REVERSE. Each of these is a factor in the employment test a
 * nurses' registry is measured against, so a console that offered any of them would be
 * evidence against the business that ran it. That is why they are absent from the
 * schema rather than hidden in the interface.
 */
export const REFUSALS: readonly Refusal[] = [
  {
    testId: 'I5.rates-provider-set',
    what: 'Set, suggest or cap what a nurse charges',
    why: 'The rate belongs to the person doing the work and is negotiated with the '
      + 'household. No column holds a default and no screen computes one.',
  },
  {
    testId: 'I2.no-work-direction',
    /*
     * THE LINT REFUSED THE FIRST WORDING OF THIS ONE, which is the rule proving the
     * line. It read "Keep a task list, a care plan or a shift roster" — and `task` is a
     * forbidden identifier under I2 in every file of every repository, because the
     * cheapest way for work direction to arrive is somebody naming a column after it.
     * The rule is blunt on purpose and does not read prose from code. Saying it without
     * the word is no loss: what matters is the list, not what it is called.
     */
    what: 'Keep a list of what somebody must do, or a shift roster',
    why: 'A list of what a nurse must do is work direction. There is no table that '
      + 'could hold one, which is a stronger statement than a missing screen.',
  },
  {
    testId: 'I6.no-provider-charge',
    what: 'Take anything out of what a nurse earns',
    why: 'The fee is charged to the household. Nothing anywhere deducts from the other '
      + 'side, and § 1812.530 bars charging a nurse to be on a roster at all.',
  },
  {
    testId: 'T61.no-fee-in-window',
    what: 'Charge again for a referral that did not work',
    why: 'A trigger refuses a fee inside the fourteen-day window. The promise and the '
      + 'database enforce each other rather than agreeing by convention.',
  },
  {
    testId: 'I13.reviews-name-no-provider',
    what: 'Publish a review that names the nurse',
    why: 'A review attaches to the registry. A published one that names or near-names a '
      + 'referred provider is refused by the database, not by a moderator.',
  },
  {
    testId: 'T55.matcher-cannot-read-consent',
    what: 'Let whoever matches a family see who agreed to be advertised',
    why: 'The matching role cannot read marketing consent, so a shortlist cannot be '
      + 'influenced by who said yes to a photograph.',
  },
];

/** The four audiences, which is the whole access model and is worth saying plainly. */
export const AUDIENCES: readonly { who: string; sees: string }[] = [
  { who: 'Families', sees: 'their own case, their own documents, and the people put forward to them' },
  { who: 'Nurses and caregivers', sees: 'their own profile, their own credentials, and the work offered to them' },
  { who: 'Referral partners', sees: 'the referrals they sent, and only what the family agreed to share' },
  { who: 'Operators', sees: 'everything, with every read written to an audit log' },
];
