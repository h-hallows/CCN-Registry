#!/usr/bin/env node
/**
 * When did anybody actually sign in to this console, and what is still open?
 *
 * A read-only companion to `operator:who`, written because that script reported three
 * live sessions for an operator who said they had never managed to sign in — and then
 * four, a few minutes later. A count cannot answer "when, and from what"; the audit log
 * can, because `consumeMagicLink` writes an `operator_session` create on every
 * successful sign-in and that table is append-only at the database level.
 *
 * It prints timestamps, not tokens. Only a session token's hash is stored, so there is
 * nothing to print even if it were wanted.
 *
 *   npm run operator:sessions -- https://ccn-registry.vercel.app
 */
import {
  LOCAL, chooseConnection, describeConnection, loadEnvironment, useSupabaseRootCa,
} from './console-env.mjs';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';

const target = (process.argv[2] ?? process.env.CONSOLE_URL ?? 'http://localhost:3000')
  .replace(/\/+$/, '');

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

console.error(`Reading ${describeConnection(chosen)}.\n`);

const require = createRequire(import.meta.url);
const tsx = require.resolve('tsx/cli');

const program = `
(async () => {
  const { getDb } = await import('@h-hallows/core/db');
  const { query } = await getDb();

  const sessions = await query(
    \`SELECT u.email, s.created_at::text AS created_at, s.expires_at::text AS expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.expires_at > now()
      ORDER BY s.created_at\`,
  );
  const signIns = await query(
    \`SELECT actor, at::text AS at
       FROM audit_log
      WHERE entity = 'operator_session' AND action = 'create'
      ORDER BY at DESC LIMIT 20\`,
  );
  console.log(JSON.stringify({ sessions, signIns }));
})().catch((err) => { console.error(err?.message ?? err); process.exit(1); });
`;

const result = spawnSync(process.execPath, [tsx, '--eval', program], {
  encoding: 'utf8', env: process.env, stdio: ['ignore', 'pipe', 'inherit'],
});
if (result.status !== 0) process.exit(result.status ?? 1);

let data;
try {
  data = JSON.parse((result.stdout ?? '').trim().split('\n').pop() ?? '{}');
} catch {
  console.error('Could not read the result.');
  process.exit(1);
}

console.log('Live sessions, oldest first:\n');
if ((data.sessions ?? []).length === 0) console.log('  none');
for (const s of data.sessions ?? []) {
  console.log(`  ${s.created_at.slice(0, 19)}  ${s.email}  expires ${s.expires_at.slice(0, 19)}`);
}

console.log('\nRecorded console sign-ins (audit_log, operator_session create):\n');
if ((data.signIns ?? []).length === 0) {
  console.log('  none — so any session above was not created by consumeMagicLink,');
  console.log('  or predates the audit row being written.');
}
for (const a of data.signIns ?? []) {
  console.log(`  ${a.at.slice(0, 19)}  ${a.actor}`);
}

/*
 * The comparison worth making by eye: one live session per recorded sign-in, or fewer.
 * MORE live sessions than sign-ins means something else is writing the table. FEWER is
 * normal — sessions expire and the audit row does not.
 *
 * And several live sessions for one person is expected rather than suspicious: the
 * console's `consumeMagicLink` inserts without deleting that user's existing rows, so
 * every sign-in leaves one behind for SESSION_TTL_DAYS. The public platform's
 * `startSession` deletes first, and its comment says why — the same accumulation was
 * found and fixed there. The console never got the fix.
 */
