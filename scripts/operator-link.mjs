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
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * The environment the deployment has, assembled on a laptop.
 *
 * WHY THIS IS HERE AND NOT IN THE README. The documented command was
 * `npm run operator:link`, and against the Supabase database that exists it could not
 * work three different ways: this script reads `process.env` and nothing loads `.env`
 * for it; the connection string for the deployed database is in `.env.supabase` under
 * `POSTGRES_URL` rather than `DATABASE_URL`; and the Supabase pooler presents a
 * certificate signed by its own root CA, so `pg` fails with SELF_SIGNED_CERT_IN_CHAIN
 * unless Node is pointed at `supabase-root-ca.crt`. The instruction was written on a
 * machine talking to Docker, and it stayed true there.
 *
 * Nothing here overrides a variable that is already set, so an explicit
 * `DATABASE_URL=... npm run operator:link` still wins.
 */
function loadEnvFile(name) {
  const path = join(REPO, name);
  if (!existsSync(path)) return;
  /*
   * `/\r?\n/`, and the carriage return is not a tidiness point. In JavaScript `\r` is a
   * line terminator, so `.` does not match it and `(.*)$` on a CRLF line fails
   * outright — the regex finds no key at all rather than a key with a stray character.
   * `.env.supabase` came out of Vercel with CRLF endings, so the file loaded silently
   * as nothing, and the script went on to the Docker connection in `.env` as though
   * the deployed one had never been offered.
   */
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1];
    if (process.env[key] !== undefined && process.env[key] !== '') continue;
    let value = m[2].trim();
    if ((value.startsWith('"') && value.endsWith('"'))
      || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    process.env[key] = value;
  }
}

const originArg = (process.argv[3] ?? process.env.CONSOLE_URL ?? 'http://localhost:3000')
  .replace(/\/+$/, '');
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/;
let originIsLocal = true;
try { originIsLocal = LOCAL.test(new URL(originArg).hostname); } catch { /* checked below */ }

/*
 * THE LINK'S DESTINATION DECIDES WHICH DATABASE IT IS WRITTEN TO.
 *
 * `.env` holds the Docker connection and `.env.supabase` holds the deployed one, so
 * whichever is loaded first wins — and loading `.env` first means
 * `npm run operator:link -- you@example.com https://ccn-registry.vercel.app` writes the
 * token row to a database on this laptop and hands you a link for a console that cannot
 * see it. The console then says the link is invalid, which is true and tells you
 * nothing. That is almost certainly why signing in has not worked.
 *
 * So the order follows the origin, and the mismatch check below catches it however it
 * arose.
 */
/*
 * AN EXPLICIT CONNECTION MEANS THE ENVIRONMENT IS COMPLETE, so the files are not read.
 *
 * Not a nicety. The files do not only fill gaps — they ADD CANDIDATES, and the choice
 * below is made among whatever candidates exist. So `DATABASE_URL=<local> ... --
 * you@example.com https://ccn-registry.vercel.app` would, with `.env.supabase` on disk,
 * find the production string, match it to the remote origin, and write there: the
 * caller named one database and the script used another. That is how a test of this
 * script nearly wrote an operator row to production.
 */
const explicitConnection = Boolean(process.env.DATABASE_URL || process.env.POSTGRES_URL);

if (!explicitConnection) {
  if (originIsLocal) {
    loadEnvFile('.env.local');
    loadEnvFile('.env');
    loadEnvFile('.env.supabase');
  } else {
    loadEnvFile('.env.supabase');
    loadEnvFile('.env.local');
    loadEnvFile('.env');
  }
}

/*
 * Set BEFORE the spawn, and that is the whole reason it works. Node reads
 * NODE_EXTRA_CA_CERTS once, at startup, so assigning it to `process.env` here changes
 * nothing about THIS process — but the child below is started with this environment and
 * reads it at its own startup, which is where the connection is actually made.
 *
 * The certificate is a public trust anchor, not a secret, and it keeps verification ON.
 * The alternative going around is `sslmode=no-verify`, and a registry holding household
 * health records is the wrong place to stop checking who you are talking to.
 */
const ca = join(REPO, 'supabase-root-ca.crt');
if (!process.env.NODE_EXTRA_CA_CERTS && existsSync(ca)) process.env.NODE_EXTRA_CA_CERTS = ca;

const email = (process.argv[2] ?? '').trim().toLowerCase();
const origin = originArg;

if (!email || !email.includes('@')) {
  console.error('usage: npm run operator:link -- you@example.com [https://console.url]');
  process.exit(2);
}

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
 */
if (!permitted.includes(email)) {
  console.error(`${email} is not in OPERATOR_EMAILS, so the console's login form would`
    + ' refuse it — and a link minted here does not go through that form, so this is the'
    + ' only check there is.');
  process.exit(1);
}

/*
 * WHICH CONNECTION, CHOSEN BY WHERE THE LINK POINTS.
 *
 * Load order could not settle this on its own: `.env` supplies `DATABASE_URL` and
 * `.env.supabase` supplies `POSTGRES_URL`, so they are different keys and neither
 * shadows the other however they are read. Preferring one key over the other by name
 * would just move the wrong default somewhere less visible.
 *
 * So the candidates are matched against the origin by whether each is on this machine.
 * Exactly one match is the answer; none or several is a question for the person running
 * it, and the message names variables rather than printing connection strings.
 */
const CANDIDATES = ['DATABASE_URL', 'POSTGRES_URL', 'POSTGRES_URL_NON_POOLING',
  'DATABASE_URL_UNPOOLED', 'DIRECT_URL'];

const found = [];
for (const key of CANDIDATES) {
  const value = process.env[key];
  if (!value) continue;
  let host = null;
  try { host = new URL(value).hostname; } catch { /* reported as unparseable below */ }
  if (found.some((c) => c.value === value)) continue;
  found.push({ key, value, host, local: host ? LOCAL.test(host) : null });
}

if (found.length === 0) {
  console.error(
    'No connection string. None of ' + CANDIDATES.join(', ') + ' is set, and neither\n'
    + '.env nor .env.supabase supplied one. This writes two rows to the database the\n'
    + 'console reads, so it has to be that same database.',
  );
  process.exit(1);
}

const matching = found.filter((c) => c.local === originIsLocal);
if (matching.length === 0) {
  console.error(
    `The link is for ${originIsLocal ? 'a console on this machine' : origin}, and every\n`
    + 'connection string here points the other way:\n'
    + found.map((c) => `  ${c.key} -> ${c.host ?? '(unparseable)'}`).join('\n')
    + '\n\nThe token row would be written where that console cannot read it, and the only\n'
    + 'symptom is the console calling a correctly-minted link invalid. Set the matching\n'
    + 'one for this run:\n'
    + `  DATABASE_URL=... npm run operator:link -- you@example.com ${origin}`,
  );
  process.exit(1);
}
if (matching.length > 1 && new Set(matching.map((c) => c.host)).size > 1) {
  console.error(
    'More than one connection string could be the right one:\n'
    + matching.map((c) => `  ${c.key} -> ${c.host}`).join('\n')
    + '\n\nSay which: DATABASE_URL=... npm run operator:link -- you@example.com ' + origin,
  );
  process.exit(1);
}

const chosen = matching[0];
process.env.DATABASE_URL = chosen.value;

try {
  const u = new URL(chosen.value);
  console.error(`Writing to ${u.hostname}${u.pathname} as ${u.username || '(no user)'}`
    + ` (from ${chosen.key}), for a link to ${origin}.`);
} catch {
  console.error(`Writing to the database in ${chosen.key}, for a link to ${origin}.`);
}

const require = createRequire(import.meta.url);
const tsx = require.resolve('tsx/cli');

const token = randomBytes(32).toString('base64url');
const tokenHash = createHash('sha256').update(token).digest('hex');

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
