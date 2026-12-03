/**
 * Where the source tree is, resolved from this file rather than from the shell.
 *
 * WHY. Several tests in this directory read source files to assert a rule over them —
 * which copy of a constant exists, whether a route logs a token, whether a screen offers
 * an action it must not. They located those files with `process.cwd()` or with a bare
 * relative path, which is correct only while the suite is launched from
 * `apps/registry` and nowhere else.
 *
 * `npx vitest run` from the repository root is not that. Before `vitest.workspace.ts`
 * existed it used Vitest's defaults, skipped `tests/setup.ts`, and invented a persistent
 * `.pglite` database in the repository root; with the workspace file it runs the right
 * suite with the right setup, and five files then failed on
 * `ENOENT: no such file or directory, scandir '/Users/h/Desktop/CCN-Registry/lib'`.
 *
 * Both failures are the same shape: a test that was right by virtue of how it was
 * started. A test that reads the source tree should know where the source tree is.
 */
import { join } from 'node:path';

/** `apps/registry` — the console. */
export const APP = join(import.meta.dirname, '..');

/** The repository root, which holds the lockfile and the shared docs. */
export const REPO = join(APP, '..', '..');

/** A source file inside the console, by its path from `apps/registry`. */
export function app(...parts: string[]): string {
  return join(APP, ...parts);
}
