# CCN Registry OS

Internal operations tool for a California nurses' registry. One operator, no public
surface. Built to [`docs/ccn-registry-os-build-spec.md`](docs/ccn-registry-os-build-spec.md) v2.0 and
[`docs/ccn-architecture-build-spec.md`](docs/ccn-architecture-build-spec.md) v1.0.

**Read [`CCN-core/INVARIANTS.md`](https://github.com/h-hallows/CCN-core/blob/main/INVARIANTS.md) before changing anything.** Each rule there maps
to a condition in Civil Code § 1812.5095(b) or Unemployment Insurance Code § 687.2, and
those nine factors are the only mechanism keeping a referred provider from being treated
as the registry's employee. Labor Code § 2777's referral agency exemption does not apply
to in-home care. A violation is a release blocker.

See also [`DEFERRED.md`](DEFERRED.md) for what is deliberately not built, and
[`COUNSEL.md`](COUNSEL.md) for the questions that gate specific code.

## Running it

```bash
npm install
cp .env.example .env            # set OPERATOR_EMAILS to your address
npm run db:reset && npm run db:seed
npm run dev
```

With no `DATABASE_URL`, the app runs on an embedded PGlite database (WASM Postgres 16)
at `.pglite/` — no server to install, and the invariant triggers in migration 0001 are
real triggers. PGlite keeps its database in a single directory and one process owns it at a time, so
stop the dev server before running `db:reset` or `db:seed`, then start it again.

For a real Postgres 16:

```bash
npm run db:up                   # Docker, port 5433
# then set DATABASE_URL in .env and re-run db:reset && db:seed
```

Sign-in is an email magic link restricted to the addresses in `OPERATOR_EMAILS`. Locally
the link is printed to the server console, because there is nowhere else for it to go. In
production it is sent, and if no mail provider is configured the page says signing in is
unavailable rather than printing it: a log is not a place to put a bearer credential, and
a sign-in link is one for fifteen minutes.

### Getting in before mail is wired

Resend needs a verified domain, which needs the trading name, which is with counsel —
and waiting for a lawyer in order to look at your own software is the wrong shape of
problem. So a link can be minted from a machine that can reach the database:

```bash
DATABASE_URL=... OPERATOR_EMAILS=you@example.com \
  npm run operator:link -- you@example.com https://your-console.vercel.app
```

The same two rows the login form writes, written from a terminal. The link is printed
where you ran it, good for twelve hours and usable once, and only its hash is stored.
The address has to be in `OPERATOR_EMAILS` or the script refuses, because a link the
deployment will not accept fails at the last step for no visible reason.

This is deliberately not a button on the deployment. The login form accepts any address
and says nothing about whether it is permitted — showing the link there would let anyone
who guessed an operator's address sign in as them.

## Checks

```bash
npm run ci                      # copy lint, typecheck, tests
```

| Command | What it guards |
|---|---|
| `npm run lint:copy` | I9 forbidden copy, and the I1/I2/I7/I8 forbidden identifiers |
| `npm run typecheck` | TypeScript strict, `noUncheckedIndexedAccess`, both workspaces |
| `npm test` | 142 tests across both suites, including the invariant gate |

The invariant tests run against an in-memory Postgres with the real migrations applied,
so the append-only triggers, the physician trigger and the check constraints are
exercised rather than mocked. Set `TEST_DATABASE_URL` to run the same suites against a
real Postgres 16 — that database is truncated and reseeded, so point it at a throwaway.

## Layout

An npm workspace. See [ARCHITECTURE.md](ARCHITECTURE.md) for why, and for how it splits
into three repositories.

```
@h-hallows/core        a dependency now, from github:h-hallows/CCN-core at a tag.
                       Schema, migrations, the credential engine, the lint ruleset
                       and INVARIANTS.md all live there.

apps/registry          @h-hallows/registry — the operator console
  app/(app)/today      ranked work queue — seven buckets (§ 5)
  app/(app)/roster     roster and the credential vault
  app/(app)/cases      households, cases, append-only timeline
  app/(app)/match      hard filters, then the referral behind the disclosure gate
  app/(app)/compliance credential queue, re-verification, disclosure log, CSV export
  lib/queries          the query layer — eligibility is computed here, never in the UI
  lib/domain           buckets and the referral transaction (console-only)

The public platform — marketing site and the three portals — is a separate
repository, h-hallows/CCN-external. It consumes @h-hallows/core and owns no schema.
```

Commands run from the repository root and delegate to the right workspace:

```bash
npm run dev          # the console
npm run ci           # lint, typecheck, both test suites
npm run db:deploy    # apply pending migrations (owned by @h-hallows/core)
```

## Deploying

Vercel plus Supabase, Neon or RDS. Encryption at rest and in transit regardless of the
HIPAA outcome (COUNSEL.md question 4).

### Two connection strings, not one

| Variable | What it is | Used by |
|---|---|---|
| `DATABASE_URL` | the **pooled** connection | the running app |
| `DIRECT_URL` | the **unpooled** connection | migrations and seeding |

The distinction is load-bearing. Migration `0001_init.sql` contains `CREATE TYPE`,
`CREATE FUNCTION` and `CREATE TRIGGER` statements — the append-only guards, the
disclosure immutability guard, the physician check — and a pooler in transaction mode
(Supabase port 6543, Neon's pooler, any pgbouncer) cannot execute them. Point `DIRECT_URL`
at the direct host, usually port 5432.

A production build with **no** `DATABASE_URL` refuses to start. It does not fall back to
the embedded database: on a serverless host the filesystem is read-only and every
invocation gets its own container, so the fallback would appear to work and then lose
every session. There is deliberately no flag to re-enable it.

### Getting a deployment running

Provision the database **through Vercel** — Storage → Marketplace → Supabase. Doing it
there injects the connection strings into the project automatically, and `CCN-core/src/env.ts`
reads the names Vercel uses (`POSTGRES_URL`, `POSTGRES_URL_NON_POOLING`,
`DATABASE_URL_UNPOOLED`) as well as its own, so there is nothing to copy by hand.
Supabase rather than Neon because architecture spec § 4 puts all four portal roles on
Supabase Auth, and standing Postgres up elsewhere now means moving it later.

Then:

1. Set `OPERATOR_EMAILS` in the Vercel project. Nobody can sign in without it, and the
   sign-in form deliberately gives the same answer either way, so an empty value looks
   like success.
1. Set `RESEND_API_KEY` and `MAIL_FROM` (a sender on a domain Resend has verified).
   Without them **nobody can sign in at all** — in production the console mail driver
   does not exist, so there is no link to copy out of the logs and none is printed. Set
   `PORTAL_URL` too, so the portal links this console issues point at the right host.
   On a production build it has no default: with neither it nor `NEXT_PUBLIC_SITE_URL`
   set, granting portal access **refuses** rather than minting a link to localhost, and
   refuses before writing anything. A grant that succeeded while handing a family an
   address only they can reach would leave an audit entry saying they were let in on a
   day nobody could have let them in. Locally it still defaults to
   `http://localhost:3003`.
2. Apply the schema from a machine that can reach the database — **there is no migration
   step in the deployment**, by design, so nothing can migrate a live database on a push:

   ```bash
   npm run db:deploy
   ```

   `db:deploy` only applies pending migrations. `db:reset` and `db:seed` both refuse to
   run against a remote Postgres without `--i-mean-it`, because one drops the schema and
   the other truncates every table.
3. Run `scripts/sql/app-role.sql` in the Supabase SQL editor, as the role that runs
   migrations, and point `DATABASE_URL` at the role it creates. Leave `DIRECT_URL` on the
   owner. See below for why this step is not optional.
4. Check `/api/health`. It reports the driver, reachability, whether the schema is
   current, how many migrations are applied and a twelve-character fingerprint over
   their names. It needs no sign-in, and returns nothing about any household or
   provider, no migration filenames and no configuration keys — it published the full
   list of filenames until 2 December 2026, which in this repository is a readable
   description of the schema and of several defects it has fixed. Two deployments agree
   if their fingerprints match.

If step 2 fails on `CREATE TRIGGER`, the migration is going through the transaction
pooler. `resolveMigrationConfig` refuses that case with a message naming the host — set
`DIRECT_URL` to the session pooler or direct connection on **port 5432**, not 6543.

### Connect as a non-owner role

Row level security is enabled on every table from the first migration, and the policies
are the access control for all four portal roles. **A table owner bypasses RLS
entirely**, so an application connected as the role that ran the migrations has every
policy in the schema as decoration — present, correct, tested, green, and never reached.

`scripts/sql/app-role.sql` is the whole step, and it is commented. The SQL is not
repeated here, because a snippet in a README and a file in the tree that both claim to be
the grants is two things to keep in step, and the one that rots is the one nobody runs.

Three things in it are not obvious, and each was a deployment that would have broken on
its own:

- **`DELETE` on `sessions`, and nowhere else.** No DELETE anywhere is the right default —
  `assignment_log` is the § 1812.529 permanent record and `audit_log` answers who looked
  at a household, and both refuse DELETE at the row level besides. But the console
  deletes live sessions in exactly two places: signing out, and revoking somebody's
  portal access, where the delete sits inside the transaction that disables the user and
  revokes their invite. Without the grant that transaction fails whole, so revoking a
  family's access would not work — the one operation where failing closed is not the safe
  direction.
- **`USAGE` on sequences.** `rate_limit_hits.id` is `bigserial` and the rate limiter is
  in front of all three public intake routes, so without it every enquiry, referral and
  application INSERT fails.
- **`ALTER DEFAULT PRIVILEGES`.** `GRANT … ON ALL TABLES` is a snapshot of the tables
  that exist when it runs. Twenty-odd migrations have shipped and more will; without the
  default privileges the deployment works until a migration adds a table, and then fails
  on a path nobody touched.

### Sign-in

Locally the magic link is printed to the server console, because there is nowhere else
for it to go and nothing is at stake.

On a deployment it is not printed anywhere, and there is no setting that makes it so.
This section used to say the link could be read out of the function logs, which was true
of an earlier build and is the practice `@h-hallows/core`'s mail module was written to
end: a magic link is a bearer credential, and a log is read by platform collaborators,
log drains and aggregators with retention windows nobody is watching. The console driver
therefore resolves to `none` under `NODE_ENV=production`, `MAIL_DRIVER=console` does not
override it, and the sign-in form checks that a mailer is configured before it looks any
address up — so an unwired deployment refuses everyone identically rather than leaking
which addresses are permitted.

That leaves two ways in, and both are above: wire `RESEND_API_KEY` and `MAIL_FROM` under
*Getting a deployment running*, or mint a link yourself with `npm run operator:link` as
under *Getting in before mail is wired*. Host-level access protection in front of the
whole site is still worth having for a single-operator tool, but it is a second lock on
the door rather than a substitute for the first.

## Before this tool is worth anything

Four things in § 0.5 of the spec are not code, and the build does not substitute for any
of them: settle who the operator is; audit the current operation against the nine factors
before the coverage surface is built; name who does the initial data entry; and capture a
week of baseline tallies by hand. That last one also decides whether the binding
constraint is operator capacity or demand — and if it is demand, this is the wrong first
build. `DEFERRED.md` has the detail.

*Not legal advice.*
