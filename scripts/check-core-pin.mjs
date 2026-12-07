#!/usr/bin/env node
/**
 * Is the pinned core the core that exists, and is it the current one?
 *
 * WHAT NEITHER EXISTING CHECK CAN SEE. `tests/corePin.test.ts` and the CI step beside
 * it compare three things `npm install` makes consistent by construction: the spec in
 * `package.json`, the `resolved` commit in the lockfile, and the version on disk. Run
 * `npm install "github:h-hallows/CCN-core#v0.19.0"` and all three agree about v0.19.0
 * forever. Nothing in either repository knows that core is at v0.20.0, or that v0.20.0
 * is the release carrying the migration the deployed database has already applied.
 *
 * THAT IS NOT HYPOTHETICAL. On 6 December 2026 this console was pinned at v0.19.0 while
 * the production database ran 47 migrations — v0.20.0's `0047`, the § 1812.533(b)(4)
 * complaint-contacts gate. So the suite was proving the console's behaviour against a
 * schema the console does not run on, and it was green. The gate blocks activating a
 * nursing case; three fixtures here could not have passed against the real schema, and
 * nobody could tell, because every check compared the pin with itself.
 *
 * WHAT THIS ADDS, AND WHAT IT REFUSES TO DO. It asks the remote what tags exist:
 *
 *   FAILS when the pinned tag does not exist on the remote, or when the commit the
 *   lockfile resolved is not the commit that tag points at. Both mean the tree is not
 *   the release it claims to be — a hand-edited `resolved`, a tag moved after the fact,
 *   a cached git ref.
 *
 *   WARNS, and exits 0, when newer tags exist. Being behind is a decision, not a
 *   defect: a pin is bumped deliberately, and failing on it would make every core
 *   release break two repositories' CI until somebody rushed a bump. A GitHub warning
 *   annotation is visible on the run without stopping it.
 *
 * Offline it says so and exits 0, because a developer on a train is not the problem this
 * guards against. Under CI, where the network is a given, an unreachable remote is a
 * failure rather than a shrug.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

/*
 * WHY THIS SCRIPT LIVES IN THIS REPOSITORY AND NOT IN CORE. Core is the shared library
 * and almost everything duplicated across the two applications has been moved into it.
 * Not this: the thing under test would then be supplying its own test. A pin stuck at an
 * old release would ship that release's checker, so a checker that is wrong, or absent,
 * or looking at the wrong file, is invisible for exactly as long as the defect it exists
 * to find. So it is duplicated, deliberately, and the twin in CCN-external is the same
 * file with its own paths.
 *
 * Overridable so the test can point it at a local repository with known tags, which is
 * how the exit codes below are asserted without a network.
 */
const REMOTE = process.env.CORE_REMOTE || 'https://github.com/h-hallows/CCN-core.git';
const PKG = process.argv[2] ?? 'apps/registry/package.json';
const LOCK = process.argv[3] ?? 'package-lock.json';
const inCi = Boolean(process.env.CI);

const read = (p) => JSON.parse(readFileSync(p, 'utf8'));
const fail = (msg) => { console.error(`core pin: ${msg}`); process.exit(1); };
const warn = (msg) => console.log(`::warning title=Core pin::${msg}`);

const spec = read(PKG).dependencies?.['@h-hallows/core'];
const pinned = /#v(\d+\.\d+\.\d+)$/.exec(spec ?? '')?.[1];
if (!pinned) fail(`${PKG} does not pin core to a version tag: ${spec}`);

/*
 * The commit npm actually resolved. This is the field that was wrong for a fortnight in
 * both repositories, so it is read from the lockfile rather than inferred from the spec.
 */
const lock = read(LOCK);
const entry = Object.entries(lock.packages ?? {})
  .find(([name]) => name.endsWith('node_modules/@h-hallows/core'));
const resolvedSha = /#([0-9a-f]{40})$/.exec(entry?.[1]?.resolved ?? '')?.[1];
if (!resolvedSha) fail(`${LOCK} does not resolve @h-hallows/core to a commit`);

let lines;
try {
  lines = execFileSync('git', ['ls-remote', '--tags', REMOTE], {
    encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'],
  }).trim().split('\n');
} catch (err) {
  const why = err instanceof Error ? err.message : String(err);
  if (inCi) fail(`cannot reach ${REMOTE}: ${why}`);
  console.log(`core pin: remote unreachable, skipping the freshness check (${why})`);
  process.exit(0);
}

/** tag -> commit, dereferenced tags (`^{}`) winning, which is what a clone resolves. */
const tags = new Map();
for (const line of lines) {
  const [sha, ref] = line.split('\t');
  const m = /^refs\/tags\/(v\d+\.\d+\.\d+)(\^\{\})?$/.exec(ref ?? '');
  if (!m) continue;
  if (m[2] || !tags.has(m[1])) tags.set(m[1], sha);
}
if (tags.size === 0) fail(`${REMOTE} has no version tags, which cannot be right`);

const want = tags.get(`v${pinned}`);
if (!want) {
  fail(`${PKG} pins v${pinned} and the remote has no such tag. Tags: `
    + `${[...tags.keys()].sort().join(', ')}`);
}
if (want !== resolvedSha) {
  fail(`v${pinned} on the remote is ${want.slice(0, 8)} and the lockfile resolved `
    + `${resolvedSha.slice(0, 8)}. The tree is not that release. Re-resolve it:\n`
    + `  npm install "github:h-hallows/CCN-core#v${pinned}"`);
}

const order = (v) => v.slice(1).split('.').map(Number);
const newer = [...tags.keys()].filter((t) => {
  const [a, b, c] = order(t);
  const [x, y, z] = order(`v${pinned}`);
  return a > x || (a === x && (b > y || (b === y && c > z)));
}).sort((p, q) => {
  const [a, b, c] = order(p); const [x, y, z] = order(q);
  return a - x || b - y || c - z;
});

if (newer.length > 0) {
  warn(`core is pinned at v${pinned}; ${newer.length} newer release`
    + `${newer.length === 1 ? ' exists' : 's exist'}, latest ${newer.at(-1)}. `
    + `Bump with: npm install "github:h-hallows/CCN-core#${newer.at(-1)}"`);
  console.log(`core pin: v${pinned} is ${newer.length} behind ${newer.at(-1)}.`);
} else {
  console.log(`core pin: v${pinned} is the latest release, and the tree is that commit.`);
}
