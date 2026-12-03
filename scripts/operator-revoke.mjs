#!/usr/bin/env node
/**
 * Withdraw an operator's access, or give it back.
 *
 * WHY THIS IS A SCRIPT AND NOT A SCREEN. The console can revoke a household's, a
 * provider's and a partner's portal access — `revokeAccess` in
 * `apps/registry/lib/domain/portalAccess.ts` — and it refuses anything that is not a
 * portal subject, by `isPortalSubjectKind(user.role)`. So there is no way, anywhere in
 * the product, to withdraw an OPERATOR's access. An operator account, once it exists,
 * exists.
 *
 * That gap had never been visible because operator accounts only appeared one at a
 * time, by hand. It became visible when a refactor deleted the address check in
 * `operator-link.mjs` and a dry run created `someone@example.com` on the production
 * database with a live twelve-hour sign-in link, and nothing in the product could
 * close it.
 *
 * WHAT DISABLING ACTUALLY DOES, which is why it is the right lever and not a delete:
 * `consumeMagicLink` and `getOperator` both require `disabled_at IS NULL`, so setting
 * it invalidates every outstanding sign-in link AND every live session in one write,
 * immediately, with no row removed from the compliance record. `--restore` clears it.
 *
 *   npm run operator:revoke -- someone@example.com https://ccn-registry.vercel.app
 *   npm run operator:revoke -- them@example.com --restore
 *
 * `npm run operator:who` is how you see what this changed.
 */
import {
  LOCAL, chooseConnection, describeConnection, loadEnvironment, useSupabaseRootCa,
} from './console-env.mjs';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const restore = args.includes('--restore');
const rest = args.filter((a) => a !== '--restore');
const email = (rest[0] ?? '').trim().toLowerCase();
const target = (rest[1] ?? process.env.CONSOLE_URL ?? 'http://localhost:3000')
  .replace(/\/+$/, '');

if (!email || !email.includes('@')) {
  console.error('usage: npm run operator:revoke -- them@example.com [url] [--restore]');
  process.exit(2);
}

let targetIsLocal = true;
try { targetIsLocal = LOCAL.test(new URL(target).hostname); } catch { /* as below */ }

loadEnvironment(targetIsLocal);
useSupabaseRootCa();

const chosen = chooseConnection(
  targetIsLocal, targetIsLocal ? 'a console on this machine' : `the console at ${target}`,
);
if (!chosen.ok) {
  console.error(chosen.message);
  process.exit(1);
}

console.error(`Writing to ${describeConnection(chosen)}.\n`);

const require = createRequire(import.meta.url);
const tsx = require.resolve('tsx/cli');

/*
 * One transaction: the state change and the record of it. An access change that leaves
 * no audit row is the kind of thing this codebase exists not to do — and `audit_log` is
 * append-only at the database level, so the row cannot be tidied away afterwards.
 *
 * The actor is the script, not a person. Nobody is signed in when this runs; claiming
 * an operator's address here would put a name against an action they did not take.
 */
const program = `
(async () => {
  const { getDb } = await import('@h-hallows/core/db');
  const handle = await getDb();
  await handle.transaction(async (tx) => {
    const [user] = await tx.query(
      \`SELECT id::text AS id, role::text AS role, disabled_at::text AS disabled_at
         FROM users WHERE lower(email) = $1\`,
      [${JSON.stringify(email)}],
    );
    if (!user) { console.error('No account with that address on this database.'); process.exit(1); }
    if (user.role !== 'operator') {
      console.error('That is a ' + user.role + ' account, not an operator. Portal access is'
        + ' revoked from the console, where it is audited against the person doing it.');
      process.exit(1);
    }

    const restoring = ${restore ? 'true' : 'false'};
    if (restoring && !user.disabled_at) {
      console.error('That account is not disabled. Nothing to restore.'); process.exit(1);
    }
    if (!restoring && user.disabled_at) {
      console.error('Already disabled at ' + user.disabled_at + '.'); process.exit(1);
    }

    if (!restoring) {
      /*
       * THE LOCKOUT GUARD. Disabling the last enabled operator leaves a console nobody
       * can sign in to, and the only way back is this script against a database you
       * still hold the connection string for. Refused rather than warned about.
       */
      const [others] = await tx.query(
        \`SELECT count(*)::int AS n FROM users
           WHERE role = 'operator' AND disabled_at IS NULL AND id <> $1\`,
        [user.id],
      );
      if (others.n === 0) {
        console.error('That is the only operator who can still sign in. Disabling it'
          + ' leaves a console nobody can reach. Create another operator first.');
        process.exit(1);
      }
    }

    const [live] = await tx.query(
      \`SELECT
         (SELECT count(*)::int FROM auth_tokens t
           WHERE t.user_id = $1 AND t.consumed_at IS NULL AND t.expires_at > now()) AS links,
         (SELECT count(*)::int FROM sessions s
           WHERE s.user_id = $1 AND s.expires_at > now())                           AS sessions\`,
      [user.id],
    );

    await tx.query(
      \`UPDATE users SET disabled_at = \${restoring ? 'NULL' : 'now()'} WHERE id = $1\`,
      [user.id],
    );

    await tx.query(
      \`INSERT INTO audit_log (actor, action, entity, entity_id, diff)
       VALUES ($1, 'update', 'user', $2, $3)\`,
      ['scripts/operator-revoke', user.id, JSON.stringify({
        wrote: ['disabled_at'],
        to: restoring ? null : 'now()',
        closed: restoring ? null : { liveLinks: live.links, liveSessions: live.sessions },
      })],
    );

    console.log(JSON.stringify({ links: live.links, sessions: live.sessions }));
  });
})().catch((err) => { console.error(err?.message ?? err); process.exit(1); });
`;

const result = spawnSync(process.execPath, [tsx, '--eval', program], {
  encoding: 'utf8', env: process.env, stdio: ['ignore', 'pipe', 'inherit'],
});

if (result.status !== 0) process.exit(result.status ?? 1);

let closed = { links: 0, sessions: 0 };
try {
  closed = JSON.parse((result.stdout ?? '').trim().split('\n').pop() ?? '{}');
} catch { /* the write succeeded; only the summary is unavailable */ }

if (restore) {
  console.log(`${email} can sign in again. Any link minted before it was disabled is`
    + ' still only valid until its own expiry.');
} else {
  console.log(`${email} is disabled. That closed ${closed.links ?? 0} outstanding`
    + ` sign-in link(s) and ${closed.sessions ?? 0} live session(s) immediately —`
    + ' `consumeMagicLink` and `getOperator` both require `disabled_at IS NULL`.');
  console.log('Nothing was deleted. `npm run operator:revoke -- '
    + `${email} --restore` + '` puts it back.');
}
