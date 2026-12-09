/**
 * The environment the deployment has, assembled on a laptop. One copy, two scripts.
 *
 * WHY THIS EXISTS. `npm run operator:link` is the documented way into the console while
 * `MAIL_FROM` waits on a verified domain, and against the Supabase database that exists
 * it could not work three ways at once: the scripts read `process.env` and nothing loads
 * an env file for them; the deployed connection string is in `.env.supabase` under
 * `POSTGRES_URL` while `.env` has `DATABASE_URL` pointing at Docker; and the Supabase
 * pooler is signed by its own root CA, so `pg` fails with SELF_SIGNED_CERT_IN_CHAIN
 * unless Node is pointed at `supabase-root-ca.crt`.
 *
 * It is a module rather than a block in one script because a second script now needs the
 * same resolution, and a second copy of the CRLF fix below is a bug waiting to be found
 * separately. It holds no credential logic: `operator-link.mjs` keeps every check about
 * who may be issued a link, because that is the authorisation and it belongs where it is
 * read.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Hosts that mean "a console running on this machine". */
export const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/;

/**
 * Read one env file into `process.env`, never overriding what is already set.
 */
export function loadEnvFile(name) {
  const path = join(REPO, name);
  if (!existsSync(path)) return;
  /*
   * `/\r?\n/`, and the carriage return is not a tidiness point. In JavaScript `\r` is a
   * line terminator, so `.` does not match it and `(.*)$` on a CRLF line fails
   * outright — the regex finds no key at all rather than a key with a stray character.
   * `.env.supabase` came out of Vercel with CRLF endings, so the file loaded silently
   * as nothing, and the caller went on to the Docker connection in `.env` as though the
   * deployed one had never been offered.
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

/**
 * Load the env files, in the order the destination implies — unless the caller already
 * named a connection.
 *
 * AN EXPLICIT CONNECTION MEANS THE ENVIRONMENT IS COMPLETE, so the files are not read.
 * Not a nicety: the files do not only fill gaps, they ADD CANDIDATES, and the choice
 * below is made among whatever candidates exist. `DATABASE_URL=<local> … --
 * https://ccn-registry.vercel.app` would otherwise find the production string in
 * `.env.supabase`, match it to the remote destination and write there — the caller
 * naming one database and the script using another.
 */
export function loadEnvironment(destinationIsLocal) {
  if (process.env.DATABASE_URL || process.env.POSTGRES_URL) return;
  if (destinationIsLocal) {
    loadEnvFile('.env.local');
    loadEnvFile('.env');
    loadEnvFile('.env.supabase');
  } else {
    loadEnvFile('.env.supabase');
    loadEnvFile('.env.local');
    loadEnvFile('.env');
  }
}

/**
 * Point Node at the Supabase root CA, if nothing else has.
 *
 * MUST BE CALLED BEFORE THE CHILD IS SPAWNED, and that is the whole reason it works at
 * all: Node reads NODE_EXTRA_CA_CERTS once, at startup, so assigning it here changes
 * nothing about the current process. The child inherits this environment and reads it at
 * its own startup, which is where the connection is made.
 *
 * The certificate is a public trust anchor, not a secret, and it keeps verification ON.
 * The alternative going around is `sslmode=no-verify`, and a registry holding household
 * health records is the wrong place to stop checking who you are talking to.
 */
export function useSupabaseRootCa() {
  const ca = join(REPO, 'supabase-root-ca.crt');
  if (!process.env.NODE_EXTRA_CA_CERTS && existsSync(ca)) {
    process.env.NODE_EXTRA_CA_CERTS = ca;
  }
}

/**
 * Every environment variable this module will read a connection string out of, in
 * precedence order. EXPORTED because `tests/connectionChoice.test.ts` sweeps it: the
 * rule being tested is "choosing clears every other candidate", and a rule about *every*
 * candidate cannot be tested against a list the test keeps its own copy of. Add a name
 * here and the test covers it without being edited.
 */
export const CANDIDATES = ['DATABASE_URL', 'POSTGRES_URL', 'POSTGRES_URL_NON_POOLING',
  'DATABASE_URL_UNPOOLED', 'DIRECT_URL'];

/**
 * The port Supabase serves its TRANSACTION pooler on. DDL fails through it — not
 * loudly and not always, which is the problem: `CREATE TRIGGER` is rejected outright,
 * while a plain `CREATE TABLE` goes through, so a migration run can get halfway and
 * stop. 5432 is the session pooler and the direct connection, where DDL is fine.
 *
 * SO THE RULE IS ABOUT THE STATEMENT, NOT THE SCRIPT: anything applying DDL asks for
 * `{ forDdl: true }` and gets a non-transaction-pooler connection if one is set, rather
 * than every caller remembering which env var Vercel happens to have called it. The
 * pooled string is still accepted when it is the only one there — a refusal would be
 * worse than an error message that says exactly what to set.
 */
const TRANSACTION_POOLER_PORT = '6543';

/**
 * Choose the connection whose locality matches where the result is going, and say which
 * — by host and database name, never with the credentials in it.
 *
 * Returns `{ ok: true, value, key, host }`, or `{ ok: false, message }` for the caller
 * to print and exit on. It does not exit itself: a script that mints a credential should
 * own its own control flow.
 */
export function chooseConnection(destinationIsLocal, destinationLabel, { forDdl = false } = {}) {
  const found = [];
  for (const key of CANDIDATES) {
    const value = process.env[key];
    if (!value) continue;
    if (found.some((c) => c.value === value)) continue;
    let host = null;
    let pooled = false;
    try {
      const u = new URL(value);
      host = u.hostname;
      pooled = u.port === TRANSACTION_POOLER_PORT;
    } catch { /* reported as unparseable */ }
    found.push({ key, value, host, pooled, local: host ? LOCAL.test(host) : null });
  }

  /*
   * A STABLE sort, so this reorders nothing when no transaction pooler is in the list:
   * the documented precedence above survives, and the only change is that a 6543 string
   * loses to one that is not. Done before the locality filter so the chosen candidate is
   * the best of the matching ones, not the first one that happened to match.
   */
  if (forDdl) found.sort((a, b) => Number(a.pooled) - Number(b.pooled));

  if (found.length === 0) {
    return {
      ok: false,
      message: 'No connection string. None of ' + CANDIDATES.join(', ') + ' is set, and\n'
        + 'neither .env nor .env.supabase supplied one. This reads the database the\n'
        + 'console reads, so it has to be that same database.',
    };
  }

  const matching = found.filter((c) => c.local === destinationIsLocal);
  if (matching.length === 0) {
    return {
      ok: false,
      message: `This is about ${destinationLabel}, and every connection string here\n`
        + 'points the other way:\n'
        + found.map((c) => `  ${c.key} -> ${c.host ?? '(unparseable)'}`).join('\n')
        + '\n\nSet the matching one for this run:\n'
        + '  DATABASE_URL=... npm run <script> -- ...',
    };
  }
  if (matching.length > 1 && new Set(matching.map((c) => c.host)).size > 1) {
    return {
      ok: false,
      message: 'More than one connection string could be the right one:\n'
        + matching.map((c) => `  ${c.key} -> ${c.host}`).join('\n')
        + '\n\nSay which: DATABASE_URL=... npm run <script> -- ...',
    };
  }

  const chosen = matching[0];

  /*
   * THE CHOSEN CONNECTION IS NOW THE ONLY CONNECTION THIS PROCESS CAN SEE, and that is
   * the whole point of the delete loop rather than a tidiness measure.
   *
   * Setting `DATABASE_URL` alone was not enough and failed silently in the worst
   * available way. `db:deploy:remote` spawns core's migration runner as a child, which
   * inherits this environment and resolves its own target with `resolveMigrationConfig`
   * — and that prefers DIRECT_URL over DATABASE_URL, correctly, because migrations must
   * not go through a pooler. `.env` sets DIRECT_URL to the Docker database on this
   * laptop. So the run chose production here, announced production here, and then
   * migrated localhost:5433 and printed "no pending migrations", which is true of the
   * local database and says nothing whatever about the one named on the line above.
   *
   * A choice made in this module has to be a choice for every resolver downstream of it,
   * including ones in another package that this file does not import and cannot see. The
   * only way to say that is to leave them nothing else to choose from.
   */
  for (const key of CANDIDATES) delete process.env[key];
  process.env.DATABASE_URL = chosen.value;

  /*
   * For DDL, also name it DIRECT_URL — which is not a second guess at the same thing but
   * the explicit statement core asks for. `resolveMigrationConfig` refuses a bare
   * `*.pooler.supabase.com` under DATABASE_URL whatever its port, because a hostname
   * cannot prove it is the session pooler, and it tells the deployer to set DIRECT_URL
   * instead. `forDdl` has already preferred a non-6543 string, so this run is that
   * deployer, saying so once in the place core reads.
   *
   * NOT when the chosen string IS a transaction pooler: then core's refusal is right and
   * this must not route around it. A migration that dies partway through 0001 is a worse
   * outcome than a script that stops with an error naming the variable to set.
   */
  if (forDdl && !chosen.pooled) process.env.DIRECT_URL = chosen.value;

  return { ok: true, ...chosen };
}

/** What to print about a chosen connection. Host and database only, never the secret. */
export function describeConnection(chosen) {
  try {
    const u = new URL(chosen.value);
    const port = u.port ? `:${u.port}` : '';
    return `${u.hostname}${port}${u.pathname} as ${u.username || '(no user)'} (from ${chosen.key})`;
  } catch {
    return `the database in ${chosen.key}`;
  }
}
