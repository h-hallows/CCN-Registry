/**
 * The console's one authorization decision.
 *
 * `getOperator()` checked that a live session row existed and nothing else. `role`
 * was selected and never compared to anything; `disabled_at` was not read at all —
 * while `users` and `sessions` are ONE table shared by all four audiences and both
 * applications. So the gate was satisfied by any user of any role holding any live
 * session, and `disabled_at`, the documented way to withdraw access, had no effect on
 * the console whatsoever.
 *
 * These run the query the function runs, against the real schema, because that is
 * where the predicates live.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { DbHandle } from '@h-hallows/core/db';
import { seededDb } from '@h-hallows/core/testing';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { app } from './paths';

let db: DbHandle;
const hash = (t: string) => createHash('sha256').update(t).digest('hex');

/** Exactly the lookup in apps/registry/lib/auth.ts getOperator(). */
const LOOKUP = `
  SELECT u.id, u.email, u.display_name, u.role
    FROM sessions s JOIN users u ON u.id = s.user_id
   WHERE s.token_hash = $1
     AND s.expires_at > now()
     AND u.role = 'operator'
     AND u.disabled_at IS NULL`;

async function one<T>(sql: string, params: unknown[] = []): Promise<T> {
  const [row] = await db.query<T>(sql, params);
  if (!row) throw new Error(`fixture returned no rows: ${sql}`);
  return row;
}

async function sessionFor(email: string, role: string, token: string, disabled = false) {
  const u = await one<{ id: string }>(
    `INSERT INTO users (email, display_name, role, disabled_at)
     VALUES ($1, $1, $2::user_role, $3)
     ON CONFLICT (email) DO UPDATE SET role = EXCLUDED.role, disabled_at = EXCLUDED.disabled_at
     RETURNING id`,
    [email, role, disabled ? new Date().toISOString() : null]);
  await db.query(
    `INSERT INTO sessions (user_id, token_hash, expires_at)
     VALUES ($1, $2, now() + interval '1 day')`, [u.id, hash(token)]);
  return u.id;
}

beforeAll(async () => { db = await seededDb(); });

describe('only an enabled operator gets in', () => {
  it('lets a live operator session through', async () => {
    await sessionFor('auth-operator@example.com', 'operator', 'tok-operator');
    const rows = await db.query(LOOKUP, [hash('tok-operator')]);
    expect(rows).toHaveLength(1);
  });

  it('turns away a household session, which shares the same tables', async () => {
    await sessionFor('auth-household@example.com', 'household', 'tok-household');
    const rows = await db.query(LOOKUP, [hash('tok-household')]);
    expect(rows).toEqual([]);
  });

  it('turns away a provider session', async () => {
    await sessionFor('auth-provider@example.com', 'provider', 'tok-provider');
    expect(await db.query(LOOKUP, [hash('tok-provider')])).toEqual([]);
  });

  it('turns away a disabled operator, which is what disabling is for', async () => {
    await sessionFor('auth-disabled@example.com', 'operator', 'tok-disabled', true);
    expect(await db.query(LOOKUP, [hash('tok-disabled')])).toEqual([]);
  });

  it('turns away an expired session', async () => {
    const u = await one<{ id: string }>(
      `INSERT INTO users (email, display_name, role)
       VALUES ('auth-expired@example.com', 'x', 'operator') RETURNING id`);
    await db.query(
      `INSERT INTO sessions (user_id, token_hash, expires_at)
       VALUES ($1, $2, now() - interval '1 day')`, [u.id, hash('tok-expired')]);
    expect(await db.query(LOOKUP, [hash('tok-expired')])).toEqual([]);
  });

  it('the old lookup would have let all of them in, so this is not vacuous', async () => {
    const OLD = `SELECT u.id FROM sessions s JOIN users u ON u.id = s.user_id
                  WHERE s.token_hash = $1 AND s.expires_at > now()`;
    for (const t of ['tok-household', 'tok-provider', 'tok-disabled']) {
      expect(await db.query(OLD, [hash(t)]), `${t} was already refused`).toHaveLength(1);
    }
  });
});

/**
 * One live session per operator, which the console did not manage until 3 December 2026.
 *
 * `consumeMagicLink` inserted a `sessions` row and deleted nothing, so every sign-in left
 * one behind for SESSION_TTL_DAYS. The sign-out ends the session whose cookie the browser
 * holds, which means every other row stayed live and unreachable: no screen listed them
 * and the operator could not end what they could not see. CCN-external's `startSession`
 * has deleted first for some time and its comment records finding exactly this; the
 * console never got the fix, so one `sessions` table had two applications writing it with
 * opposite habits.
 *
 * Tested as SQL rather than through the function, like the lookup above: `consumeMagicLink`
 * sets a cookie, so it needs a request context that a unit test does not have. The
 * ordering is asserted against the source as well, because a delete that runs after the
 * insert would wipe the session it had just issued and log the operator straight back
 * out — a reorder is the likely regression here, not a deletion.
 */
describe('signing in ends the operator\'s other sessions', () => {
  /** Exactly the two statements apps/registry/lib/auth.ts consumeMagicLink runs. */
  async function signIn(userId: string, token: string) {
    await db.query(`DELETE FROM sessions WHERE user_id = $1`, [userId]);
    await db.query(
      `INSERT INTO sessions (user_id, token_hash, expires_at)
       VALUES ($1, $2, now() + interval '14 days')`, [userId, hash(token)]);
  }

  it('leaves exactly one, and it is the newest', async () => {
    const userId = await sessionFor('two-devices@ccn.test', 'operator', 'first-device');
    await signIn(userId, 'second-device');

    const { n } = await one<{ n: number }>(
      `SELECT count(*)::int AS n FROM sessions WHERE user_id = $1 AND expires_at > now()`,
      [userId]);
    expect(n, 'a sign-in that leaves two live sessions is the accumulation this fixes')
      .toBe(1);

    // The new one works and the old one is gone, rather than both working.
    expect(await db.query(LOOKUP, [hash('second-device')])).toHaveLength(1);
    expect(await db.query(LOOKUP, [hash('first-device')])).toHaveLength(0);
  });

  it('does not touch anybody else', async () => {
    // The delete is keyed on the user. A WHERE somebody drops would sign out the whole
    // organisation, and both applications share this table.
    const mine = await sessionFor('mine@ccn.test', 'operator', 'mine-token');
    await sessionFor('theirs@ccn.test', 'operator', 'theirs-token');
    await signIn(mine, 'mine-again');
    expect(await db.query(LOOKUP, [hash('theirs-token')])).toHaveLength(1);
  });

  it('auth.ts deletes before it inserts', () => {
    const source = readFileSync(app('lib/auth.ts'), 'utf8');
    const del = source.indexOf('DELETE FROM sessions WHERE user_id');
    const ins = source.indexOf('INSERT INTO sessions');
    expect(del, 'consumeMagicLink no longer ends the operator\'s other sessions')
      .toBeGreaterThan(-1);
    expect(ins).toBeGreaterThan(-1);
    expect(del, 'the delete must run BEFORE the insert, or it removes the session it has'
      + ' just issued and signs the operator straight back out').toBeLessThan(ins);
  });
});
