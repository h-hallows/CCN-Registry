/**
 * `scripts/operator-link.mjs` mints a sign-in link for the deployed console, and the
 * address check is the whole of its authorisation.
 *
 * WHY THIS FILE EXISTS. `consumeMagicLink` in `lib/auth.ts` validates a token's hash,
 * its expiry, that it has not been consumed, and that its user has role 'operator' and
 * is not disabled. It does not consult `OPERATOR_EMAILS`. The login FORM does — and a
 * minted link does not go through the form, which is the entire point of the script.
 * So the comparison in the script is the only thing between "somebody ran this with an
 * address" and "that address can sign in to production for twelve hours".
 *
 * It was deleted once, by a refactor that was rearranging how the connection string is
 * chosen and replaced a block that happened to contain it. The next run — a dry run
 * with a made-up address — got as far as opening a connection to the production
 * database before anything stopped it. Nothing downstream would have.
 *
 * These tests drive the script as a process, because that is how it is used and because
 * a source-level assertion would survive the check being moved somewhere it no longer
 * runs.
 */
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { REPO } from './paths';

const SCRIPT = join(REPO, 'scripts', 'operator-link.mjs');

/**
 * A connection string that cannot be reached, so a test that gets further than it
 * should fails to connect rather than writing anything. Port 1 is reserved and nothing
 * listens there.
 */
const NOWHERE = 'postgres://nobody:nobody@127.0.0.1:1/nothing';

function run(args: string[], env: Record<string, string>): {
  status: number; output: string;
} {
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT, ...args], {
      encoding: 'utf8',
      env: { ...process.env, DATABASE_URL: NOWHERE, ...env },
      timeout: 60_000,
    });
    return { status: 0, output: stdout };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return { status: e.status ?? 1, output: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  }
}

/** The shape of what the script prints when it has minted one. */
const LINK = /\/login\/verify\?token=/;

describe('minting an operator sign-in link', () => {
  it('refuses an address that is not in OPERATOR_EMAILS', () => {
    const { status, output } = run(
      ['intruder@example.invalid', 'http://localhost:3000'],
      { OPERATOR_EMAILS: 'real@example.com' },
    );
    expect(status, 'the script accepted an address the console would refuse')
      .not.toBe(0);
    expect(output).toMatch(/not in OPERATOR_EMAILS/);
    expect(output, 'a link was printed for an unauthorised address').not.toMatch(LINK);
  });

  it('refuses when OPERATOR_EMAILS is not set at all', () => {
    // Empty rather than absent: the loader fills an absent one from .env on a developer
    // machine, and "" is what an unset variable looks like once it has.
    const { status, output } = run(
      ['anyone@example.invalid', 'http://localhost:3000'], { OPERATOR_EMAILS: '' },
    );
    expect(status).not.toBe(0);
    expect(output).toMatch(/OPERATOR_EMAILS is not set/);
    expect(output).not.toMatch(LINK);
  });

  it('refuses to write a token to a database the link cannot be read from', () => {
    /*
     * The silent failure this guards: minting against the local Docker database and
     * clicking the link on the deployed console. The row is in the wrong database, the
     * console says the link is invalid, and that is the only symptom.
     */
    const { status, output } = run(
      ['real@example.com', 'https://console.example.invalid'],
      { OPERATOR_EMAILS: 'real@example.com', DATABASE_URL: NOWHERE },
    );
    expect(status).not.toBe(0);
    expect(output).toMatch(/points the other way|cannot read it/);
    expect(output).not.toMatch(LINK);
  });

  it('says which database it is writing to, without the credentials', () => {
    const { output } = run(
      ['real@example.com', 'http://localhost:3000'],
      { OPERATOR_EMAILS: 'real@example.com', DATABASE_URL: NOWHERE },
    );
    // THE PORT IS PART OF THE IDENTITY, not decoration. Two Supabase connection strings
    // differ only in it — 6543 is the transaction pooler and 5432 the session pooler —
    // and a line naming the host alone cannot tell a reader which one a run is using.
    expect(output).toMatch(/Writing to 127\.0\.0\.1:1\/nothing as nobody/);
    expect(output, 'the password reached the output').not.toMatch(/nobody:nobody/);
  });
});
