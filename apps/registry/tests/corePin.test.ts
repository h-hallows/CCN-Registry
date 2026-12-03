/**
 * The core this suite is running against must be the core the pin names.
 *
 * WHY THIS EXISTS. `package.json` pinned `github:h-hallows/CCN-core#v0.8.0` and
 * `node_modules/@h-hallows/core` held version 0.1.30 — the 17 November commit, nine
 * releases back. `package-lock.json` was the reason: its `resolved` field still named
 * that commit, and committed to git it said `#v0.2.0` while `package.json` had been
 * bumped to v0.8.0. A pin bump updated the spec and left the lock's resolved commit
 * alone, so the next `npm install` reinstated the old tree over a newer one, silently.
 *
 * The shape is the one this codebase keeps finding: a control that is present, correct
 * and never reached. The pin was right in the file a reader checks and wrong in the file
 * npm obeys — and `npm ci`, which is what CI and a deployment run, obeys only the lock.
 *
 * So the assertion is about the tree, not the text. Whatever npm actually installed must
 * report the version the tag names. A stale lock, a cached git ref, a hand-edited
 * `resolved` — all of them land here, because all of them end in the wrong directory on
 * disk.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/*
 * Two roots, because this is a workspace. The pin is in `apps/registry/package.json`
 * and the lockfile is one at the repository root — which is itself part of how the
 * drift went unnoticed, since the two files a reader would compare are not in the same
 * directory.
 */
const APP = new URL('..', import.meta.url);
const REPO = new URL('../../../', import.meta.url);

function json(path: string, root: URL = APP): Record<string, unknown> {
  return JSON.parse(readFileSync(new URL(path, root), 'utf8')) as Record<string, unknown>;
}

describe('the @h-hallows/core pin', () => {
  const pkg = json('package.json');
  const spec = (pkg.dependencies as Record<string, string>)['@h-hallows/core'];

  it('names a tag rather than a branch or a bare repository', () => {
    /*
     * `github:owner/repo` with no ref installs the default branch, which makes every
     * build a different build. The architecture note says a tagged git dependency, and
     * "tagged" is the half that does the work.
     */
    expect(spec, 'no @h-hallows/core dependency').toBeTruthy();
    expect(spec, `"${spec}" does not pin a version tag`)
      .toMatch(/^github:h-hallows\/CCN-core#v\d+\.\d+\.\d+$/);
  });

  it('is the version actually installed', () => {
    const want = spec!.split('#v')[1]!;
    const installed = json('node_modules/@h-hallows/core/package.json', REPO).version;
    expect(
      installed,
      `package.json pins core v${want} and node_modules holds ${installed}. The lockfile `
      + 'resolves a commit, not a tag: re-resolve it with '
      + `\`npm install "github:h-hallows/CCN-core#v${want}"\` and commit the lockfile.`,
    ).toBe(want);
  });

  it('is the same version the lockfile asks for', () => {
    // Belt and braces: the test above catches a stale tree, this one catches a lockfile
    // that will produce a stale tree on the next clean install elsewhere.
    const lock = json('package-lock.json', REPO);
    const packages = lock.packages as Record<string, { dependencies?: Record<string, string> }>;
    // The workspace's own entry, not the repository root's — the root has no core dep.
    expect(packages['apps/registry']?.dependencies?.['@h-hallows/core']).toBe(spec);
  });
});
