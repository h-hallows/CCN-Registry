#!/usr/bin/env node
/**
 * Mint an operator sign-in link, from a machine that can reach the database.
 *
 * WHY THIS EXISTS. The console signs an operator in by emailing a link, and
 * `@h-hallows/core/mail` refuses to print one in production — a magic link is a bearer
 * credential and a log drain is not a place to put it. That is right, and it means a
 * deployment with no mail provider has no way in at all. Wiring Resend needs a verified
 * domain, which needs the trading name, which is with counsel; waiting for a lawyer in
 * order to look at your own software is the wrong shape of problem.
 *
 * So: the same two rows `requestMagicLink` writes, written from a terminal instead. The
 * link is printed HERE, on the machine of whoever ran it, with the connection string
 * they already hold. Nothing about the deployment changes and no new surface exists on
 * it — which is the whole difference between this and a "show me the link" button,
 * which would be an authentication bypass for anybody who could guess an operator's
 * address.
 *
 *   DATABASE_URL=... npm run operator:link -- you@example.com
 *
 * The address must be in OPERATOR_EMAILS, exactly as the login form requires.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import {
  LOCAL, chooseConnection, describeConnection, loadEnvironment, useSupabaseRootCa,
} from './console-env.mjs';

const email = (process.argv[2] ?? '').trim().toLowerCase();
const origin = (process.argv[3] ?? process.env.CONSOLE_URL ?? 'http://localhost:3000')
  .replace(/\/+$/, '');

if (!email || !email.includes('@')) {
  console.error('usage: npm run operator:link -- you@example.com [https://console.url]');
  process.exit(2);
}

let originIsLocal = true;
try { originIsLocal = LOCAL.test(new URL(origin).hostname); } catch { /* as below */ }

loadEnvironment(originIsLocal);
useSupabaseRootCa();

const permitted = (process.env.OPERATOR_EMAILS ?? '')
  .split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);

if (permitted.length === 0) {
  console.error(
    'OPERATOR_EMAILS is not set here. Nobody may sign in without it, and minting a link\n'
    + 'for an address the deployment will not accept would produce a link that fails at\n'
    + 'the last step for no visible reason.\n\n'
    + 'It is set on the deployment, not in this checkout. Put the SAME value in .env, or\n'
    + 'pass it for one run:\n\n'
    + '  OPERATOR_EMAILS=you@example.com npm run operator:link -- you@example.com \\\n'
    + '    https://ccn-registry.vercel.app',
  );
  process.exit(1);
}

/*
 * THIS CHECK IS THE AUTHORISATION, NOT A CONVENIENCE, and it was deleted once.
 *
 * `consumeMagicLink` in `apps/registry/lib/auth.ts` validates the token hash, its
 * expiry, that it has not been consumed, and that the user it belongs to has role
 * 'operator' and is not disabled. It does NOT consult OPERATOR_EMAILS. The login FORM
 * does — but a minted link skips the form entirely, which is the point of this script.
 *
 * So the only thing standing between "this script was run with an address" and "that
 * address can sign in to the deployed console for twelve hours" is the comparison
 * below. A refactor removed it while rearranging the connection handling, and the very
 * next run — a dry run with a made-up address, against production — got as far as
 * opening the connection. Nothing else in the path would have stopped it.
 * `apps/registry/tests/operatorLink.test.ts` drives this script as a process so that
 * cannot happen quietly again.
 */
if (!permitted.includes(email)) {
  console.error(`${email} is not in OPERATOR_EMAILS, so the console's login form would`
    + ' refuse it — and a link minted here does not go through that form, so this is the'
    + ' only check there is.');
  process.exit(1);
}

const chosen = chooseConnection(
  originIsLocal, originIsLocal ? 'a console on this machine' : `a link to ${origin}`,
);
if (!chosen.ok) {
  console.error(chosen.message);
  console.error(
    '\nThe token row would be written where that console cannot read it, and the only\n'
    + 'symptom is the console calling a correctly-minted link invalid.',
  );
  process.exit(1);
}

console.error(`Writing to ${describeConnection(chosen)}, for a link to ${origin}.`);

const token = randomBytes(32).toString('base64url');
const tokenHash = createHash('sha256').update(token).digest('hex');

const require = createRequire(import.meta.url);
const tsx = require.resolve('tsx/cli');

/*
 * Wrapped in an async function rather than written with top-level await: `tsx --eval`
 * transpiles to CJS, where top-level await is an error.
 */
const program = `
(async () => {
  const { getDb } = await import('@h-hallows/core/db');
  const { query } = await getDb();
  const [user] = await query(
    \`INSERT INTO users (email, display_name, role)
     VALUES ($1, $2, 'operator')
     ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email
     RETURNING id, disabled_at\`,
    [${JSON.stringify(email)}, ${JSON.stringify(email.split('@')[0])}],
  );
  if (!user) { console.error('could not create or find that operator'); process.exit(1); }
  if (user.disabled_at) {
    console.error('That operator is disabled. Clear disabled_at deliberately first.');
    process.exit(1);
  }
  await query(
    \`INSERT INTO auth_tokens (user_id, token_hash, expires_at)
     VALUES ($1, $2, now() + interval '12 hours')\`,
    [user.id, ${JSON.stringify(tokenHash)}],
  );
})().catch((err) => { console.error(err?.message ?? err); process.exit(1); });
`;

const result = spawnSync(process.execPath, [tsx, '--eval', program], {
  stdio: ['ignore', 'inherit', 'inherit'],
  env: process.env,
});

if (result.status !== 0) process.exit(result.status ?? 1);

console.log(`\nSign-in link for ${email}, good for 12 hours and usable once:\n`);
console.log(`${origin}/login/verify?token=${token}\n`);
console.log('Only the hash is stored. This is the one time the link is readable.');
