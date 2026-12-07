/**
 * Invariants that live in the console rather than in the schema.
 *
 * The database-level half of this — append-only triggers, check constraints, enum
 * membership, the physician trigger — is in @h-hallows/core's own suite, so it cannot be
 * weakened in one app without the other noticing. What is here is the behaviour of the
 * code that writes through those constraints: the referral transaction, and the query
 * layer that must never hand an ineligible provider to the UI.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '@h-hallows/core/db';
import { caseIdWhere, expectRejection, providerIdByName, seededDb, TEST_CTX } from '@h-hallows/core/testing';
import {
  endEngagement, makeReferral, markNurseDisclosureDelivered, markWrittenStatementSent,
  recordReferralOutcome, ReferralError,
} from '@/lib/domain/referral';
import { shortlistFor } from '@/lib/queries/match';
import { civilLA, formatISODate } from '@h-hallows/core/domain';

let db: DbHandle;

beforeAll(async () => { db = await seededDb(); });

describe('I12 — an ineligible provider never reaches a shortlist', () => {
  it('excludes every ineligible provider at the query layer, for every case', async () => {
    const cases = await db.query<{ id: string }>(`SELECT id FROM cases WHERE status <> 'ended'`);
    expect(cases.length).toBeGreaterThan(5);

    const ineligible = new Set(
      (await db.query<{ id: string }>(
        `SELECT id FROM providers WHERE status <> 'active'`,
      )).map((r) => r.id),
    );
    expect(ineligible.size).toBeGreaterThan(0);

    for (const { id } of cases) {
      const shortlist = await shortlistFor(TEST_CTX, id);
      expect(shortlist).not.toBeNull();
      for (const entry of shortlist!.eligible) {
        expect(ineligible.has(entry.providerId)).toBe(false);
      }
      // Whatever else is true, nothing with a blocking credential may be in the list.
      for (const entry of shortlist!.eligible) {
        // Every expiry comparison in this system runs in California. `current_date` is
        // the server's date, which on a UTC host is a day ahead of Pacific between 5pm
        // and midnight — enough to call a credential expiring today 'expired' and fail
        // this test against an application that correctly calls it 'critical'.
        const blocking = await db.query(
          `SELECT 1 FROM credentials
            WHERE provider_id = $1 AND deleted_at IS NULL
              AND expires_on IS NOT NULL
              AND expires_on < (now() AT TIME ZONE 'America/Los_Angeles')::date`,
          [entry.providerId],
        );
        expect(blocking).toHaveLength(0);
      }
    }
  });

  it('gives a specific reason for each excluded provider', async () => {
    const caseId = await caseIdWhere(db, `c.care = 'skilled_nursing' AND c.status = 'active'`);
    const shortlist = await shortlistFor(TEST_CTX, caseId);
    expect(shortlist!.excluded.length).toBeGreaterThan(0);
    for (const e of shortlist!.excluded) {
      expect(e.exclusion.detail.length).toBeGreaterThan(5);
      expect(e.exclusion.code).toBeTruthy();
    }
  });

  it('never exposes credential detail for an excluded provider', async () => {
    const caseId = await caseIdWhere(db, `c.status = 'active'`);
    const shortlist = await shortlistFor(TEST_CTX, caseId);
    for (const e of shortlist!.excluded) {
      expect(Object.keys(e).sort()).toEqual(['exclusion', 'fullName', 'providerId', 'type']);
    }
  });
});

describe('I3 — no referral without a disclosure, through the sanctioned path', () => {
  it('refuses to record a referral unless the spoken disclosure is confirmed', async () => {
    const caseId = await caseIdWhere(db, `c.status = 'matching' AND c.care = 'overnight_newborn'`);
    const providerId = await providerIdByName(db, 'Rosalind Pham');
    await expect(makeReferral(TEST_CTX, {
      caseId, providerId, disclosedTo: 'Edith Shaw', disclosedBy: 'operator',
      method: 'phone', spokenDisclosureGiven: false,
    })).rejects.toThrow(ReferralError);
  });

  it('refuses to record a referral with no named recipient of the disclosure', async () => {
    const caseId = await caseIdWhere(db, `c.status = 'matching' AND c.care = 'overnight_newborn'`);
    const providerId = await providerIdByName(db, 'Rosalind Pham');
    await expect(makeReferral(TEST_CTX, {
      caseId, providerId, disclosedTo: '   ', disclosedBy: 'operator',
      method: 'phone', spokenDisclosureGiven: true,
    })).rejects.toThrow(/name of the person/i);
  });

  it('writes the disclosure and the referral in one transaction, or neither', async () => {
    const caseId = await caseIdWhere(db, `c.status = 'matching' AND c.care = 'overnight_newborn'`);
    /*
     * A CNA, not the RN this used to pass. Core 0029 keys Chapter 7 on the referred
     * provider, so referring a nurse to this case now requires an ordering physician
     * and the five § 1812.529 facts — which the Shaw household does not have, and
     * correctly does not, because nobody has had that conversation with them. This test
     * is about whether the disclosure and the referral go in together; a referral it can
     * lawfully make is the right fixture for it.
     */
    const providerId = await providerIdByName(db, 'Yolanda Brooks');
    const before = await db.query<{ n: string }>(`SELECT count(*) AS n FROM disclosures`);

    const result = await makeReferral(TEST_CTX, {
      caseId, providerId, disclosedTo: 'Edith Shaw', disclosedBy: 'operator',
      method: 'phone', spokenDisclosureGiven: true, now: new Date('2026-10-24T17:00:00Z'),
    });

    expect(result.writtenDueOn).toBe('2026-10-28');     // three CA business days, over a weekend
    const after = await db.query<{ n: string }>(`SELECT count(*) AS n FROM disclosures`);
    expect(Number(after[0]!.n)).toBe(Number(before[0]!.n) + 1);

    const [ref] = await db.query<{ disclosure_id: string }>(
      `SELECT disclosure_id FROM referrals WHERE id = $1`, [result.referralId],
    );
    expect(ref!.disclosure_id).toBe(result.disclosureId);
  });

  it('rolls back the disclosure when the referral cannot be written', async () => {
    /*
     * This used to pass an all-zeros provider id, which fails in
     * assertProviderEligible BEFORE the disclosure is ever inserted — so the
     * assertion that the count was unchanged was satisfied trivially and would have
     * passed against an implementation with no transaction at all. That is the
     * failure mode INVARIANTS.md records from the 0008 post-mortem: an invariant is
     * only as good as the assertion actually written.
     *
     * The real test makes the LAST statement fail, which is the only way to learn
     * whether the earlier writes come back. The submissions suite in 38e0185 uses the
     * same technique; I3 is the older and more load-bearing of the two and had none.
     */
    // A case that can lawfully take this referral. Imelda Santoyo is an RN, and core
    // 0029 keys § 1812.524 on the referred provider — so an active case whose household
    // has no ordering physician is refused before the probe below ever runs, which is
    // the trivially-satisfied shape this test was rewritten to avoid in the first place.
    const caseId = await caseIdWhere(
      db, `c.status = 'active' AND h.physician_name IS NOT NULL`);
    const providerId = await providerIdByName(db, 'Imelda Santoyo');

    await db.exec(`
      CREATE OR REPLACE FUNCTION i3_rollback_probe() RETURNS trigger AS $fn$
      BEGIN RAISE EXCEPTION 'i3 probe: referral insert refused'; END $fn$ LANGUAGE plpgsql;
      CREATE TRIGGER trg_i3_rollback_probe BEFORE INSERT ON referrals
        FOR EACH ROW EXECUTE FUNCTION i3_rollback_probe();
    `);

    const beforeD = await db.query<{ n: string }>(`SELECT count(*) AS n FROM disclosures`);
    const beforeT = await db.query<{ n: string }>(`SELECT count(*) AS n FROM timeline_entries`);
    try {
      await expect(makeReferral(TEST_CTX, {
        caseId, providerId,
        disclosedTo: 'Someone', disclosedBy: 'operator', method: 'phone',
        spokenDisclosureGiven: true,
      })).rejects.toThrow(/i3 probe/);

      const afterD = await db.query<{ n: string }>(`SELECT count(*) AS n FROM disclosures`);
      const afterT = await db.query<{ n: string }>(`SELECT count(*) AS n FROM timeline_entries`);
      // The disclosure and its timeline entry were both written before the referral.
      // If the transaction is real, neither survives.
      expect(afterD[0]!.n).toBe(beforeD[0]!.n);
      expect(afterT[0]!.n).toBe(beforeT[0]!.n);
    } finally {
      await db.exec(`DROP TRIGGER IF EXISTS trg_i3_rollback_probe ON referrals;`);
    }

    // And the same call succeeds once the probe is gone, so the failure above was the
    // trigger and not something the function refuses anyway.
    const ok = await makeReferral(TEST_CTX, {
      caseId, providerId,
      disclosedTo: 'Someone', disclosedBy: 'operator', method: 'phone',
      spokenDisclosureGiven: true,
    });
    expect(ok.referralId).toBeTruthy();
    expect(ok.disclosureId).toBeTruthy();
  });
});

describe('I11 — a skilled case cannot be referred without an ordering physician', () => {
  it('rejects the referral through the sanctioned path', async () => {
    const caseId = await caseIdWhere(
      db, `c.care = 'hospice_support' AND h.physician_name IS NULL`,
    );
    const providerId = await providerIdByName(db, 'Priya Raghunathan');
    await expect(makeReferral(TEST_CTX, {
      caseId, providerId, disclosedTo: 'Ken Tanaka', disclosedBy: 'operator',
      method: 'phone', spokenDisclosureGiven: true,
    })).rejects.toThrow(/ordering physician/i);
  });
});

describe('I4 — the registry cannot end a relationship', () => {
  it('exports no function that terminates a provider', async () => {
    const referral = await import('@/lib/domain/referral');
    const providers = await import('@/lib/queries/providers');
    for (const name of [...Object.keys(referral), ...Object.keys(providers)]) {
      expect(name).not.toMatch(/terminate|fire|dismiss|remove_provider/i);
    }
  });
});

/**
 * § 3.8: audit every write.
 *
 * The three mutations that carry the statutory record — the referral with its spoken
 * disclosure, the written statement going out, and the engagement ending — wrote no
 * audit_log row at all. `makeReferralAction` went as far as taking the audit context and
 * discarding it with `void ctx`. The credential vault was audited, so "who touched this"
 * answered for a TB clearance and not for the § 1812.5095(f) disclosure.
 *
 * Each row goes in inside the transaction that writes what it describes, so the log
 * cannot record a referral that rolled back, or miss one that did not.
 */
describe('§ 3.8 — the writes that carry the record are audited', () => {
  /**
   * Referable, chosen from the database rather than named: a case that has not ended,
   * whose household has an ordering physician so the I11 branch is satisfied whatever
   * its care type is. Nothing stops a case being referred more than once — the code
   * supports referring an alternate mid-engagement — so these need not be distinct.
   */
  async function referableCases(n: number): Promise<string[]> {
    const rows = await db.query<{ id: string }>(
      `SELECT c.id FROM cases c JOIN households h ON h.id = c.household_id
        WHERE c.status <> 'ended' AND c.deleted_at IS NULL
          AND h.physician_name IS NOT NULL
        LIMIT $1`,
      [n],
    );
    if (rows.length < n) throw new Error(`need ${n} referable cases, found ${rows.length}`);
    return rows.map((r) => r.id);
  }

  it('records the referral and its disclosure against the operator', async () => {
    const [caseId] = await referableCases(1);
    const providerId = await providerIdByName(db, 'Rosalind Pham');

    const result = await makeReferral(TEST_CTX, {
      caseId: caseId!, providerId, disclosedTo: 'Audited Household',
      disclosedBy: 'operator', method: 'in_person', spokenDisclosureGiven: true,
    });

    const [row] = await db.query<{ actor: string; action: string; diff: unknown }>(
      `SELECT actor, action, diff FROM audit_log
        WHERE entity = 'referral' AND entity_id = $1`,
      [result.referralId],
    );
    expect(row).toBeDefined();
    expect(row!.actor).toBe(TEST_CTX.actor);
    expect(row!.action).toBe('create');
    const diff = typeof row!.diff === 'string' ? JSON.parse(row!.diff) : row!.diff;
    expect(diff.disclosureId).toBe(result.disclosureId);
    expect(diff.disclosedTo).toBe('Audited Household');
    expect(diff.writtenDueOn).toBe(result.writtenDueOn);
  });

  it('writes no audit row for a referral that rolled back', async () => {
    const [caseId] = await referableCases(1);
    const before = await db.query<{ n: string }>(
      `SELECT count(*) AS n FROM audit_log WHERE entity = 'referral'`);

    await expect(makeReferral(TEST_CTX, {
      caseId: caseId!, providerId: '00000000-0000-0000-0000-000000000000',
      disclosedTo: 'Nobody', disclosedBy: 'operator', method: 'phone',
      spokenDisclosureGiven: true,
    })).rejects.toThrow();

    const after = await db.query<{ n: string }>(
      `SELECT count(*) AS n FROM audit_log WHERE entity = 'referral'`);
    expect(after[0]!.n).toBe(before[0]!.n);
  });

  it('records the written statement going out', async () => {
    const [caseId] = await referableCases(1);
    const providerId = await providerIdByName(db, 'Rosalind Pham');
    const { disclosureId } = await makeReferral(TEST_CTX, {
      caseId: caseId!, providerId, disclosedTo: 'Someone', disclosedBy: 'operator',
      method: 'phone', spokenDisclosureGiven: true,
    });

    await markWrittenStatementSent(TEST_CTX, disclosureId, '2026-11-05', 'email', 'operator');

    const [row] = await db.query<{ actor: string; action: string }>(
      `SELECT actor, action FROM audit_log
        WHERE entity = 'disclosure' AND entity_id = $1`,
      [disclosureId],
    );
    expect(row).toBeDefined();
    expect(row!.actor).toBe(TEST_CTX.actor);
    expect(row!.action).toBe('update');
  });

  it('records the engagement ending, and who recorded it', async () => {
    const [caseId] = await db.query<{ id: string }>(
      `SELECT id FROM cases WHERE status = 'active' AND deleted_at IS NULL LIMIT 1`,
    );

    await endEngagement(TEST_CTX, {
      caseId: caseId!.id, endedBy: 'household', endReason: 'care_no_longer_needed',
      endedOn: '2026-11-05', actor: 'Operator Name',
    });

    const [row] = await db.query<{ actor: string; diff: unknown }>(
      `SELECT actor, diff FROM audit_log WHERE entity = 'case' AND entity_id = $1
        ORDER BY at DESC LIMIT 1`,
      [caseId!.id],
    );
    expect(row).toBeDefined();
    expect(row!.actor).toBe(TEST_CTX.actor);
    const diff = typeof row!.diff === 'string' ? JSON.parse(row!.diff) : row!.diff;
    expect(diff.endedBy).toBe('household');
    expect(diff.recordedBy).toBe('Operator Name');
  });
});

/**
 * § 8 — the engagement clock.
 *
 * Migration 0001 wrote "Referrals may be updated only to record an outcome" and built
 * trg_referral_guard to allow exactly that update. The app never made it, so the column
 * was read in three places and written by none: placements counted
 * `outcome = 'engaged'` and were structurally zero, `cases.primary_provider_id` was set
 * by nothing, and `engagement_started` was a declared metric that was never emitted.
 */
describe('§ 8 — recording what came of a referral', () => {
  /**
   * The § 1812.533(b)(4) COMPLAINT CONTACTS, written straight into the row.
   *
   * Core 0047 added the second half of the gate: a nursing case cannot reach `active`
   * until both § 1812.533(b)(4) deliveries are on the record — the residence disclosure
   * AND the two complaint offices — and the contacts are the one owed before the nurse
   * is in the house.
   *
   * The operator's own writer, `markComplaintContactsDelivered`, refuses here and is
   * right to: the contacts document has no text, because nobody has supplied the
   * District Attorney's or the Department of Consumer Affairs' address, and a delivery
   * of a document that does not exist is a false entry. So there is no production path
   * for this fixture to drive, and the alternative to this UPDATE is that § 8 cannot be
   * tested at all until counsel answers. `tests/complaintContacts.test.ts` owns the gate
   * and the refusal; this file owns what happens to a referral afterwards, and states
   * the delivery as a fixture fact.
   */
  async function contactsDelivered(disclosureId: string): Promise<void> {
    await db.query(
      `UPDATE disclosures SET complaint_contacts_sent_on = $2 WHERE id = $1`,
      [disclosureId, formatISODate(civilLA(new Date()))],
    );
  }

  /**
   * Its own household and case each time. Recording 'engaged' moves a case to 'active',
   * so drawing from the seed's handful of matching cases makes each test depend on how
   * many ran before it.
   */
  async function freshReferral(): Promise<{
    referralId: string; caseId: string; providerId: string; disclosureId: string;
  }> {
    /*
     * The full § 1812.529 record, because this fixture refers a nurse.
     *
     * It used to be a companion case with a physician and nothing else, and it worked
     * because the log sheet was keyed on the care type. Core 0029 keys it on the
     * referred provider, and Rosalind Pham is an RN — so the patient's name and
     * address, the start date and the fee are all required, as they would be for a real
     * referral of a nurse. Supplying them is the fixture agreeing with the statute
     * rather than working around it.
     */
    const [household] = await db.query<{ id: string }>(
      `INSERT INTO households (display_name, dm_name, cr_area, physician_name,
                               cr_name, cr_address)
       VALUES ('Outcome Fixture', 'Outcome Decision Maker', 'Beverly Hills', 'Dr Fixture',
               'Outcome Care Recipient', '1 Outcome Way, Beverly Hills, CA')
       RETURNING id`,
    );
    const [kase] = await db.query<{ id: string }>(
      `INSERT INTO cases (household_id, status, care, starts_on, fee_pct)
       VALUES ($1, 'matching', 'companion',
               (now() AT TIME ZONE 'America/Los_Angeles')::date, 18)
       RETURNING id`,
      [household!.id],
    );
    const caseId = kase!.id;
    const providerId = await providerIdByName(db, 'Rosalind Pham');
    const { referralId, disclosureId } = await makeReferral(TEST_CTX, {
      caseId, providerId, disclosedTo: 'Outcome Household', disclosedBy: 'operator',
      method: 'phone', spokenDisclosureGiven: true,
    });
    /*
     * § 1812.533(b)(4) delivered, through the action an operator uses. Rosalind Pham is
     * an RN, so core 0027 arms the residence disclosure and the case cannot reach
     * `active` until it has gone out — which is the whole point of that gate, and is
     * why the fixture records the delivery rather than reaching round it.
     */
    await markNurseDisclosureDelivered(
      TEST_CTX, disclosureId, formatISODate(civilLA(new Date())), 'phone', 'operator');
    await contactsDelivered(disclosureId);
    return { referralId, caseId, providerId, disclosureId };
  }

  it('refuses a nurse referral with no ordering physician, in words', async () => {
    /*
     * § 1812.524, by the referred provider rather than the care type — core 0029. An RN
     * on a case filed as `companion` is inside Chapter 7, and this used to be
     * `isSkilled(row.care)`, which let it through.
     *
     * The assertion is on the WORDING, not just on the refusal. The database trigger
     * refuses it too, so dropping this check leaves the suite green and the operator
     * staring at a raised plpgsql exception — which is the whole reason the check is
     * duplicated in the app at all. A test that only asserted "it is refused" could not
     * tell the two apart, and did not.
     */
    const [household] = await db.query<{ id: string }>(
      `INSERT INTO households (display_name, dm_name, cr_area, cr_name, cr_address)
       VALUES ('No Physician Fixture', 'No Physician DM', 'Beverly Hills',
               'No Physician CR', '3 Outcome Way, Beverly Hills, CA')
       RETURNING id`,
    );
    const [kase] = await db.query<{ id: string }>(
      `INSERT INTO cases (household_id, status, care, starts_on, fee_pct)
       VALUES ($1, 'matching', 'companion',
               (now() AT TIME ZONE 'America/Los_Angeles')::date, 18)
       RETURNING id`,
      [household!.id],
    );
    const providerId = await providerIdByName(db, 'Rosalind Pham');

    await expect(makeReferral(TEST_CTX, {
      caseId: kase!.id, providerId, disclosedTo: 'No Physician DM',
      disclosedBy: 'operator', method: 'phone', spokenDisclosureGiven: true,
    })).rejects.toThrow(ReferralError);
    await expect(makeReferral(TEST_CTX, {
      caseId: kase!.id, providerId, disclosedTo: 'No Physician DM',
      disclosedBy: 'operator', method: 'phone', spokenDisclosureGiven: true,
    })).rejects.toThrow(/nurses' registry referral cannot be made without an ordering physician/);

    // And a CNA on the same case goes through: the care type is not what decides it.
    const cna = await providerIdByName(db, 'Yolanda Brooks');
    const ok = await makeReferral(TEST_CTX, {
      caseId: kase!.id, providerId: cna, disclosedTo: 'No Physician DM',
      disclosedBy: 'operator', method: 'phone', spokenDisclosureGiven: true,
    });
    expect(ok.referralId).toBeTruthy();
  });

  it('refuses the engagement while the residence disclosure is outstanding', async () => {
    /*
     * The gate, driven directly. Before core 0027 `nurse_disclosure_required` was never
     * set by anything, so `assert_nurse_disclosure` had never fired and a nursing case
     * could reach `active` with the one disclosure § 1812.533(b)(4) requires before care
     * begins never delivered.
     */
    const [household] = await db.query<{ id: string }>(
      `INSERT INTO households (display_name, dm_name, cr_area, physician_name,
                               cr_name, cr_address)
       VALUES ('Undelivered Fixture', 'Undelivered DM', 'Beverly Hills', 'Dr Fixture',
               'Undelivered CR', '2 Outcome Way, Beverly Hills, CA')
       RETURNING id`,
    );
    const [kase] = await db.query<{ id: string }>(
      `INSERT INTO cases (household_id, status, care, starts_on, fee_pct)
       VALUES ($1, 'matching', 'companion',
               (now() AT TIME ZONE 'America/Los_Angeles')::date, 18)
       RETURNING id`,
      [household!.id],
    );
    const providerId = await providerIdByName(db, 'Rosalind Pham');
    const { referralId, disclosureId } = await makeReferral(TEST_CTX, {
      caseId: kase!.id, providerId, disclosedTo: 'Undelivered DM',
      disclosedBy: 'operator', method: 'phone', spokenDisclosureGiven: true,
    });

    // Armed by the database, with nobody setting it.
    const [armed] = await db.query<{ required: boolean }>(
      `SELECT nurse_disclosure_required AS required FROM disclosures WHERE id = $1`,
      [disclosureId]);
    expect(armed!.required).toBe(true);

    /*
     * The contacts first, so this test is about the RESIDENCE disclosure and only that.
     * Core 0047 made both halves of § 1812.533(b)(4) gate the same transition, and the
     * matcher here used to be `/1812\.533\(b\)\(4\)/` — which both refusals satisfy, so
     * it could no longer tell which obligation was outstanding. It is on the wording of
     * the one this test names.
     */
    await contactsDelivered(disclosureId);
    await expect(recordReferralOutcome(TEST_CTX, {
      referralId, outcome: 'engaged', actor: 'operator',
    })).rejects.toThrow(/residence disclosure to reach the patient/i);

    // And it goes through once the delivery is recorded.
    await markNurseDisclosureDelivered(
      TEST_CTX, disclosureId, formatISODate(civilLA(new Date())), 'in person', 'operator');
    const after = await recordReferralOutcome(TEST_CTX, {
      referralId, outcome: 'engaged', actor: 'operator',
    });
    expect(after.engaged).toBe(true);
    const [live] = await db.query<{ status: string }>(
      `SELECT status::text AS status FROM cases WHERE id = $1`, [kase!.id]);
    expect(live!.status).toBe('active');
  });

  it('refuses the engagement in a sentence while the complaint contacts are outstanding', async () => {
    /*
     * The second half of § 1812.533(b)(4), added to the gate by core 0047. This test
     * exists because of what the migration did to the FIXTURES in this file: three § 8
     * tests went red naming a plpgsql exception, which is precisely what an operator
     * would have read on the live console — the app checked the residence disclosure and
     * nothing checked the contacts, so the database was the only thing refusing.
     *
     * Everything is in order here except the contacts: the residence disclosure IS
     * delivered. So a refusal that named it would be wrong, and one that named nothing
     * would be the trigger talking.
     */
    const [household] = await db.query<{ id: string }>(
      `INSERT INTO households (display_name, dm_name, cr_area, physician_name,
                               cr_name, cr_address)
       VALUES ('Contacts Outstanding', 'Contacts DM', 'Beverly Hills', 'Dr Fixture',
               'Contacts CR', '3 Outcome Way, Beverly Hills, CA')
       RETURNING id`,
    );
    const [kase] = await db.query<{ id: string }>(
      `INSERT INTO cases (household_id, status, care, starts_on, fee_pct)
       VALUES ($1, 'matching', 'companion',
               (now() AT TIME ZONE 'America/Los_Angeles')::date, 18)
       RETURNING id`,
      [household!.id],
    );
    const providerId = await providerIdByName(db, 'Rosalind Pham');
    const { referralId, disclosureId } = await makeReferral(TEST_CTX, {
      caseId: kase!.id, providerId, disclosedTo: 'Contacts DM',
      disclosedBy: 'operator', method: 'phone', spokenDisclosureGiven: true,
    });
    await markNurseDisclosureDelivered(
      TEST_CTX, disclosureId, formatISODate(civilLA(new Date())), 'in person', 'operator');

    const attempt = recordReferralOutcome(TEST_CTX, {
      referralId, outcome: 'engaged', actor: 'operator',
    });
    // Named, and named as counsel's item rather than as something to go and click.
    await expect(attempt).rejects.toThrow(/complaint contacts/i);
    await expect(attempt).rejects.toThrow(/counsel/i);
    // NOT the trigger: a raised exception from four frames away says "cannot start".
    await expect(attempt).rejects.not.toThrow(/cannot start/i);

    // And the case did not move, which is the thing the gate is for. `makeReferral`
    // already took it to 'referred'; what must not happen is 'active', because that is
    // the status that means a nurse is in the house.
    const [still] = await db.query<{ status: string }>(
      `SELECT status::text AS status FROM cases WHERE id = $1`, [kase!.id]);
    expect(still!.status).toBe('referred');

    // It goes through once the contacts are on the record.
    await contactsDelivered(disclosureId);
    const after = await recordReferralOutcome(TEST_CTX, {
      referralId, outcome: 'engaged', actor: 'operator',
    });
    expect(after.engaged).toBe(true);
  });

  it('refuses to record a delivery for a referral Chapter 7 does not reach', async () => {
    // A nurses'-registry delivery against a companion referral would be a record of an
    // obligation that does not exist, which is the § 1812.529 false-entry problem in a
    // different column.
    const [household] = await db.query<{ id: string }>(
      `INSERT INTO households (display_name, dm_name, cr_area)
       VALUES ('Unarmed Outcome Fixture', 'Unarmed DM', 'Beverly Hills') RETURNING id`,
    );
    const [kase] = await db.query<{ id: string }>(
      `INSERT INTO cases (household_id, status, care) VALUES ($1, 'matching', 'companion')
       RETURNING id`, [household!.id]);
    const providerId = await providerIdByName(db, 'Yolanda Brooks');
    const { disclosureId } = await makeReferral(TEST_CTX, {
      caseId: kase!.id, providerId, disclosedTo: 'Unarmed DM', disclosedBy: 'operator',
      method: 'phone', spokenDisclosureGiven: true,
    });
    await expect(markNurseDisclosureDelivered(
      TEST_CTX, disclosureId, formatISODate(civilLA(new Date())), 'phone', 'operator',
    )).rejects.toThrow(/obligation that does not exist/);
  });

  it('records a delivery once and refuses to restate it', async () => {
    const { disclosureId } = await freshReferral();
    await expect(markNurseDisclosureDelivered(
      TEST_CTX, disclosureId, formatISODate(civilLA(new Date())), 'post', 'operator',
    )).rejects.toThrow(/already recorded as delivered/);
  });

  it('engaging sets the primary provider, moves the case on, and starts the clock', async () => {
    const { referralId, caseId, providerId } = await freshReferral();

    const result = await recordReferralOutcome(TEST_CTX, {
      referralId, outcome: 'engaged', actor: 'Operator Name',
    });
    expect(result.engaged).toBe(true);

    const [kase] = await db.query<{ status: string; primary_provider_id: string | null }>(
      `SELECT status, primary_provider_id FROM cases WHERE id = $1`, [caseId],
    );
    expect(kase!.primary_provider_id).toBe(providerId);
    expect(kase!.status).toBe('active');

    const started = await db.query(
      `SELECT 1 FROM metric_events
        WHERE event = 'engagement_started' AND case_id = $1 AND provider_id = $2`,
      [caseId, providerId],
    );
    expect(started).toHaveLength(1);
  });

  /**
   * The seed writes outcome, primary_provider_id and engagement_started straight into
   * the database, which is why a development console showed placements and a plausible
   * metrics table while no code path produced any of it. A deployment starts empty, so
   * what matters is that the application moves the number, not that it is non-zero.
   */
  it('moves the placement count, which no code path could before', async () => {
    const providerId = await providerIdByName(db, 'Rosalind Pham');
    const engagedCount = async () => {
      const [row] = await db.query<{ n: string }>(
        `SELECT count(*) FILTER (WHERE outcome = 'engaged') AS n
           FROM referrals WHERE provider_id = $1`,
        [providerId],
      );
      return Number(row!.n);
    };
    const before = await engagedCount();

    const { referralId } = await freshReferral();
    await recordReferralOutcome(TEST_CTX, {
      referralId, outcome: 'engaged', actor: 'Operator Name',
    });

    expect(await engagedCount()).toBe(before + 1);
  });

  it('a declined referral starts nothing and names no primary provider', async () => {
    const { referralId, caseId } = await freshReferral();
    const [before] = await db.query<{ primary_provider_id: string | null; status: string }>(
      `SELECT primary_provider_id, status FROM cases WHERE id = $1`, [caseId],
    );

    const result = await recordReferralOutcome(TEST_CTX, {
      referralId, outcome: 'declined_by_household', note: 'Chose a relative instead.',
      actor: 'Operator Name',
    });
    expect(result.engaged).toBe(false);

    const [after] = await db.query<{ primary_provider_id: string | null; status: string }>(
      `SELECT primary_provider_id, status FROM cases WHERE id = $1`, [caseId],
    );
    expect(after!.primary_provider_id).toBe(before!.primary_provider_id);
    expect(after!.status).toBe(before!.status);

    const [ref] = await db.query<{ outcome: string; outcome_note: string; outcome_at: string }>(
      `SELECT outcome, outcome_note, outcome_at FROM referrals WHERE id = $1`, [referralId],
    );
    expect(ref!.outcome).toBe('declined_by_household');
    expect(ref!.outcome_note).toBe('Chose a relative instead.');
    expect(ref!.outcome_at).not.toBeNull();
  });

  it('refuses to overwrite an outcome that is already recorded', async () => {
    const { referralId } = await freshReferral();
    await recordReferralOutcome(TEST_CTX, {
      referralId, outcome: 'no_response', actor: 'Operator Name',
    });
    await expect(recordReferralOutcome(TEST_CTX, {
      referralId, outcome: 'engaged', actor: 'Operator Name',
    })).rejects.toThrow(/already recorded/i);

    const [ref] = await db.query<{ outcome: string }>(
      `SELECT outcome FROM referrals WHERE id = $1`, [referralId],
    );
    expect(ref!.outcome).toBe('no_response');
  });

  it('audits the outcome against the operator', async () => {
    const { referralId } = await freshReferral();
    await recordReferralOutcome(TEST_CTX, {
      referralId, outcome: 'declined_by_provider', actor: 'Operator Name',
    });
    const [row] = await db.query<{ actor: string; action: string; diff: unknown }>(
      `SELECT actor, action, diff FROM audit_log
        WHERE entity = 'referral' AND entity_id = $1 AND action = 'update'`,
      [referralId],
    );
    expect(row).toBeDefined();
    expect(row!.actor).toBe(TEST_CTX.actor);
    const diff = typeof row!.diff === 'string' ? JSON.parse(row!.diff) : row!.diff;
    expect(diff.outcome.to).toBe('declined_by_provider');
  });

  it('I4: no outcome exists for the registry ending a relationship', async () => {
    const values = await db.query<{ v: string }>(
      `SELECT unnest(enum_range(NULL::referral_outcome))::text AS v`,
    );
    for (const { v } of values) {
      expect(v).not.toMatch(/registry|terminat|fired|removed/i);
    }
    expect(values.map((r) => r.v).sort()).toEqual(
      ['declined_by_household', 'declined_by_provider', 'engaged', 'no_response'],
    );
  });
});

/**
 * I12 inside the referral transaction, which was the one gate in referral.ts with no
 * negative test.
 *
 * `assertProviderEligible` is covered at the shortlist layer (nobody ineligible appears)
 * and, since core 0030, at the publish layer (nobody ineligible reaches a bench). The
 * transaction's own refusal had nothing. That is the layer that matters most: a bench can
 * be a week old, a request can be posted straight at the action, and the referral is the
 * irreversible act.
 */
describe('I12 — the referral transaction refuses an ineligible provider', () => {
  async function referrableCase(label: string): Promise<string> {
    const [h] = await db.query<{ id: string }>(
      `INSERT INTO households (display_name, dm_name, cr_area, physician_name,
                               cr_name, cr_address)
       VALUES ($1, 'Eligibility DM', 'Beverly Hills', 'Dr Fixture',
               'Eligibility CR', '4 Outcome Way, Beverly Hills, CA')
       RETURNING id`, [label]);
    const [k] = await db.query<{ id: string }>(
      `INSERT INTO cases (household_id, status, care, starts_on, fee_pct)
       VALUES ($1, 'matching', 'companion',
               (now() AT TIME ZONE 'America/Los_Angeles')::date, 18)
       RETURNING id`, [h!.id]);
    return k!.id;
  }

  it('refuses one whose required credential has expired, by name and without the reason',
    async () => {
      const caseId = await referrableCase('I12 — expired credential');
      const providerId = await providerIdByName(db, 'Yolanda Brooks');
      const [cred] = await db.query<{ id: string; was: string | null }>(
        `SELECT id, expires_on::text AS was FROM credentials
          WHERE provider_id = $1 AND deleted_at IS NULL AND type = 'tb_clearance'`,
        [providerId]);
      try {
        await db.query(
          `UPDATE credentials
              SET expires_on = (now() AT TIME ZONE 'America/Los_Angeles')::date - 1
            WHERE id = $1`, [cred!.id]);

        const message = await expectRejection(
          () => makeReferral(TEST_CTX, {
            caseId, providerId, disclosedTo: 'Eligibility DM', disclosedBy: 'operator',
            method: 'phone', spokenDisclosureGiven: true,
          }),
          /cannot be referred/i);
        // The operator may have the reason: they are the one who has to fix it. This is
        // the console, not a household surface.
        expect(message).toMatch(/Yolanda Brooks/);
      } finally {
        await db.query(`UPDATE credentials SET expires_on = $2::date WHERE id = $1`,
          [cred!.id, cred!.was]);
      }
    });

  it('refuses one marked do not refer', async () => {
    const caseId = await referrableCase('I12 — do not refer');
    const providerId = await providerIdByName(db, 'Yolanda Brooks');
    try {
      await db.query(`UPDATE providers SET status = 'do_not_refer' WHERE id = $1`,
        [providerId]);
      await expectRejection(
        () => makeReferral(TEST_CTX, {
          caseId, providerId, disclosedTo: 'Eligibility DM', disclosedBy: 'operator',
          method: 'phone', spokenDisclosureGiven: true,
        }),
        /Marked do not refer/i);
    } finally {
      await db.query(`UPDATE providers SET status = 'active' WHERE id = $1`, [providerId]);
    }
  });

  it('writes nothing when it refuses — not the disclosure, not the timeline entry',
    async () => {
      /*
       * The reason this layer needs its own test rather than inheriting the shortlist's.
       * `assertProviderEligible` runs before the disclosure is inserted, so a refusal
       * must leave no trace — and a disclosure written for a referral that never
       * happened is a § 1812.5095(f) record of a conversation about a referral nobody
       * made.
       */
      const caseId = await referrableCase('I12 — writes nothing');
      const providerId = await providerIdByName(db, 'Yolanda Brooks');
      const count = async (table: string): Promise<number> => {
        const [row] = await db.query<{ n: string }>(
          `SELECT count(*)::text AS n FROM ${table} WHERE case_id = $1`, [caseId]);
        return Number(row!.n);
      };

      try {
        await db.query(`UPDATE providers SET status = 'inactive' WHERE id = $1`,
          [providerId]);
        await expectRejection(
          () => makeReferral(TEST_CTX, {
            caseId, providerId, disclosedTo: 'Eligibility DM', disclosedBy: 'operator',
            method: 'phone', spokenDisclosureGiven: true,
          }),
          /Marked inactive/i);

        expect(await count('disclosures'), 'a disclosure survived the refusal').toBe(0);
        expect(await count('referrals'), 'a referral survived the refusal').toBe(0);
        expect(await count('timeline_entries'), 'a timeline entry survived the refusal')
          .toBe(0);
      } finally {
        await db.query(`UPDATE providers SET status = 'active' WHERE id = $1`, [providerId]);
      }
    });
});

describe('§ 1812.5095(f) — /cases reports the statement from the disclosures', () => {
  /*
   * FOUND BY REVIEW. `/cases` rendered its written-statement column from
   * `cases.written_sent_on`, a per-case copy that `markWrittenStatementSent` overwrites
   * for ANY disclosure on the case — while `/today` and `/compliance` read the
   * `disclosures` rows themselves. `makeReferral` supports a second referral on a live
   * case and says so in its own comment, so two open statements is the ordinary case.
   *
   * The state that produced: nurse A's statement never sent, nurse B's sent, and the only
   * screen that surveys the whole book showing the case as "sent" in grey while
   * /compliance showed it overdue. $2,500 a violation, invisible on the survey screen.
   */
  it('shows a case as owing a statement while an older one is unsent', async () => {
    const { listCases } = await import('@/lib/queries/cases');

    // A case with two disclosures: the first unsent, the second sent. Written directly,
    // because what is under test is the READ — the console's own writer is what produced
    // this state in the first place.
    const caseId = await caseIdWhere(db, `c.status = 'referred'`);
    const [provider] = await db.query<{ id: string }>(
      `SELECT id FROM providers WHERE status = 'active' ORDER BY created_at, id LIMIT 1`);
    const [tl] = await db.query<{ id: string }>(
      `INSERT INTO timeline_entries (case_id, type, author, body, provider_id)
       VALUES ($1, 'disclosure', 'test', 'Two-statement fixture.', $2) RETURNING id`,
      [caseId, provider!.id]);

    const mk = async (dueOffset: number, sent: boolean) => {
      const [d] = await db.query<{ id: string }>(
        `INSERT INTO disclosures
           (case_id, timeline_id, disclosed_to, disclosed_by, method, written_due_on,
            for_provider_id, written_sent_on, written_method)
         VALUES ($1, $2, 'fixture', 'test', 'phone',
                 (now() AT TIME ZONE 'America/Los_Angeles')::date + $3::int, $4,
                 CASE WHEN $5 THEN (now() AT TIME ZONE 'America/Los_Angeles')::date END,
                 CASE WHEN $5 THEN 'email' END)
         RETURNING id`,
        [caseId, tl!.id, dueOffset, provider!.id, sent]);
      return d!.id;
    };
    await mk(-4, false);   // owed, and already late
    await mk(3, true);     // the later referral's, delivered

    /*
     * AND THE CASE COPY SAYS "SENT", which is the defect rather than a detail of the
     * fixture. `markWrittenStatementSent` writes `UPDATE cases SET written_sent_on = $2`
     * for whichever disclosure was marked, so delivering the SECOND statement stamps the
     * case as done while the first is still owed. Without this line the fixture passes
     * against the old implementation too — which it did on the first attempt here, and a
     * regression test that passes against the bug is not one.
     */
    await db.query(
      `UPDATE cases SET written_sent_on = (now() AT TIME ZONE 'America/Los_Angeles')::date
        WHERE id = $1`, [caseId]);

    const row = (await listCases(TEST_CTX)).find((c) => c.id === caseId);
    expect(row, 'the fixture case must be on the list').toBeTruthy();
    expect(row!.outstandingWrittenDueOn,
      'a statement still owed must win the cell, or the breach is invisible on the one '
      + 'screen that surveys every case').not.toBeNull();
    expect(row!.writtenStatementCount).toBeGreaterThanOrEqual(2);
  });

  it('shows the latest delivery only once nothing is outstanding', async () => {
    const { listCases } = await import('@/lib/queries/cases');
    const caseId = await caseIdWhere(
      db, `NOT EXISTS (SELECT 1 FROM disclosures d
                        WHERE d.case_id = c.id AND d.written_sent_on IS NULL)
           AND EXISTS (SELECT 1 FROM disclosures d WHERE d.case_id = c.id)`);
    const row = (await listCases(TEST_CTX)).find((c) => c.id === caseId);
    expect(row!.outstandingWrittenDueOn).toBeNull();
    expect(row!.lastWrittenSentOn,
      'with nothing owed, the cell reports when the last one went out').not.toBeNull();
  });
});
