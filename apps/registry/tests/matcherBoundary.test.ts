/**
 * The shortlist computation runs as a role that cannot read who agreed to be advertised.
 *
 * WHY THIS MATTERS MORE THAN A POLICY. Conditioning referrals on marketing consent is a
 * control indicium under § 1812.5095(b): a registry that sends more work to providers
 * who agree to appear in its advertising is paying for publicity in the one currency a
 * referred provider's income depends on. "We promise it does not affect matching" is
 * unprovable — anybody can say it and nobody can demonstrate it. A schema in which the
 * matcher cannot see the column is provable, and provable is what a nine-factor analysis
 * rewards.
 *
 * SO THESE TESTS ARE ABOUT WHAT ACTUALLY RUNS, not about what is granted. Core's
 * `tests/consents.test.ts` asserts the role holds no privilege on `consents`; the
 * question here is whether the screen uses it. The last test answers that by taking the
 * role's own access away and watching the screen fail — if the screen still worked, it
 * would not be running as that role.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { seededDb } from '@h-hallows/core/testing';
import type { DbHandle } from '@h-hallows/core/db';
import { matchDb } from '@/lib/consoleDb';
import { shortlistFor } from '@/lib/queries/match';

const APP = join(import.meta.dirname, '..');
const TEST_CTX = { actor: 'matcher@ccn.test', ip: null, userAgent: null };

let db: DbHandle;
let caseId: string;

beforeAll(async () => {
  db = await seededDb();
  const [row] = await db.query<{ id: string }>(
    `SELECT id FROM cases WHERE deleted_at IS NULL AND status <> 'ended'
      ORDER BY created_at, id LIMIT 1`);
  caseId = row!.id;
});

describe('the handle', () => {
  it('can read the roster, so the screen still works', async () => {
    const { query } = await matchDb();
    const rows = await query<{ n: string }>(`SELECT count(*)::text AS n FROM providers`);
    expect(Number(rows[0]!.n)).toBeGreaterThan(0);
  });

  it('is refused the consent table outright', async () => {
    const { query } = await matchDb();
    await expect(query(`SELECT count(*) FROM consents`)).rejects.toThrow(/permission denied/i);
  });

  it('is refused the two other registers for the same reason', async () => {
    /*
     * A shortlist that consulted satisfaction feedback would be provider discipline by
     * another name (I7), and one that consulted public praise would be I18. The matcher
     * has no business with either, and the grant says so.
     */
    const { query } = await matchDb();
    await expect(query(`SELECT count(*) FROM referral_feedback`))
      .rejects.toThrow(/permission denied/i);
    await expect(query(`SELECT count(*) FROM testimonials`))
      .rejects.toThrow(/permission denied/i);
  });

  it('cannot write anything, which is why the audit stays on the console handle', async () => {
    const { query } = await matchDb();
    await expect(query(
      `INSERT INTO audit_log (actor, action, entity) VALUES ('m', 'read', 'provider')`,
    )).rejects.toThrow(/permission denied/i);
  });
});

describe('the screen', () => {
  it('produces a shortlist on the matcher handle', async () => {
    const result = await shortlistFor(TEST_CTX, caseId);
    expect(result, 'the screen returned nothing at all').toBeTruthy();
    expect(result!.eligible.length + result!.excluded.length).toBeGreaterThan(0);
  });

  it('is the matcher that reads, proved by taking its access away', async () => {
    /*
     * THE ASSERTION THAT CANNOT BE SATISFIED BY A COMMENT. Every other test here would
     * pass if `shortlistFor` quietly used the console's handle: the grants would still
     * be right and the role would still be refused `consents` when asked directly.
     *
     * So the role's own SELECT on `providers` is revoked, the screen is run, and it has
     * to fail. If it succeeds, something else is doing the reading — which is exactly
     * the regression a future refactor would introduce, and it would otherwise be
     * invisible.
     */
    await db.query(`REVOKE SELECT ON TABLE providers FROM ccn_match`);
    try {
      await expect(
        shortlistFor(TEST_CTX, caseId),
        'the screen still worked without the matcher being able to read providers, so '
        + 'it is not running as the matcher',
      ).rejects.toThrow(/permission denied/i);
    } finally {
      await db.query(`GRANT SELECT ON TABLE providers TO ccn_match`);
    }

    // And it works again once the grant is back, so the test left nothing behind.
    expect(await shortlistFor(TEST_CTX, caseId)).toBeTruthy();
  });
});

describe('both screens, not just the one nobody acts from', () => {
  it('the publish path drops to the matcher for the length of its screen', () => {
    /*
     * The publish path re-runs the identical screen inside the transaction that writes
     * the bench, so a provider who lapsed between the operator looking and the operator
     * clicking is refused by name. A boundary that held on the read screen and not on
     * that one would be a boundary on the half nobody acts from.
     */
    const bench = readFileSync(join(APP, 'lib/queries/bench.ts'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    expect(bench).toMatch(/screeningAsMatcher\(tx, \(\) => screenCase\(tx,/);
  });

  it('comes back with RESET ROLE, because it cannot switch back by name', () => {
    /*
     * After dropping, the current role is `ccn_match`, which is a member of nothing — so
     * `SET LOCAL ROLE ccn_console` from inside would fail. `RESET ROLE` returns to the
     * session's own role, which is what the connection authenticated as.
     */
    const handle = readFileSync(join(APP, 'lib/consoleDb.ts'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    expect(handle).toMatch(/RESET ROLE/);
    expect(handle).not.toMatch(/SET LOCAL ROLE ccn_console/);
  });

  it('keeps the audit write on the console handle', () => {
    // The matcher holds no write privilege anywhere, deliberately: choosing who is on a
    // bench is a read, and recording that somebody looked is not part of choosing.
    const match = readFileSync(join(APP, 'lib/queries/match.ts'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    expect(match).toMatch(/const db = await matchDb\(\)/);
    expect(match, 'the module no longer takes a console handle for its own writes')
      .toMatch(/consoleDb/);
  });
});
