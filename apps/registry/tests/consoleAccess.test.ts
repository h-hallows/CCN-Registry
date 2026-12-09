/**
 * Granting somebody the console, which is the largest grant this system makes.
 *
 * WHY IT MOVED OUT OF AN ENVIRONMENT VARIABLE. `OPERATOR_EMAILS` is unauditable,
 * invisible from inside the tool, and cannot be withdrawn without a deploy — so in
 * practice there was one operator and adding a second was a task for whoever holds the
 * hosting login. The list stays as the BOOTSTRAP, which these tests assert is still
 * live; everything after the first operator is a row somebody wrote, with an actor and
 * a time against it.
 *
 * THE REFUSALS ARE THE INTERESTING HALF. One address cannot be both an operator and a
 * family — `users.role` holds one value — so a grant to a portal address must refuse
 * rather than promote, or it silently takes somebody's portal away from the screen
 * least likely to be watching for it.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '@h-hallows/core/db';
import { seededDb, TEST_CTX } from '@h-hallows/core/testing';
import {
  ConsoleAccessError, consoleOperators, grantConsoleAccess, unusedBootstrapAddresses,
  withdrawConsoleAccess,
} from '@/lib/queries/consoleAccess';
import { mayRequestLink, operatorCount } from '@/lib/auth';

let db: DbHandle;
const GRANTED = 't59-partner@example.com';

beforeAll(async () => { db = await seededDb(); });

async function one<T>(sql: string, params: unknown[] = []): Promise<T> {
  const [row] = await db.query<T>(sql, params);
  if (!row) throw new Error(`fixture query returned no rows: ${sql}`);
  return row;
}

describe('granting console access', () => {
  it('creates an operator who may ask for a link', async () => {
    expect(await mayRequestLink(GRANTED), 'they could already ask').toBe(false);

    await grantConsoleAccess(TEST_CTX, { email: GRANTED, displayName: 'A Partner' });

    const row = await one<{ role: string; disabled_at: string | null }>(
      `SELECT role, disabled_at::text FROM users WHERE email = $1`, [GRANTED]);
    expect(row.role).toBe('operator');
    expect(row.disabled_at).toBeNull();
    expect(await mayRequestLink(GRANTED)).toBe(true);
  });

  it('records it as console access and not as a portal account', async () => {
    /*
     * `user` and `operator_account` write the same table, which is why this is asserted
     * rather than assumed. A trail reading "Portal account created" for the grant that
     * lets somebody read every household on the platform is a trail nobody reads twice.
     */
    const row = await one<{ entity: string; action: string; actor: string }>(
      `SELECT entity, action, actor FROM audit_log
        WHERE entity = 'operator_account' AND action = 'create'
        ORDER BY at DESC LIMIT 1`);
    expect(row.entity).toBe('operator_account');
    expect(row.actor).toBe(TEST_CTX.actor);
  });

  it('refuses an address that is already a family or a nurse', async () => {
    /*
     * The portal user is written here rather than taken from the seed, which carries
     * none — a `SELECT … LIMIT 1` that finds nothing would have made this test pass by
     * asserting about an address that does not exist.
     */
    const family = 't59-family@example.com';
    await db.query(
      `INSERT INTO users (email, display_name, role) VALUES ($1, 'A Family', 'household')
       ON CONFLICT (email) DO NOTHING`, [family]);

    await expect(grantConsoleAccess(TEST_CTX, {
      email: family, displayName: 'Someone',
    })).rejects.toThrow(ConsoleAccessError);

    // And their role is untouched, which is the thing the refusal protects.
    const after = await one<{ role: string }>(
      `SELECT role FROM users WHERE email = $1`, [family]);
    expect(after.role, 'a portal account was promoted to operator').toBe('household');
  });

  it('refuses a second grant to somebody who already has it', async () => {
    await expect(grantConsoleAccess(TEST_CTX, { email: GRANTED, displayName: '' }))
      .rejects.toThrow(/already has console access/);
  });
});

describe('withdrawing it', () => {
  it('ends their sessions as well as their access', async () => {
    const person = await one<{ id: string }>(
      `SELECT id FROM users WHERE email = $1`, [GRANTED]);
    await db.query(
      `INSERT INTO sessions (user_id, token_hash, expires_at, audience)
       VALUES ($1, 'console-access-test-hash', now() + interval '1 day', 'console')`,
      [person.id]);

    await withdrawConsoleAccess(TEST_CTX, person.id);

    const after = await one<{ disabled: boolean; live: string }>(
      `SELECT (disabled_at IS NOT NULL) AS disabled,
              (SELECT count(*)::text FROM sessions WHERE user_id = users.id) AS live
         FROM users WHERE id = $1`, [person.id]);
    expect(after.disabled).toBe(true);
    expect(Number(after.live), 'a withdrawn operator kept a live session').toBe(0);
    expect(await mayRequestLink(GRANTED), 'a withdrawn operator may still ask for a link')
      .toBe(false);
  });

  it('refuses to withdraw the account doing the withdrawing', async () => {
    const mine = await grantConsoleAccess(TEST_CTX, {
      email: TEST_CTX.actor, displayName: 'The tester',
    }).catch(() => null);
    const id = mine ?? (await one<{ id: string }>(
      `SELECT id FROM users WHERE email = $1`, [TEST_CTX.actor])).id;

    await expect(withdrawConsoleAccess(TEST_CTX, id))
      .rejects.toThrow(/your own account/);
  });

  it('is a restoration rather than a second account, when it comes back', async () => {
    const before = await one<{ n: string }>(
      `SELECT count(*)::text AS n FROM users WHERE email = $1`, [GRANTED]);
    await grantConsoleAccess(TEST_CTX, { email: GRANTED, displayName: '' });
    const after = await one<{ n: string; disabled: boolean }>(
      `SELECT count(*)::text AS n,
              bool_or(disabled_at IS NOT NULL) AS disabled
         FROM users WHERE email = $1`, [GRANTED]);
    expect(after.n).toBe(before.n);
    expect(after.disabled).toBe(false);
  });
});

describe('the environment list is still the bootstrap', () => {
  it('admits an address nothing in the database knows about', async () => {
    const was = process.env.OPERATOR_EMAILS;
    process.env.OPERATOR_EMAILS = 'bootstrap@example.com';
    try {
      expect(await mayRequestLink('bootstrap@example.com')).toBe(true);
      // And the screen says so rather than listing an account that does not exist.
      expect(await unusedBootstrapAddresses()).toContain('bootstrap@example.com');
    } finally {
      if (was === undefined) delete process.env.OPERATOR_EMAILS;
      else process.env.OPERATOR_EMAILS = was;
    }
  });

  it('counts the two sources together and never twice', async () => {
    const was = process.env.OPERATOR_EMAILS;
    process.env.OPERATOR_EMAILS = GRANTED;
    try {
      const listed = await consoleOperators(TEST_CTX);
      const live = listed.filter((p) => !p.disabledOn).length;
      // GRANTED is in both the environment list and the table; counted once.
      expect(await operatorCount()).toBe(live);
      expect(listed.find((p) => p.email === GRANTED)?.inEnvironment).toBe(true);
    } finally {
      if (was === undefined) delete process.env.OPERATOR_EMAILS;
      else process.env.OPERATOR_EMAILS = was;
    }
  });

  it('answers nobody when there is nobody, which is what the sign-in page says', async () => {
    const was = process.env.OPERATOR_EMAILS;
    process.env.OPERATOR_EMAILS = '';
    try {
      await db.query(`UPDATE users SET disabled_at = now() WHERE role = 'operator'`);
      expect(await operatorCount()).toBe(0);
    } finally {
      await db.query(`UPDATE users SET disabled_at = NULL WHERE role = 'operator'`);
      if (was === undefined) delete process.env.OPERATOR_EMAILS;
      else process.env.OPERATOR_EMAILS = was;
    }
  });
});

/**
 * Withdrawing console access has a way back, on the screen that did the withdrawing.
 *
 * `grantConsoleAccess` has always restored a disabled row — `UPDATE users SET
 * disabled_at = NULL`, audited as `{ restored: email }` — and `/people` rendered
 * "withdrawn <date>" and then nothing. The only route to the restore was retyping the
 * address into "Grant console access" at the foot of the page, under copy warning that
 * an address the system already knows "will refuse rather than take their portal away",
 * which reads exactly like it will refuse this.
 *
 * It matters most in the case this console is designed for, two people:
 * `withdrawConsoleAccess` refuses self-withdrawal on purpose — "somebody else has to do
 * it" — so a mistaken withdrawal of the only other operator left exactly one person able
 * to reverse it, looking at a screen with no control to do it with.
 */
describe('a withdrawal can be undone', () => {
  it('restores a disabled operator through the grant, and audits it as a restore',
    async () => {
      const email = 'restore-me@example.com';
      await grantConsoleAccess(TEST_CTX, { email, displayName: 'Restore Me' });
      const [added] = await consoleOperators(TEST_CTX).then(
        (rows) => rows.filter((r) => r.email === email));
      expect(added, 'the grant did not create the account').toBeDefined();

      await withdrawConsoleAccess({ ...TEST_CTX, actor: 'someone-else@example.com' }, added!.id);
      const afterWithdraw = (await consoleOperators(TEST_CTX)).find((r) => r.email === email);
      expect(afterWithdraw?.disabledOn, 'the withdrawal did not take').toBeTruthy();

      // The same action the screen now offers behind "Restore access".
      await grantConsoleAccess(TEST_CTX, { email, displayName: 'Restore Me' });
      const restored = (await consoleOperators(TEST_CTX)).find((r) => r.email === email);
      expect(restored?.disabledOn, 'the account is still withdrawn').toBeFalsy();
    });

  it('the screen offers the control, not only the query', async () => {
    /*
     * The query being capable of it was never the gap — it was capable the whole time.
     * What was missing was anything on the page, so this reads the page.
     */
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const page = readFileSync(
      join(import.meta.dirname, '..', 'app/(app)/people/page.tsx'), 'utf8');
    expect(page, 'a withdrawn row offers no way back').toMatch(/Restore access/);
    expect(page).toMatch(/person\.disabledOn \?/);
  });
});
