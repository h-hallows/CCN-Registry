/**
 * Single-operator authentication by email magic link. Spec § 2.
 *
 * Only addresses listed in OPERATOR_EMAILS may request a link, so this is not an open
 * sign-up surface. Tokens and session identifiers are stored as SHA-256 hashes: a stolen
 * database backup does not yield a usable session.
 *
 * In development the link is printed to the server console rather than emailed. Wiring a
 * mail provider is a deployment step, not a code change here.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { cookies } from 'next/headers';
import { getDb, withRole } from '@h-hallows/core/db';
import { audit } from '@/lib/audit';
import { consoleDb } from '@/lib/consoleDb';

export const SESSION_COOKIE = 'ccn_session';
const TOKEN_TTL_MINUTES = 15;
const SESSION_TTL_DAYS = 14;

export interface Operator {
  id: string;
  email: string;
  displayName: string;
  role: string;
}

function hash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function permittedEmails(): string[] {
  return (process.env.OPERATOR_EMAILS ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

export function isPermittedOperator(email: string): boolean {
  const allowed = permittedEmails();
  const candidate = email.trim().toLowerCase();
  return allowed.some((a) => {
    // Constant-time compare so the response does not leak which addresses are listed.
    const x = Buffer.from(a);
    const y = Buffer.from(candidate);
    return x.length === y.length && timingSafeEqual(x, y);
  });
}

/**
 * Issue a magic link. Returns the URL so a development caller can print it. The caller
 * must not reveal to the browser whether the address was permitted.
 */
export async function requestMagicLink(
  email: string,
  origin: string,
): Promise<{ url: string } | null> {
  if (!isPermittedOperator(email)) return null;

  /*
   * `consoleDb()` rather than the raw handle, as of 6 December 2026, and the reason is
   * that the raw handle stopped being a privileged one. `DATABASE_URL` names
   * `ccn_console`, which holds neither exemption, so a statement that asserts no claim
   * meets `operator_all FOR ALL USING (is_operator())` and touches nothing — and on this
   * deployment no connection asserts a claim, because Supabase's pooler drops the libpq
   * startup options core sets them with. Core `INVARIANTS.md` I16 has the measurements.
   *
   * So this upsert and the token insert below would both have failed silently or loudly
   * depending on the statement, and the sign-in surface is the one place where "it was
   * working yesterday" cannot be the first way anybody finds out.
   */
  const { query } = await consoleDb();
  const normalised = email.trim().toLowerCase();
  const [user] = await query<{ id: string }>(
    `INSERT INTO users (email, display_name)
     VALUES ($1, $2)
     ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email
     RETURNING id`,
    [normalised, normalised.split('@')[0] ?? 'operator'],
  );
  if (!user) return null;

  const token = randomBytes(32).toString('base64url');
  await query(
    `INSERT INTO auth_tokens (user_id, token_hash, expires_at)
     VALUES ($1, $2, now() + ($3 || ' minutes')::interval)`,
    [user.id, hash(token), String(TOKEN_TTL_MINUTES)],
  );

  return { url: `${origin}/login/verify?token=${token}` };
}

/** Consume a magic-link token and start a session. Single use. */
export async function consumeMagicLink(token: string): Promise<Operator | null> {
  /*
   * ONE TRANSACTION, WITH THE OPERATOR CLAIM, and both halves of that are changes.
   *
   * The claim, because `DATABASE_URL` now names `ccn_console` and nothing arrives with
   * the connection (core `INVARIANTS.md` I16): without it the UPDATE below matches no
   * row and this function returns null for a perfectly good link.
   *
   * The transaction, because these three statements were three autocommits — consume the
   * token, delete the old sessions, insert the new one. A failure between the first and
   * the third burned a single-use token and left the operator signed out, with the only
   * recovery being another emailed link. They are one act and now commit as one.
   *
   * It is NOT circular to assert the operator claim here, which is the question
   * `getOperator` answers differently a few lines down. That read decides whether a
   * caller IS an operator, so it must not claim to be one. This one has already been
   * given a secret that only an operator's mailbox received, and `isPermittedOperator`
   * gated the issuing; the claim is what lets it write the session it has earned.
   */
  const { transaction } = await consoleDb();
  return transaction(async (tx) => {
  const query = <T>(sql: string, params: unknown[]) => tx.query<T>(sql, params);
  const [row] = await query<{ user_id: string; email: string; display_name: string; role: string }>(
    `UPDATE auth_tokens t
        SET consumed_at = now()
      WHERE t.token_hash = $1 AND t.consumed_at IS NULL AND t.expires_at > now()
        -- The same two predicates as getOperator. A link issued before someone was
        -- disabled must not still let them in.
        AND EXISTS (SELECT 1 FROM users u
                     WHERE u.id = t.user_id
                       AND u.role = 'operator'
                       AND u.disabled_at IS NULL)
      RETURNING t.user_id,
                (SELECT email FROM users WHERE id = t.user_id)        AS email,
                (SELECT display_name FROM users WHERE id = t.user_id) AS display_name,
                (SELECT role FROM users WHERE id = t.user_id)         AS role`,
    [hash(token)],
  );
  if (!row) return null;

  const sessionToken = randomBytes(32).toString('base64url');
  /*
   * ANY EARLIER SESSION FOR THIS OPERATOR ENDS HERE, and the delete is the point.
   *
   * Without it each sign-in left a live `sessions` row behind for SESSION_TTL_DAYS. The
   * console has a sign-out, and it ends the session whose cookie the browser is holding
   * — so every other row stayed live and unreachable, by design rather than by neglect:
   * there was no screen, and no way for the operator to end one they could not see.
   * `scripts/operator-sessions.mjs` exists because counting them was the only way to
   * find out.
   *
   * CCN-external's `startSession` already does exactly this and its comment says the
   * same accumulation was found and fixed there. The console never got the fix. Two
   * applications writing one `sessions` table with opposite habits is the worse half of
   * that: whichever behaviour somebody reads, the other one is also true somewhere.
   *
   * The cost is real and small: signing in on a second device ends the first. For a
   * console whose entire authorisation is a twelve-hour emailed link, an unbounded set
   * of live sessions nobody can enumerate is the larger risk, and the public platform
   * settled this question already. Matching it is the conservative answer.
   */
  await query(`DELETE FROM sessions WHERE user_id = $1`, [row.user_id]);
  /*
   * `audience` is named rather than left to the trigger that would derive it.
   *
   * Migration 0041 fills it from the user's role when an INSERT omits it, so this would
   * work either way — and saying `console` turns a derivation into an assertion the
   * database checks: if this ever ran for a user who is not an operator, the row is
   * refused instead of quietly written as a portal session. The console asking for the
   * console's audience is a statement about what this code believes, and the point of
   * putting the boundary in the schema is that a belief gets checked.
   */
  await query(
    `INSERT INTO sessions (user_id, token_hash, expires_at, audience)
     VALUES ($1, $2, now() + ($3 || ' days')::interval, 'console')`,
    [row.user_id, hash(sessionToken), String(SESSION_TTL_DAYS)],
  );

  const jar = await cookies();
  jar.set(SESSION_COOKIE, sessionToken, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_TTL_DAYS * 86_400,
  });

  const operator: Operator = {
    id: row.user_id, email: row.email, displayName: row.display_name, role: row.role,
  };
  /*
   * No id. The row that was created is a `sessions` row, nothing reads one back, and
   * `actor` already names the operator who signed in — putting their users id under an
   * entity whose table is `sessions` is exactly the mismatch this vocabulary exists to
   * stop.
   */
  await audit({ actor: operator.email, action: 'create', entity: 'operator_session' });
  return operator;
  });
}

export async function getOperator(): Promise<Operator | null> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token) return null;

  /*
   * DROPPED TO `ccn_console` WITH NO CLAIM, and the missing claim is the point.
   *
   * This read decides WHETHER the caller is an operator. It cannot ask under the
   * operator claim, because the claim is what the answer is supposed to justify — and
   * `operator_all` is `USING (is_operator())`, so a claim-bearing connection is shown
   * every session in the table. That is why this ran on the owner's handle, which holds
   * `rolbypassrls` on the deployed database, and why it was the one place in this
   * console where application code was the whole control.
   *
   * Core migration 0042 gives `ccn_console` two SELECT policies — operator sessions, and
   * operator users — so a claimless drop sees exactly the rows this function is entitled
   * to. A household's session is not refused here; it is not there. Deleting the
   * predicates below would not change what comes back, which is what it means for the
   * database to carry the boundary rather than this file.
   *
   * `withRole` directly rather than `consoleDb()`: that handle sets the operator claim,
   * which is the one thing this read must not do.
   */
  const handle = await getDb();
  const query = <T>(sql: string, params: unknown[]) =>
    withRole(handle, 'ccn_console', null, (tx) => tx.query<T>(sql, params));
  /*
   * `role` and `disabled_at` are both predicates here, not decoration.
   *
   * This checked only that a live session row existed. `role` was selected and never
   * compared to anything, and `disabled_at` was not read at all — while `users` and
   * `sessions` are ONE table shared by all four audiences and both applications. So
   * the console's single authorization decision was satisfied by any user of any role
   * holding any live session, and `disabled_at` — the documented way to withdraw
   * access, since rows are never deleted — had no effect on the console whatsoever: a
   * disabled operator kept working sessions for up to fourteen days.
   *
   * Not reachable today, because the console's only session issuer gates on
   * OPERATOR_EMAILS and the portal uses a different cookie and a different token
   * table. It becomes reachable the moment the two are served from one host, a portal
   * token leaks, or any future entry point issues a session for a non-operator. The
   * sibling application has checked both from the start and says why.
   */
  const [row] = await query<{ id: string; email: string; display_name: string; role: string }>(
    /*
     * `s.audience = 'console'` is the third predicate, and it is a different KIND of
     * check from the two beside it.
     *
     * `u.role` and `u.disabled_at` ask about the person. The audience asks about the
     * SESSION: which application issued it. Before migration 0041 there was no way to
     * ask that — a row recorded a user and a token and nothing else — so both
     * applications re-derived the boundary from the role, and the whole of it was this
     * clause here and one line of TypeScript in the sibling. Now the row carries the
     * fact, the database refuses one that disagrees with the role, and this asks for it.
     *
     * Belt and braces on purpose: with the role predicate present it is redundant today.
     * It stops being redundant the moment anything else issues a session for an
     * operator-roled user — a second console, an admin script, an SSO bridge — and it is
     * the clause that would still be true if somebody relaxed the one above it.
     */
    `SELECT u.id, u.email, u.display_name, u.role
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1
        AND s.expires_at > now()
        AND s.audience = 'console'
        AND u.role = 'operator'
        AND u.disabled_at IS NULL`,
    [hash(token)],
  );
  return row ? { id: row.id, email: row.email, displayName: row.display_name, role: row.role } : null;
}

export async function signOut(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) {
    // `ccn_console` holds DELETE on `sessions` and on nothing else (core migration 0040),
    // which exists for exactly this statement and the two beside it.
    const { query } = await consoleDb();
    await query(`DELETE FROM sessions WHERE token_hash = $1`, [hash(token)]);
  }
  jar.delete(SESSION_COOKIE);
}
