/**
 * The § 1812.533(b)(4) complaint contacts: the half of that subdivision this product
 * could not record.
 *
 * `disclosures.complaint_contacts_sent_on` arrived with core migration 0004, was named
 * in 0018's allow-list of settable delivery fields, and is read by the public platform
 * to tell a household whether they have the document. Nothing in either application ever
 * wrote it, so that panel said "due" for every household from the day it was built and
 * no operator action could change it. `tests/deliveryColumns.test.ts` is the rule that
 * refuses the next one of these; this file is the behaviour of the writer.
 *
 * THE AWKWARD PART, AND WHY THE MOCK IS HERE. The contacts have no text today — nobody
 * has supplied the District Attorney's or the Department of Consumer Affairs' details —
 * so the writer refuses, and its successful path cannot be reached by any input. A write
 * path that exists, is correct and is unreachable is exactly the defect this file is
 * about, so the reachable-today behaviour is tested against the real core and the path
 * that opens the day counsel fills them in is tested with `hasTextToDeliver` mocked.
 * Without that second half, the fix for an unwritten column would be another untested
 * writer.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { DbHandle } from '@h-hallows/core/db';
import { providerIdByName, seededDb, TEST_CTX } from '@h-hallows/core/testing';
import { STATUTORY_STATUS } from '@h-hallows/core/domain';
import {
  COMPLAINT_CONTACTS_BLOCKED, complaintContactsPanel,
} from '@/lib/domain/complaintContacts';

/** Flipped by the suite below to stand in for counsel supplying the contacts. */
const state = vi.hoisted(() => ({ contactsHaveText: false }));

vi.mock('@h-hallows/core/domain', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@h-hallows/core/domain')>();
  return {
    ...actual,
    hasTextToDeliver: (key: string) =>
      (key === 'complaints' ? state.contactsHaveText : actual.hasTextToDeliver(key as never)),
  };
});

const { makeReferral, markComplaintContactsDelivered, markNurseDisclosureDelivered } =
  await import('@/lib/domain/referral');

let db: DbHandle;
beforeAll(async () => { db = await seededDb(); });

async function nursingReferral(name: string): Promise<{ caseId: string; disclosureId: string }> {
  /*
   * The physician and the care-recipient address are supplied because core's
   * assert_physician_for_skilled and § 1812.533(b)(4) both want them for the referral of
   * a nurse. The fixture agrees with the statute rather than working around it.
   */
  const [household] = await db.query<{ id: string }>(
    `INSERT INTO households (display_name, dm_name, cr_area, physician_name,
                             cr_name, cr_address)
     VALUES ($1, $2, 'Beverly Hills', 'Dr Contacts', $3,
             '9 Contacts Way, Beverly Hills, CA')
     RETURNING id`,
    [name, `${name} Decision Maker`, `${name} Recipient`],
  );
  const [kase] = await db.query<{ id: string }>(
    `INSERT INTO cases (household_id, status, care, starts_on, fee_pct)
     VALUES ($1, 'matching', 'companion',
             (now() AT TIME ZONE 'America/Los_Angeles')::date, 18)
     RETURNING id`,
    [household!.id],
  );
  // Rosalind Pham is an RN, so core 0027 arms the Chapter 7 flag on the disclosure.
  const providerId = await providerIdByName(db, 'Rosalind Pham');
  const { disclosureId } = await makeReferral(TEST_CTX, {
    caseId: kase!.id, providerId, disclosedTo: name, disclosedBy: 'operator',
    method: 'phone', spokenDisclosureGiven: true,
  });
  return { caseId: kase!.id, disclosureId };
}

const today = () => new Date().toISOString().slice(0, 10);

describe('while the contacts have no text', () => {
  beforeAll(() => { state.contactsHaveText = false; });

  it('core still says so, which is what the refusal reads', () => {
    // If this ever changes, the refusal below stops being the live behaviour and the
    // rest of this suite is testing a path nobody takes.
    expect(STATUTORY_STATUS.complaints).toBe('unfilled');
  });

  it('refuses to record a delivery, naming the two offices', async () => {
    const { disclosureId } = await nursingReferral('Unfilled Contacts');
    await expect(markComplaintContactsDelivered(
      TEST_CTX, disclosureId, today(), 'operator',
    )).rejects.toThrow(/complaint contacts have no text yet/);
  });

  it('writes nothing when it refuses', async () => {
    const { disclosureId } = await nursingReferral('Nothing Written');
    await expect(markComplaintContactsDelivered(
      TEST_CTX, disclosureId, today(), 'operator',
    )).rejects.toThrow();
    const [row] = await db.query<{ sent_on: string | null }>(
      `SELECT complaint_contacts_sent_on AS sent_on FROM disclosures WHERE id = $1`,
      [disclosureId],
    );
    expect(row!.sent_on).toBeNull();
    // And no audit row claiming otherwise: a refusal that logs an update is worse than
    // one that writes, because the log is what somebody reads later.
    const [audited] = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM audit_log
        WHERE entity = 'disclosure' AND entity_id = $1
          AND diff ? 'complaintContactsSentOn'`,
      [disclosureId],
    );
    expect(audited!.n).toBe(0);
  });

  it('the screen offers no form, and says whose item it is', () => {
    const panel = complaintContactsPanel(null);
    expect(panel.show).toBe('blocked');
    expect(COMPLAINT_CONTACTS_BLOCKED).toMatch(/counsel/);
    expect(COMPLAINT_CONTACTS_BLOCKED).toMatch(/1812\.533\(b\)\(4\)/);
  });
});

describe('once counsel supplies the contacts', () => {
  beforeAll(() => { state.contactsHaveText = true; });

  it('the form appears by itself, with no other change', () => {
    /*
     * The assertion that matters most in this file. A control that unhides itself when
     * its condition clears is the thing that did NOT happen for the two empty registers
     * or for the nurse-disclosure flag: the gate was armed years after the column
     * existed, and in between every screen looked finished.
     */
    expect(complaintContactsPanel(null).show).toBe('form');
  });

  it('records the delivery, on the record and in the timeline', async () => {
    const { caseId, disclosureId } = await nursingReferral('Filled Contacts');
    await markComplaintContactsDelivered(TEST_CTX, disclosureId, '2026-12-04', 'Operator');

    const [row] = await db.query<{ sent_on: string }>(
      `SELECT complaint_contacts_sent_on::text AS sent_on FROM disclosures WHERE id = $1`,
      [disclosureId],
    );
    expect(row!.sent_on).toBe('2026-12-04');

    const [entry] = await db.query<{ body: string }>(
      `SELECT body FROM timeline_entries
        WHERE case_id = $1 AND body LIKE '%Complaint contacts%' ORDER BY at DESC LIMIT 1`,
      [caseId],
    );
    expect(entry!.body).toMatch(/1812\.533\(b\)\(4\)/);
    expect(entry!.body).toMatch(/Rosalind Pham/);

    const [audited] = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM audit_log
        WHERE entity = 'disclosure' AND entity_id = $1
          AND diff ? 'complaintContactsSentOn'`,
      [disclosureId],
    );
    expect(audited!.n).toBe(1);
  });

  it('is settable once, like every other delivery fact', async () => {
    const { disclosureId } = await nursingReferral('Twice Contacts');
    await markComplaintContactsDelivered(TEST_CTX, disclosureId, '2026-12-04', 'Operator');
    await expect(markComplaintContactsDelivered(
      TEST_CTX, disclosureId, '2026-12-05', 'Operator',
    )).rejects.toThrow(/already recorded as delivered/);
    const [row] = await db.query<{ sent_on: string }>(
      `SELECT complaint_contacts_sent_on::text AS sent_on FROM disclosures WHERE id = $1`,
      [disclosureId],
    );
    expect(row!.sent_on).toBe('2026-12-04');
  });

  it('refuses a referral Chapter 7 does not reach', async () => {
    /*
     * The flag is derived from who was referred, so a companion referral never arms it.
     * Recording § 1812.533(b)(4) against one would put an obligation on the record that
     * was never owed — the same refusal the residence disclosure makes, for the same
     * reason, and worth asserting separately because they are separate writers.
     */
    const [household] = await db.query<{ id: string }>(
      `INSERT INTO households (display_name, dm_name, cr_area, physician_name,
                               cr_name, cr_address)
       VALUES ('Not Chapter Seven', 'NCS Decision Maker', 'Malibu', 'Dr None',
               'NCS Recipient', '3 No Way, Malibu, CA')
       RETURNING id`,
    );
    const [kase] = await db.query<{ id: string }>(
      `INSERT INTO cases (household_id, status, care, starts_on, fee_pct)
       VALUES ($1, 'matching', 'companion',
               (now() AT TIME ZONE 'America/Los_Angeles')::date, 18)
       RETURNING id`,
      [household!.id],
    );
    const providerId = await providerIdByName(db, 'Esperanza Cruz');
    const { disclosureId } = await makeReferral(TEST_CTX, {
      caseId: kase!.id, providerId, disclosedTo: 'Not Chapter Seven',
      disclosedBy: 'operator', method: 'phone', spokenDisclosureGiven: true,
    });
    const [armed] = await db.query<{ required: boolean }>(
      `SELECT nurse_disclosure_required AS required FROM disclosures WHERE id = $1`,
      [disclosureId],
    );
    expect(armed!.required, 'the fixture needs a provider Chapter 7 does not cover')
      .toBe(false);

    await expect(markComplaintContactsDelivered(
      TEST_CTX, disclosureId, today(), 'operator',
    )).rejects.toThrow(/obligation that does not exist/);
  });

  it('is a separate record from the residence disclosure', async () => {
    // One date cannot answer for two documents — the mistake core 0038 corrected for
    // statutory_version, where one column answered for four texts.
    const { disclosureId } = await nursingReferral('Both Documents');
    await markComplaintContactsDelivered(TEST_CTX, disclosureId, '2026-12-04', 'Operator');
    const [a] = await db.query<{ nurse: string | null; contacts: string }>(
      `SELECT nurse_disclosure_sent_on::text AS nurse,
              complaint_contacts_sent_on::text AS contacts
         FROM disclosures WHERE id = $1`,
      [disclosureId],
    );
    expect(a!.contacts).toBe('2026-12-04');
    expect(a!.nurse, 'recording the contacts must not satisfy the residence disclosure')
      .toBeNull();

    await markNurseDisclosureDelivered(
      TEST_CTX, disclosureId, '2026-12-04', 'in person', 'Operator');
    const [b] = await db.query<{ nurse: string }>(
      `SELECT nurse_disclosure_sent_on::text AS nurse FROM disclosures WHERE id = $1`,
      [disclosureId],
    );
    expect(b!.nurse).toBe('2026-12-04');
  });
});
