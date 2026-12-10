/**
 * WHICH DATABASE A SCRIPT TALKS TO, AND WHETHER ANYTHING DOWNSTREAM CAN DISAGREE.
 *
 * This exists because of an incident with no error in it. `npm run db:deploy:remote --
 * https://ccn-registry.vercel.app` printed
 *
 *   Migrating aws-2-us-east-1.pooler.supabase.com:5432/postgres ...
 *   driver: postgres -> localhost:5433/ccn_registry
 *   no pending migrations
 *
 * and exited 0. Both lines were true. `chooseConnection` picked the production string and
 * set DATABASE_URL to it; the migration runner it then spawned resolves its own target
 * with core's `resolveMigrationConfig`, which prefers DIRECT_URL — and `.env` sets
 * DIRECT_URL to the Docker database on this laptop. The laptop was at 60 migrations, so
 * "no pending migrations" was a correct statement about a database nobody had asked
 * about. Production stayed four behind for another week.
 *
 * The rule is therefore not "set DATABASE_URL". It is: ONCE A CONNECTION IS CHOSEN, NO
 * OTHER CONNECTION IS VISIBLE TO THIS PROCESS OR ANY CHILD OF IT. A resolver in another
 * package cannot be enumerated from here, so the only enforceable version of that is to
 * leave it nothing else to pick.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { CANDIDATES, chooseConnection } from '../../../scripts/console-env.mjs';

const POOLED = 'postgres://u:secret@aws-2-us-east-1.pooler.supabase.com:6543/postgres';
const SESSION = 'postgres://u:secret@aws-2-us-east-1.pooler.supabase.com:5432/postgres';
const LAPTOP = 'postgres://ccn:ccn@localhost:5433/ccn_registry';

const saved = new Map<string, string | undefined>();

/** Put the process environment in a known state, remembering what to put back. */
function env(values: Record<string, string>): void {
  for (const key of CANDIDATES) {
    if (!saved.has(key)) saved.set(key, process.env[key]);
    delete process.env[key];
  }
  for (const [key, value] of Object.entries(values)) {
    if (!saved.has(key)) saved.set(key, process.env[key]);
    process.env[key] = value;
  }
}

afterEach(() => {
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  saved.clear();
});

describe('the candidate list is the thing being swept', () => {
  it('names every variable a connection can arrive in', () => {
    // Non-vacuity. A test that clears an empty list passes and proves nothing, and the
    // five names below are the ones Vercel and Supabase actually inject.
    expect(CANDIDATES.length).toBeGreaterThanOrEqual(5);
    for (const key of ['DATABASE_URL', 'POSTGRES_URL', 'POSTGRES_URL_NON_POOLING',
      'DATABASE_URL_UNPOOLED', 'DIRECT_URL']) {
      expect(CANDIDATES).toContain(key);
    }
  });
});

describe('choosing leaves nothing else to choose from', () => {
  it('clears every other candidate, so a child cannot resolve a different database', () => {
    // The incident, exactly: a remote destination with the laptop sitting in DIRECT_URL.
    env({ POSTGRES_URL: POOLED, POSTGRES_URL_NON_POOLING: SESSION, DIRECT_URL: LAPTOP });
    const chosen = chooseConnection(false, 'the deployed database', { forDdl: true });
    expect(chosen.ok).toBe(true);
    expect(process.env.DIRECT_URL).not.toBe(LAPTOP);
    for (const key of CANDIDATES) {
      const value = process.env[key];
      if (value === undefined) continue;
      expect(value).toBe(chosen.value);
    }
  });

  it('clears them for a local destination too', () => {
    env({ DATABASE_URL: LAPTOP, POSTGRES_URL: POOLED, POSTGRES_URL_NON_POOLING: SESSION });
    const chosen = chooseConnection(true, 'a database on this machine');
    expect(chosen.ok).toBe(true);
    expect(chosen.value).toBe(LAPTOP);
    for (const key of CANDIDATES) {
      const value = process.env[key];
      if (value === undefined) continue;
      expect(value).toBe(LAPTOP);
    }
  });

  it('does not leave a remote string behind when the local one was chosen', () => {
    env({ DATABASE_URL: LAPTOP, POSTGRES_URL: POOLED });
    chooseConnection(true, 'a database on this machine');
    expect(Object.values(process.env)).not.toContain(POOLED);
  });
});

describe('DDL does not go through a transaction pooler', () => {
  it('prefers the 5432 string over the 6543 one on the same host', () => {
    env({ POSTGRES_URL: POOLED, POSTGRES_URL_NON_POOLING: SESSION });
    const chosen = chooseConnection(false, 'the deployed database', { forDdl: true });
    expect(chosen.value).toBe(SESSION);
    expect(chosen.key).toBe('POSTGRES_URL_NON_POOLING');
  });

  it('leaves the documented precedence alone when no pooler is in the list', () => {
    // A stable sort, so this is the control: two non-pooled strings keep CANDIDATES order.
    // Same host, or the "more than one host could be meant" refusal fires first and
    // this would be testing that rule instead of the sort.
    const other = 'postgres://u:secret@aws-2-us-east-1.pooler.supabase.com:5432/other';
    env({ POSTGRES_URL: other, POSTGRES_URL_NON_POOLING: SESSION });
    expect(chooseConnection(false, 'the deployed database', { forDdl: true }).key)
      .toBe('POSTGRES_URL');
  });

  it('names the chosen string DIRECT_URL, which is what core asks the deployer for', () => {
    // core's resolveMigrationConfig refuses a bare *.pooler.* host under DATABASE_URL
    // whatever its port — a hostname cannot prove it is the session pooler — and tells
    // the deployer to set DIRECT_URL. This run is that deployer.
    env({ POSTGRES_URL: POOLED, POSTGRES_URL_NON_POOLING: SESSION });
    chooseConnection(false, 'the deployed database', { forDdl: true });
    expect(process.env.DIRECT_URL).toBe(SESSION);
  });

  it('does NOT name a transaction pooler DIRECT_URL, so core still refuses it', () => {
    // The one case where routing around core's guard would half-apply a migration.
    env({ POSTGRES_URL: POOLED });
    const chosen = chooseConnection(false, 'the deployed database', { forDdl: true });
    expect(chosen.value).toBe(POOLED);
    expect(process.env.DIRECT_URL).toBeUndefined();
  });

  it('does not reorder anything when the caller is not applying DDL', () => {
    env({ POSTGRES_URL: POOLED, POSTGRES_URL_NON_POOLING: SESSION });
    expect(chooseConnection(false, 'the deployed database').key).toBe('POSTGRES_URL');
    expect(process.env.DIRECT_URL).toBeUndefined();
  });
});

describe('the scripts that read a variable after choosing', () => {
  /*
   * THE OTHER SIDE OF THE DELETE LOOP, which bit the moment it shipped.
   *
   * Clearing every candidate is what stops a child process resolving a different
   * database. It also means any script that reads one of those variables AFTER calling
   * `chooseConnection` reads `undefined` — and `mint-console-password.mjs` did exactly
   * that, exiting with "POSTGRES_URL_NON_POOLING is not set" on a machine where it was
   * set. That is the script which gives `ccn_console` its login, so the documented step
   * for standing up or rotating console access failed with a message that was false.
   *
   * A source assertion, because what is being checked is ORDER: the capture has to come
   * before the call, and no amount of running the script on a laptop that happens to be
   * configured one way proves that.
   */
  const SCRIPTS = ['mint-console-password.mjs', 'operator-link.mjs', 'operator-who.mjs',
    'operator-sessions.mjs', 'operator-revoke.mjs', 'db-deploy.mjs'];

  it('reads no cleared variable after the choice is made', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const root = join(import.meta.dirname, '..', '..', '..', 'scripts');

    const offenders: string[] = [];
    for (const name of SCRIPTS) {
      const src = readFileSync(join(root, name), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
      const call = src.indexOf('chooseConnection(');
      if (call < 0) continue;
      const after = src.slice(call);
      for (const key of CANDIDATES) {
        // DATABASE_URL is the one `chooseConnection` SETS, so reading it afterwards is
        // correct and is how the spawned children find the chosen database.
        if (key === 'DATABASE_URL') continue;
        if (after.includes(`process.env.${key}`)) offenders.push(`${name} -> ${key}`);
      }
    }

    expect(
      offenders,
      'a script reads a connection variable after chooseConnection has cleared it, so '
      + 'it will see undefined on a correctly configured machine. Capture the value '
      + 'before the call.',
    ).toEqual([]);
  });

  it('is looking at scripts that exist and do call it', async () => {
    // Non-vacuity: a wrong path would make the sweep above pass over nothing.
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const root = join(import.meta.dirname, '..', '..', '..', 'scripts');
    const calling = SCRIPTS.filter(
      (n) => readFileSync(join(root, n), 'utf8').includes('chooseConnection('));
    expect(calling.length, 'no script calls chooseConnection, so the sweep proves nothing')
      .toBeGreaterThanOrEqual(5);
  });
});

describe('locality still decides, and a mismatch is refused rather than guessed', () => {
  it('refuses when every string points the other way', () => {
    env({ DATABASE_URL: LAPTOP });
    const chosen = chooseConnection(false, 'the deployed database', { forDdl: true });
    expect(chosen.ok).toBe(false);
    expect(chosen.message).toMatch(/points the other way/);
  });

  it('refuses when two different remote hosts could be meant', () => {
    env({ POSTGRES_URL: SESSION, DIRECT_URL: 'postgres://u:p@other.example.com:5432/ccn' });
    const chosen = chooseConnection(false, 'the deployed database', { forDdl: true });
    expect(chosen.ok).toBe(false);
    expect(chosen.message).toMatch(/More than one/);
  });

  it('never puts a password in what it refuses with', () => {
    env({ DATABASE_URL: LAPTOP, POSTGRES_URL: SESSION });
    const remote = chooseConnection(false, 'x', { forDdl: true });
    const local = chooseConnection(true, 'x');
    for (const outcome of [remote, local]) {
      expect(JSON.stringify(outcome.message ?? '')).not.toContain('secret');
      expect(JSON.stringify(outcome.message ?? '')).not.toContain('ccn:ccn');
    }
  });
});
