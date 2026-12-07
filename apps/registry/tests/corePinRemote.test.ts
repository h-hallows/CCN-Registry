/**
 * The pin check that needs the network, asserted without one.
 *
 * WHAT IT IS FOR. `corePin.test.ts` and the CI step beside it compare three things
 * `npm install` makes consistent by construction — the spec, the lockfile's resolved
 * commit, and the version on disk. A pin left at an old release agrees with itself
 * forever, so none of them can see a stale pin.
 *
 * That cost something real. On 6 December 2026 this console was pinned at core v0.19.0
 * while the production database had already applied v0.20.0's migration 0047 — the
 * § 1812.533(b)(4) complaint-contacts gate on activating a nursing case. The suite was
 * therefore proving the console's behaviour against a schema the console does not run
 * on, and it was green; three fixtures in `tests/referral.test.ts` could not have passed
 * against the real schema. Every check compared the pin with itself.
 *
 * HOW THIS IS TESTED WITHOUT A NETWORK. `git ls-remote` works against a path as happily
 * as against a URL, so each case below builds a real repository with known tags and
 * points the script at it through `CORE_REMOTE`. The assertions are on EXIT CODES,
 * because that is the whole contract: fail when the tree is not the release it claims to
 * be, warn and pass when it is merely behind.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

const REPO = new URL('../../../', import.meta.url).pathname;
const SCRIPT = join(REPO, 'scripts/check-core-pin.mjs');

let remote: string;
/** tag -> commit, as the fake remote resolves them. */
const sha: Record<string, string> = {};

beforeAll(() => {
  remote = mkdtempSync(join(tmpdir(), 'core-remote-'));
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', remote, ...args], { encoding: 'utf8' }).trim();
  git('init', '--quiet');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'Pin Test');
  for (const tag of ['v0.19.0', 'v0.20.0']) {
    writeFileSync(join(remote, 'release.txt'), tag);
    git('add', '.');
    git('commit', '--quiet', '-m', tag);
    git('tag', tag);
    sha[tag] = git('rev-parse', tag);
  }
});

/** A package.json and a lockfile saying what we want them to say. */
function fixture(pin: string, commit: string): { pkg: string; lock: string } {
  const dir = mkdtempSync(join(tmpdir(), 'core-pin-'));
  const pkg = join(dir, 'package.json');
  const lock = join(dir, 'package-lock.json');
  writeFileSync(pkg, JSON.stringify({
    dependencies: { '@h-hallows/core': `github:h-hallows/CCN-core#${pin}` },
  }));
  writeFileSync(lock, JSON.stringify({
    packages: {
      'node_modules/@h-hallows/core': {
        resolved: `git+ssh://git@github.com/h-hallows/CCN-core.git#${commit}`,
      },
    },
  }));
  return { pkg, lock };
}

function run(pin: string, commit: string): { code: number; out: string } {
  const { pkg, lock } = fixture(pin, commit);
  try {
    const out = execFileSync('node', [SCRIPT, pkg, lock], {
      encoding: 'utf8', env: { ...process.env, CORE_REMOTE: remote, CI: '' },
    });
    return { code: 0, out };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return { code: e.status ?? 1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  }
}

describe('the remote pin check', () => {
  it('passes, quietly, when the pin is the newest release', () => {
    const { code, out } = run('v0.20.0', sha['v0.20.0']!);
    expect(code).toBe(0);
    expect(out).toMatch(/is the latest release/);
    expect(out).not.toMatch(/::warning/);
  });

  it('warns and passes when the pin is behind', () => {
    /*
     * Behind is a DECISION. Failing on it would turn every core release into a red run
     * in two repositories until somebody rushed a bump, and a bump rushed to clear CI
     * is how a migration lands in a deployment nobody meant to migrate.
     */
    const { code, out } = run('v0.19.0', sha['v0.19.0']!);
    expect(code).toBe(0);
    expect(out).toMatch(/::warning title=Core pin::/);
    expect(out).toMatch(/1 newer release exists, latest v0\.20\.0/);
  });

  it('fails when the lockfile resolved a different commit than the tag', () => {
    /*
     * The case the three local checks cannot see at all: the spec says v0.19.0, the
     * version on disk says 0.19.0, and the tree is some other commit — a hand-edited
     * `resolved`, a cached git ref, or a tag moved after it was published.
     */
    const { code, out } = run('v0.19.0', sha['v0.20.0']!);
    expect(code).toBe(1);
    expect(out).toMatch(/is not that release/);
  });

  it('fails when the pinned tag does not exist at all', () => {
    const { code, out } = run('v9.9.9', sha['v0.20.0']!);
    expect(code).toBe(1);
    expect(out).toMatch(/no such tag/);
  });

  it('fails when the pin is not a version tag', () => {
    const { code, out } = run('main', sha['v0.20.0']!);
    expect(code).toBe(1);
    expect(out).toMatch(/does not pin core to a version tag/);
  });
});

describe('the check is wired into CI', () => {
  it('runs in the workflow, before the lint and the typecheck', () => {
    /*
     * A script nothing calls is the shape of defect this whole file is about: the
     * § 1812.533(c) recorder had a green CI job for weeks and could not write a row.
     * So the assertion is on the workflow text, and on the ORDER — the pin has to be
     * checked before the typecheck, or the run reports missing exports instead of a
     * stale pin, which is what happened for a fortnight.
     */
    const yml = readFileSync(join(REPO, '.github/workflows/ci.yml'), 'utf8');
    expect(yml).toContain('node scripts/check-core-pin.mjs');
    // The STEP, not the word: the comment at the top of the workflow tells the story of
    // the fortnight of red runs and names the typecheck in prose.
    expect(yml.indexOf('check-core-pin.mjs'))
      .toBeLessThan(yml.indexOf('- name: Typecheck'));
  });
});
