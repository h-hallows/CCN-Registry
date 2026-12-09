#!/usr/bin/env node
/**
 * Apply the schema to the deployed database, from a machine that can reach it.
 *
 * WHY THIS EXISTS. `npm run db:deploy` spawns the migration runner directly, which
 * reads `process.env` and loads no env file — by design, so that nothing can migrate a
 * live database by accident. The documented step is therefore "export the production
 * connection string first", and in practice that meant opening `.env.supabase`, copying
 * a credential into a shell, and hoping the right one was copied. Four migrations sat
 * unapplied on production for a week while `/api/health` reported the drift to nobody
 * in particular.
 *
 * So: the same resolution `operator:link` and `operator:who` already use — the env files
 * in the order the destination implies, the Supabase root CA, and a refusal when more
 * than one candidate could be meant. The credential is never printed and never leaves
 * this process.
 *
 *   npm run db:check -- https://ccn-registry.vercel.app      # what is pending, and where
 *   npm run db:deploy:remote -- https://ccn-registry.vercel.app
 *
 * CHECKING IS THE DEFAULT AND APPLYING TAKES A FLAG, which is the whole shape of this
 * script. It is the one command in the repository that changes a production schema, so
 * the version of it that only looks is the one that should be easy to run.
 *
 * ON POOLERS. Migrations are DDL and `CREATE TRIGGER` fails through Supabase's
 * transaction pooler on 6543, so this asks `chooseConnection` for a connection that is
 * not one — Vercel sets `POSTGRES_URL` to 6543 and `POSTGRES_URL_NON_POOLING` to 5432,
 * and picking the first of those by name was a coin toss that landed wrong. If the
 * pooled string is the ONLY one set it is still used, and the failure message below says
 * what to set. Nothing partial is left behind either way.
 */
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import {
  LOCAL, chooseConnection, describeConnection, loadEnvironment, useSupabaseRootCa,
} from './console-env.mjs';

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const target = (args.find((a) => !a.startsWith('--')) ?? process.env.CONSOLE_URL
  ?? 'http://localhost:3000').replace(/\/+$/, '');

let targetIsLocal = true;
try { targetIsLocal = LOCAL.test(new URL(target).hostname); } catch { /* reported below */ }

loadEnvironment(targetIsLocal);
useSupabaseRootCa();

const chosen = chooseConnection(
  targetIsLocal,
  targetIsLocal ? 'a database on this machine' : `the database behind ${target}`,
  /*
   * `forDdl` EVEN FOR THE CHECK, and deliberately: the check exists to predict what the
   * apply will do, so it has to read the same database through the same connection. A
   * check that quietly used the pooled string would still count the migrations right and
   * would still be reporting on a connection the apply is not going to use.
   */
  { forDdl: true },
);
if (!chosen.ok) {
  console.error(chosen.message);
  process.exit(1);
}

console.error(`${apply ? 'Migrating' : 'Reading'} ${describeConnection(chosen)}.\n`);

const require = createRequire(import.meta.url);
const coreSrc = dirname(dirname(require.resolve('@h-hallows/core/db')));

if (!apply) {
  /*
   * READ-ONLY, and it asks the DATABASE rather than the filesystem. The point of the
   * check is to compare what is there with what this checkout expects, so reading the
   * migrations directory alone would answer a different question — and the interesting
   * answer is the third one: a database AHEAD of this checkout, which means somebody
   * deployed from a branch that is not this one.
   */
  const program = `
(async () => {
  const { getDb, MIGRATION_NAMES } = await import('@h-hallows/core/db');
  const { query } = await getDb();
  const rows = await query('SELECT name FROM _migrations ORDER BY name').catch(() => null);
  if (rows === null) {
    console.log('No _migrations table. Nothing has been applied to this database.');
    console.log(MIGRATION_NAMES.length + ' migrations would be applied.');
    process.exit(0);
  }
  const applied = new Set(rows.map((r) => r.name));
  const pending = MIGRATION_NAMES.filter((n) => !applied.has(n));
  console.log(applied.size + ' applied, ' + pending.length + ' pending.');
  for (const name of pending) console.log('  pending  ' + name);
  for (const name of [...applied].filter((n) => !MIGRATION_NAMES.includes(n))) {
    console.log('  AHEAD OF THIS CHECKOUT  ' + name);
  }
})().catch((err) => { console.error(err?.message ?? err); process.exit(1); });
`;
  const read = spawnSync(
    process.execPath,
    [require.resolve('tsx/cli'), '--eval', program],
    { stdio: ['ignore', 'inherit', 'inherit'], env: process.env },
  );
  process.exit(read.status ?? 1);
}

const result = spawnSync(
  process.execPath,
  [require.resolve('tsx/cli'), join(coreSrc, 'db/migrate.ts')],
  { stdio: ['ignore', 'inherit', 'inherit'], env: process.env },
);

if (result.status !== 0) {
  console.error(
    '\nIf that failed on CREATE TRIGGER, the statements went through a transaction\n'
    + 'pooler. Set DIRECT_URL to the session pooler or the direct connection on port\n'
    + '5432 — not 6543 — and run it again. Nothing partial is left behind: the runner\n'
    + 'applies each migration in its own transaction and stops at the first failure.',
  );
}
process.exit(result.status ?? 1);
