#!/usr/bin/env node
/**
 * Who can sign in to this console, and is there a live way in outstanding?
 *
 * WHY THIS EXISTS. `operator-link.mjs` writes two rows — a `users` row with role
 * 'operator' and an `auth_tokens` row good for twelve hours — and nothing anywhere
 * listed them back. `consumeMagicLink` does not consult `OPERATOR_EMAILS`, so a token
 * row IS the authorisation once it exists: removing an address from the deployment's
 * `OPERATOR_EMAILS` stops the login form and does nothing about a link already minted.
 *
 * It was written after a refactor deleted the address check in `operator-link.mjs` and
 * the next run reached the production database. The question "did that write anything,
 * and is it still live?" had no answer short of opening a SQL client, which is how a
 * stray operator account stays stray.
 *
 * READ-ONLY. It runs no UPDATE and no DELETE. Disabling an account is a decision with a
 * person behind it, and `--disable` would make this the tool that both finds and acts,
 * which is the shape that gets run without reading the output.
 *
 *   npm run operator:who                          # a console on this machine
 *   npm run operator:who -- https://console.url   # the deployment
 *
 * No token value is ever printed: only the hash is stored, so there is nothing to print.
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

const permitted = (process.env.OPERATOR_EMAILS ?? '')
  .split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);

const require = createRequire(import.meta.url);
const tsx = require.resolve('tsx/cli');

/*
 * `tsx --eval` transpiles to CJS, where top-level await is an error, so the body is
 * wrapped. Same shape as operator-link.mjs, for the same reason.
 *
 * USABLE, NOT MERELY UNEXPIRED, is the distinction `live_links` draws, and it is the
 * whole point of the column. `consumeMagicLink` requires the user's `disabled_at` to be
 * NULL as well as the token to be unconsumed and in date, so a disabled account's token
 * rows sit there unexpired and cannot be used by anybody. Counting those as "live
 * sign-in links" told somebody who had just disabled an account that a way in was still
 * open — the opposite of true, on the screen they would check to confirm it was closed.
 * `unexpired_links` is reported separately, and only for a disabled account, because
 * the rows do still exist and saying so is not the same as saying they work.
 *
 * The explanation lives here rather than in the SQL because this program is a template
 * literal inside a template literal: a backtick in a comment down there closes the
 * string, and the error you get is an esbuild parse failure pointing at the comment.
 *
 * SCALAR SUBQUERIES, NOT TWO LEFT JOINS AND A GROUP BY, and this one shipped wrong.
 * Joining `auth_tokens` AND `sessions` to `users` in one query multiplies the rows: an
 * operator with three token rows and one session produces three rows, and
 * `count(s.id) FILTER (...)` then reports three live sessions. It said exactly that,
 * about somebody who had signed in once — and when a fourth token was minted the count
 * went to four, which looked like sessions appearing from nowhere and was the fan-out
 * tracking the token count.
 *
 * The lesson is the one this codebase keeps relearning in other forms: an aggregate
 * over a join of two independent one-to-many relations is not counting what it says it
 * is counting, and it is wrong in the direction of alarming. `operator:sessions` lists
 * the rows one per line, which is how this was caught.
 */
const program = `
(async () => {
  const { getDb } = await import('@h-hallows/core/db');
  const { query } = await getDb();

  const rows = await query(
    \`SELECT u.email,
            u.role::text              AS role,
            u.created_at::date::text  AS created_on,
            u.disabled_at::date::text AS disabled_on,
            -- usable, not merely unexpired; see the note above this program
            (SELECT count(*)::int FROM auth_tokens t
              WHERE t.user_id = u.id AND t.consumed_at IS NULL
                AND t.expires_at > now() AND u.disabled_at IS NULL) AS live_links,
            (SELECT count(*)::int FROM auth_tokens t
              WHERE t.user_id = u.id AND t.consumed_at IS NULL
                AND t.expires_at > now())                           AS unexpired_links,
            (SELECT max(t.expires_at)::text FROM auth_tokens t
              WHERE t.user_id = u.id AND t.consumed_at IS NULL
                AND t.expires_at > now())                           AS newest_link_expires,
            (SELECT count(*)::int FROM sessions s
              WHERE s.user_id = u.id AND s.expires_at > now()
                AND u.disabled_at IS NULL)                          AS live_sessions
       FROM users u
      WHERE u.role = 'operator'
      ORDER BY u.created_at\`,
  );
  console.log(JSON.stringify(rows));
})().catch((err) => { console.error(err?.message ?? err); process.exit(1); });
`;

const result = spawnSync(process.execPath, [tsx, '--eval', program], {
  encoding: 'utf8',
  env: process.env,
  stdio: ['ignore', 'pipe', 'inherit'],
});

if (result.status !== 0) process.exit(result.status ?? 1);

let rows;
try {
  rows = JSON.parse((result.stdout ?? '').trim().split('\n').pop() ?? '[]');
} catch {
  console.error('Could not read the result.');
  process.exit(1);
}

if (rows.length === 0) {
  console.log('No operator accounts at all. Nobody can sign in to this console.');
  process.exit(0);
}

console.log('Operator accounts:\n');
for (const r of rows) {
  const flags = [];
  if (r.disabled_on) {
    flags.push(`DISABLED ${r.disabled_on} — cannot sign in, by link or session`);
    if (r.unexpired_links > 0) {
      flags.push(`${r.unexpired_links} unexpired token row(s), unusable while disabled`
        + ` (newest would have expired ${r.newest_link_expires})`);
    }
  } else {
    if (r.live_links > 0) {
      flags.push(`${r.live_links} live sign-in link${r.live_links === 1 ? '' : 's'}`
        + ` (newest expires ${r.newest_link_expires})`);
    }
    if (r.live_sessions > 0) flags.push(`${r.live_sessions} live session(s)`);
  }

  /*
   * The comparison that matters, and the reason this script prints OPERATOR_EMAILS
   * membership at all: an account not on that list cannot use the login FORM and can
   * still use a link that was minted for it. "Not expected" plus a live link is the
   * exact state a stray run leaves behind.
   */
  if (permitted.length > 0 && !permitted.includes(String(r.email).toLowerCase())) {
    flags.push('NOT IN OPERATOR_EMAILS HERE');
  }

  console.log(`  ${r.email}  created ${r.created_on}`
    + (flags.length > 0 ? `\n      ${flags.join('\n      ')}` : '\n      —'));
}

if (permitted.length === 0) {
  console.log('\nOPERATOR_EMAILS is not set here, so nothing above is compared against'
    + ' it. Set it to the deployment\'s value to see which accounts are unexpected.');
} else {
  console.log(`\nOPERATOR_EMAILS here lists ${permitted.length} address`
    + `${permitted.length === 1 ? '' : 'es'}. An account not on it cannot use the login`
    + ' form — and a link already minted for it still works until it expires or the'
    + ' account is disabled.');
}
