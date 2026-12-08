/**
 * Who may sign in to this console, and the one screen that changes it.
 *
 * WHY THIS EXISTS. Adding the second person to this console meant editing
 * `OPERATOR_EMAILS` on the hosting provider and redeploying — so in practice there was
 * one operator, and a second was a task for whoever holds the Vercel login. That is the
 * wrong shape for the most consequential grant in the system: it is unaudited, it is
 * invisible from inside the tool, and it cannot be withdrawn in a hurry by the person
 * who would need to withdraw it.
 *
 * The environment list stays as the BOOTSTRAP — it is how the first operator exists on a
 * deployment with an empty database, and nothing here can remove it. After that the
 * register is the database: a grant is made by an operator who is already in, recorded
 * under `operator_account`, and withdrawn by setting `disabled_at`.
 *
 * WHAT A GRANT ACTUALLY DOES, and the screen says it in these words: it lets that
 * address request a sign-in link and read every household on this platform. There is no
 * lesser console role and this file does not invent one — a read-only operator who
 * could still see every family's clinical detail would be a distinction that reassures
 * without protecting, and the § 4 role matrix has no such role for the database to
 * enforce. Four audiences, one of which is "operator", is the whole model.
 *
 * NOTHING HERE DELETES. `disabled_at` is the withdrawal, because `audit_log` references
 * the actor by address and a deleted operator is a trail that stops making sense. A
 * restored account is the same row.
 */
import { consoleDb } from '@/lib/consoleDb';
import { audit, auditRead, type AuditContext } from '@/lib/audit';

export class ConsoleAccessError extends Error {}

export interface ConsoleOperator {
  id: string;
  email: string;
  displayName: string;
  createdOn: string;
  disabledOn: string | null;
  /** Whether the deployment's own list carries them, which no screen can change. */
  inEnvironment: boolean;
  /** Live sessions. Not a login history — `audit_log` is that. */
  liveSessions: number;
}

function environmentList(): Set<string> {
  return new Set((process.env.OPERATOR_EMAILS ?? '')
    .split(',').map((e) => e.trim().toLowerCase()).filter(Boolean));
}

export async function consoleOperators(ctx: AuditContext): Promise<ConsoleOperator[]> {
  const { query } = await consoleDb();
  const rows = await query<{
    id: string; email: string; display_name: string; created_at: string;
    disabled_at: string | null; live_sessions: string;
  }>(
    `SELECT u.id, u.email, u.display_name, u.created_at::text, u.disabled_at::text,
            (SELECT count(*) FROM sessions s
              WHERE s.user_id = u.id AND s.expires_at > now()
                AND s.audience = 'console')::text AS live_sessions
       FROM users u
      WHERE u.role = 'operator'
      ORDER BY u.disabled_at NULLS FIRST, u.created_at, u.email`,
  );

  const listed = environmentList();
  await auditRead(ctx, 'operator_account', null, { read: 'who may sign in' });

  return rows.map((r) => ({
    id: r.id,
    email: r.email,
    displayName: r.display_name,
    createdOn: r.created_at.slice(0, 10),
    disabledOn: r.disabled_at ? r.disabled_at.slice(0, 10) : null,
    inEnvironment: listed.has(r.email.trim().toLowerCase()),
    liveSessions: Number(r.live_sessions),
  }));
}

/**
 * Addresses in `OPERATOR_EMAILS` that have never signed in, so no row exists for them.
 *
 * On the screen because the alternative is a list that looks complete and is not: the
 * bootstrap list is live authorisation whether or not anybody has used it, and an
 * address sitting in it unnoticed is exactly the thing this screen exists to surface.
 */
export async function unusedBootstrapAddresses(): Promise<string[]> {
  const listed = [...environmentList()];
  if (listed.length === 0) return [];
  const { query } = await consoleDb();
  const rows = await query<{ email: string }>(
    `SELECT email FROM users WHERE email = ANY($1::text[])`, [listed]);
  const known = new Set(rows.map((r) => r.email.trim().toLowerCase()));
  return listed.filter((e) => !known.has(e));
}

/**
 * Grant console access to an address.
 *
 * REFUSES AN ADDRESS THAT IS ALREADY A FAMILY'S OR A PROVIDER'S, rather than promoting
 * it. `users` is one table for all four audiences and `role` holds one value, so
 * promoting would take away whatever portal they are signed in to — silently, from the
 * one screen least likely to be watching for it. The refusal says what the address is
 * already used for, because the operator granting it is entitled to know why.
 */
export async function grantConsoleAccess(
  ctx: AuditContext, input: { email: string; displayName: string },
): Promise<string> {
  const email = input.email.trim().toLowerCase();
  const displayName = input.displayName.trim() || (email.split('@')[0] ?? 'operator');
  const { query } = await consoleDb();

  const [existing] = await query<{ id: string; role: string; disabled_at: string | null }>(
    `SELECT id, role, disabled_at FROM users WHERE email = $1`, [email]);

  if (existing && existing.role !== 'operator') {
    throw new ConsoleAccessError(
      `${email} already has a ${existing.role} account on the family and provider side `
      + 'of the platform, and one address cannot be both. Use a different address for '
      + 'console access.',
    );
  }

  if (existing) {
    if (!existing.disabled_at) {
      throw new ConsoleAccessError(`${email} already has console access.`);
    }
    await query(`UPDATE users SET disabled_at = NULL WHERE id = $1`, [existing.id]);
    await audit({
      ...ctx, action: 'update', entity: 'operator_account', entityId: existing.id,
      diff: { restored: email },
    });
    return existing.id;
  }

  const [created] = await query<{ id: string }>(
    `INSERT INTO users (email, display_name, role) VALUES ($1, $2, 'operator')
     RETURNING id`,
    [email, displayName],
  );
  if (!created) throw new ConsoleAccessError('That account could not be created.');

  await audit({
    ...ctx, action: 'create', entity: 'operator_account', entityId: created.id,
    diff: { granted: email },
  });
  return created.id;
}

/**
 * Withdraw it, and end their sessions in the same breath.
 *
 * ENDING THE SESSIONS IS THE POINT. `disabled_at` is read by `getOperator` on every
 * request, so a disabled operator is already locked out — but leaving the rows live
 * means the one screen that shows live sessions goes on reporting them, and a withdrawal
 * that looks half-done is a withdrawal somebody checks twice at the wrong moment.
 * `ccn_console` holds DELETE on `sessions` and on nothing else.
 */
export async function withdrawConsoleAccess(
  ctx: AuditContext, userId: string,
): Promise<void> {
  const { query } = await consoleDb();
  const [row] = await query<{ email: string; disabled_at: string | null }>(
    `SELECT email, disabled_at::text FROM users WHERE id = $1 AND role = 'operator'`,
    [userId]);
  if (!row) throw new ConsoleAccessError('No operator account with that id.');
  if (row.disabled_at) throw new ConsoleAccessError('That account is already withdrawn.');

  if (ctx.actor.trim().toLowerCase() === row.email.trim().toLowerCase()) {
    throw new ConsoleAccessError(
      'That is your own account. Withdrawing it would sign you out of the screen you '
      + 'would need in order to put it back, so somebody else has to do it.',
    );
  }

  await query(`UPDATE users SET disabled_at = now() WHERE id = $1`, [userId]);
  await query(`DELETE FROM sessions WHERE user_id = $1`, [userId]);
  await audit({
    ...ctx, action: 'update', entity: 'operator_account', entityId: userId,
    diff: { withdrawn: row.email },
  });
}
