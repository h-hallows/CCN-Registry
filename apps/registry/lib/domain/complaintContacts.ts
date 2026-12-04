import { hasTextToDeliver, STATUTORY_STATUS } from '@h-hallows/core/domain';

/**
 * What the case screen should offer about the § 1812.533(b)(4) complaint contacts.
 *
 * WHY THIS IS A FUNCTION AND NOT THREE NESTED TERNARIES IN THE PAGE. The panel has a
 * state the product has never been in — the contacts filled in — and a state it is in
 * today and cannot leave: the document's text is an empty string, because nobody has
 * supplied the District Attorney's or the Department of Consumer Affairs' address. A
 * form rendered in that state would let an operator record, permanently and immutably,
 * that they delivered a document which does not exist.
 *
 * So the page must not offer the form today, and MUST offer it the day counsel fills the
 * contacts in. That second half is the part that goes wrong silently: a control gated on
 * a condition nobody can reach is this project's most repeated defect, and a control
 * that stays hidden after the condition clears is the same defect wearing the opposite
 * sign. Returning the decision by name means both branches are reachable in a test
 * without rendering anything, which is why the decision is here rather than in the JSX.
 */
export type ComplaintContactsPanel =
  /** Recorded. The date is immutable; the screen states it and offers nothing. */
  | { show: 'delivered'; on: string }
  /**
   * There is no document to deliver, so there is nothing truthful to record. Carries the
   * status so the screen can say which kind of not-ready this is.
   */
  | { show: 'blocked'; status: string }
  /** There is a text. The operator records when and how they gave it over. */
  | { show: 'form' };

export function complaintContactsPanel(
  sentOn: string | null,
): ComplaintContactsPanel {
  if (sentOn) return { show: 'delivered', on: sentOn };
  if (!hasTextToDeliver('complaints')) {
    return { show: 'blocked', status: STATUTORY_STATUS.complaints };
  }
  return { show: 'form' };
}

/**
 * Why the operator cannot record it, in the words the screen uses.
 *
 * Separate from the panel decision because it is copy, and because an operator reading
 * "you cannot do this" is owed the reason and the name of whoever can lift it. Saying
 * only that a document is "not available" invites somebody to record the delivery
 * against the residence disclosure instead, which is a different obligation.
 */
export const COMPLAINT_CONTACTS_BLOCKED =
  'The complaint contacts document has no text yet: the District Attorney\'s and the '
  + 'Department of Consumer Affairs\' addresses and telephone numbers have not been '
  + 'supplied, so Civil Code § 1812.533(b)(4)\'s notice does not exist to be given. '
  + 'Recording a delivery here would put a statement in the compliance record that '
  + 'nobody could have made. This is counsel\'s item, and this form appears by itself '
  + 'once the contacts are filled in.';
