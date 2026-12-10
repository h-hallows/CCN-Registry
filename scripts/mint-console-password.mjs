/**
 * Give `ccn_console` a password, and prove the connection it produces is the constrained
 * one — then write that connection string to a file the deployment environment is
 * configured from.
 *
 * WHY THIS IS A SCRIPT AND NOT A MIGRATION. Core migration 0045 grants the role LOGIN,
 * because an environment that applied the migrations and an environment somebody altered
 * by hand should be the same environment. The password cannot follow it there: a
 * migration is a committed file, and a committed credential is a published credential.
 * So the schema states the posture and this states the secret, once, into a file.
 *
 * WHAT IT PROVES BEFORE IT WRITES ANYTHING. Pointing `DATABASE_URL` at a role is only
 * worth doing if that role is actually narrower, and "narrower" has to mean something
 * checkable. So the new credential opens a real connection and, exactly as the
 * application does, SETS THE CLAIM ITSELF — `request.jwt.claims` does not arrive with a
 * connection on this host, because Supabase's pooler drops the libpq startup options core
 * sets it with (core INVARIANTS.md I16 has the measurements). Then:
 *
 *   - `current_user` is `ccn_console` and `rolbypassrls` on it is false;
 *   - under the claim, `households`, `_migrations`, `users` and `auth_tokens` all read —
 *     the first is every screen, the second is `/api/health`, the last two are sign-in;
 *   - with NO claim, `households` reads ZERO rows. That is the assertion the exercise is
 *     for: the policies decide, rather than the connection being exempt from them;
 *   - `DELETE FROM disclosures WHERE false` is REFUSED, by GRANT, before any trigger;
 *   - `DELETE FROM sessions WHERE false` is ALLOWED, because sign-out and revoking portal
 *     access both need it and it is the one table this role may delete from.
 *
 * The delete probe is `WHERE false` and the write probe runs inside a transaction that
 * rolls back, so this reads a live database and changes one thing in it: the password.
 *
 *   node scripts/mint-console-password.mjs --out /path/to/file
 *   node scripts/mint-console-password.mjs --out /path/to/file --print-shape
 *
 * `--out` is required: nothing goes to stdout but the shape of what was written
 * (user@host:port/db), so a terminal scrollback, a CI log and this process's output
 * never hold the secret.
 */
import { randomBytes } from 'node:crypto';
import { writeFileSync, chmodSync } from 'node:fs';
import { createRequire } from 'node:module';
import { chooseConnection, describeConnection, loadEnvironment, useSupabaseRootCa } from './console-env.mjs';

const require = createRequire(import.meta.url);
const pg = require('pg');

const args = process.argv.slice(2);
const outAt = args.indexOf('--out');
const out = outAt === -1 ? null : args[outAt + 1];
if (!out) {
  console.error('Usage: node scripts/mint-console-password.mjs --out <file>\n\n'
    + 'The connection string holds a password, so it is written to a file rather than\n'
    + 'printed. Put the file somewhere outside the repository.');
  process.exit(1);
}

loadEnvironment(false);
useSupabaseRootCa();

/*
 * TAKEN BEFORE `chooseConnection`, AND THAT ORDER IS THE WHOLE POINT.
 *
 * `chooseConnection` deletes every candidate variable from the environment once it has
 * picked one — the rule that stops a child process resolving a different database, which
 * exists because `db:deploy:remote` once announced production and migrated this laptop.
 * This script read `POSTGRES_URL_NON_POOLING` AFTER that call, so it exited with
 * "POSTGRES_URL_NON_POOLING is not set" on a machine where it was set, and the obvious
 * response — setting a variable that is already set — did not help.
 *
 * It needs this one specifically rather than whatever was chosen: `ALTER ROLE` is not a
 * statement a transaction pooler will carry, so the session connection on 5432 is the
 * requirement and not a preference.
 */
const owner = process.env.POSTGRES_URL_NON_POOLING;
const pooled = process.env.POSTGRES_URL;

const chosen = chooseConnection(false, 'the deployed database');
if (!chosen.ok) { console.error(chosen.message); process.exit(1); }

/** The role change needs the session connection: a transaction pooler is not it. */
if (!owner) {
  console.error('POSTGRES_URL_NON_POOLING is not set. ALTER ROLE needs the session\n'
    + 'connection on port 5432, not the transaction pooler on 6543.');
  process.exit(1);
}
const ownerUrl = new URL(owner);
if (ownerUrl.port === '6543') {
  console.error('POSTGRES_URL_NON_POOLING points at the transaction pooler (6543).');
  process.exit(1);
}

const shape = (u) => `${u.username}@${u.hostname}:${u.port || '5432'}${u.pathname}`;

/**
 * Supabase's pooler authenticates `role.project-ref`, so the tenant suffix has to be
 * carried over from the existing username rather than assumed. On the direct host the
 * username is the bare role name and there is no suffix to carry.
 */
function asConsole(base, password) {
  const u = new URL(base);
  const [, ...suffix] = decodeURIComponent(u.username).split('.');
  u.username = encodeURIComponent(['ccn_console', ...suffix].join('.'));
  u.password = encodeURIComponent(password);
  return u;
}

const password = randomBytes(32).toString('base64url');

const admin = new pg.Client({ connectionString: owner });
await admin.connect();
console.error(`Connected to ${describeConnection(chosen)} to set the password.`);
await admin.query(`ALTER ROLE ccn_console WITH LOGIN PASSWORD '${password.replace(/'/g, "''")}'`);
const [{ rolcanlogin, rolbypassrls }] = (await admin.query(
  `SELECT rolcanlogin, rolbypassrls FROM pg_roles WHERE rolname = 'ccn_console'`)).rows;
await admin.end();
if (!rolcanlogin || rolbypassrls) {
  console.error(`ccn_console is canlogin=${rolcanlogin} bypassrls=${rolbypassrls}. Refusing.`);
  process.exit(1);
}

/** Every candidate the application could be pointed at, pooled one first. */
const candidates = [
  // The captured values, for the same reason the capture exists: by this point
  // `chooseConnection` has cleared the environment, and a diagnostic table that
  // reports every variable as absent is worse than no table.
  ['POSTGRES_URL', pooled],
  ['POSTGRES_URL_NON_POOLING', owner],
].filter(([, v]) => v);

const working = [];
const CLAIM = `SELECT set_config('request.jwt.claims', '{"ccn_role":"operator"}', false)`;
for (const [key, base] of candidates) {
  const url = asConsole(base, password);
  const client = new pg.Client({ connectionString: url.toString() });
  const checks = [];
  const probe = async (what, run) => {
    try { checks.push([what, await run()]); }
    catch (e) { checks.push([`${what} — ${e.message}`, false]); }
  };
  try {
    await client.connect();

    const who = (await client.query(
      `SELECT current_user AS who, r.rolbypassrls
         FROM pg_roles r WHERE r.rolname = current_user`)).rows[0];
    checks.push(['connects as ccn_console', who.who === 'ccn_console']);
    checks.push(['rolbypassrls is false', who.rolbypassrls === false]);

    // Claimless first, while the session has asserted nothing. This is the one that
    // proves the role is constrained rather than merely differently named.
    await probe('reads NOTHING without a claim, so the policies decide', async () => {
      const n = (await client.query(`SELECT count(*)::int AS n FROM households`)).rows[0].n;
      return n === 0;
    });

    await client.query(CLAIM);

    for (const [table, why] of [
      ['households', 'every screen'],
      ['_migrations', '/api/health'],
      ['users', 'sign-in'],
      ['auth_tokens', 'the token exchange'],
    ]) {
      await probe(`reads ${table} under the claim (${why})`, async () => {
        const n = (await client.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;
        return n > 0;
      });
    }

    await probe('refuses DELETE on a compliance table', async () => {
      try { await client.query(`DELETE FROM disclosures WHERE false`); return false; }
      catch (e) { return /permission denied/i.test(e.message); }
    });

    await probe('may DELETE a session, which sign-out needs', async () => {
      await client.query(`DELETE FROM sessions WHERE false`);
      return true;
    });

    await probe('may UPDATE, which the console does', async () => {
      await client.query('BEGIN');
      await client.query(`UPDATE households SET physician_name = physician_name WHERE false`);
      await client.query('ROLLBACK');
      return true;
    });

    await client.end();
  } catch (e) {
    checks.push([`connects at all — ${e.message}`, false]);
    try { await client.end(); } catch { /* already closed */ }
  }

  console.error(`\n${key} as ccn_console  ->  ${shape(url)}`);
  for (const [what, ok] of checks) console.error(`  ${ok ? 'PASS' : 'FAIL'}  ${what}`);
  if (checks.length > 8 && checks.every(([, ok]) => ok)) working.push([key, url]);
}

if (working.length === 0) {
  console.error('\nNo candidate connection worked as ccn_console. The password is set on\n'
    + 'the role, so nothing is broken — but do not change DATABASE_URL.');
  process.exit(1);
}

const [key, url] = working[0];
writeFileSync(out, `${url.toString()}\n`, { mode: 0o600 });
chmodSync(out, 0o600);
console.error(`\nWrote the ${key}-shaped connection string to ${out} (mode 600).`);
console.error(`That file is the value for DATABASE_URL. Its shape: ${shape(url)}`);
console.error('Leave DIRECT_URL / POSTGRES_URL_NON_POOLING as the owner: migrations are\n'
  + 'DDL and this role cannot run them, which is the point of it.');
