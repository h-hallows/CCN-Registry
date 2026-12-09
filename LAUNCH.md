# Standing V1 up

Two Vercel projects and one Postgres. Both applications are deployed and healthy right
now; what is missing is the database and six business facts. Nothing below is a code
change.

Current state, readable at any time without signing in:

```
https://ccn-external.vercel.app/api/health
https://ccn-registry.vercel.app/api/health
```

Both answer `"database": "not_configured"` today. That is the single thing standing
between here and a working V1: the public marketing pages serve without a database, and
everything else in either application — signing in, every form, both portals, the whole
console — needs one.

## 1. The database, once, for both

Provision it **through the console project in Vercel** — Storage → Marketplace →
Supabase. Doing it there injects the connection strings into that project automatically,
and the console reads the names Vercel uses as well as its own, so there is nothing to
copy by hand.

Supabase rather than Neon because the architecture spec puts all four portal roles on
Supabase Auth; standing Postgres up elsewhere now means moving it later.

Then apply the schema from your own machine — there is deliberately no migration step in
either deployment, so nothing can migrate a live database on a push.

Look first. This reads the deployed database and says what is pending; it changes
nothing, and it resolves the connection itself rather than asking you to paste a
credential into a shell:

```bash
npm run db:check -- https://ccn-registry.vercel.app
```

Then apply it:

```bash
npm run db:deploy:remote -- https://ccn-registry.vercel.app
```

(`npm run db:deploy` is the same runner with no connection resolution: it migrates
whatever `DATABASE_URL` is exported in that shell, and with none it quietly migrates an
embedded database no deployment uses.)

Both commands pick a connection that is **not** the transaction pooler when one is set,
because migrations are DDL and `CREATE TRIGGER` is rejected on 6543. Vercel injects
`POSTGRES_URL` on 6543 and `POSTGRES_URL_NON_POOLING` on 5432, so choosing the first by
name was a coin toss. If the pooled string is the only one there, the run stops and names
the variable to set rather than half-applying a migration. `README.md` has the long
version of why.

**Read the second line of the output, not the first.** The first says which connection the
script chose; the second says which database the migration runner actually opened. They
were once different — `.env` sets `DIRECT_URL` to the Docker database on this laptop, the
runner prefers `DIRECT_URL` over `DATABASE_URL`, and a run announced production and then
reported `no pending migrations` about localhost. Choosing a connection now clears every
other one out of the environment, and `apps/registry/tests/connectionChoice.test.ts` holds
that rule for every variable name the resolution knows.

The four migrations that were outstanding — 0057 through 0060 — were applied to production
on 8 December 2026. Both `/api/health` endpoints report 60 applied.

Then give the console's own role a password and point `DATABASE_URL` at it:

```
node scripts/mint-console-password.mjs --out ~/ccn-console-url.txt
```

That writes one line, mode 600, which is the value for `DATABASE_URL` in the console's
Vercel project. It proves the credential before it writes it: connects as `ccn_console`,
reads `households`, `_migrations`, `users` and `auth_tokens` under the operator claim,
reads **nothing** without one, is refused `DELETE` on `disclosures`, and is allowed
`DELETE` on `sessions`. If any of those fail it writes no file and tells you not to change
anything.

`DIRECT_URL` stays the owner's string. Migrations are DDL and this role has none, which
is the point of it — `scripts/sql/app-role.sql` documents the role matrix and is not run.

A table owner bypasses row level security and Supabase's `postgres` also holds
`rolbypassrls`, so the application must not connect as it. Core `INVARIANTS.md` I16 is
the long version, including why the operator claim never arrived on this deployment and
what that would have done the moment this step was taken.

## 2. The public site project

Copy the **pooled** connection string from the console project into this one as
`DATABASE_URL`, with `?sslmode=require`. One database, two projects: the public site
owns no schema and never migrates.

**The owner's string, not the console's.** `ccn_console` is the wrong role for this
project and would take it down: its portal and intake paths issue `SET LOCAL ROLE
ccn_app`, which a role that is a member of nothing cannot do, and
`CCN-external: lib/rateLimit.ts` deletes from `rate_limit_hits`, where `ccn_console` may
delete from `sessions` alone. The platform needs a fourth role of its own — `ccn_app`'s
grants plus `DELETE` on `sessions` — and until it has one it connects as the owner.
Core `INVARIANTS.md` I16 records it as the open half of this.

`CCN-external/.env.example` is the full list of variables with what each one does unset.
These are the ones that decide whether the site is V1:

| | |
|---|---|
| `DATABASE_URL` | the pooled string from step 1. Without it both portals and every form return an explicit "unavailable" page. |
| `RESEND_API_KEY` + `MAIL_FROM` | **without both, nobody can sign in at all.** No link is printed anywhere in production, by design. `MAIL_FROM` must be on a domain Resend has verified, so this waits on the trading name. |
| `NEXT_PUBLIC_SITE_URL` | `https://ccn-external.vercel.app`, or the real domain once there is one. |
| `NEXT_PUBLIC_LEGAL_NAME` | the registry's name **as filed**. |
| `NEXT_PUBLIC_PHONE` or `NEXT_PUBLIC_STREET` | § 1812.533(b)(2) wants the correct name plus one of them in every advertisement. |
| `NEXT_PUBLIC_NAME_IS_FILED` | `1`, and only once the name above is the filed one. This is what makes the marketing pages indexable; nothing infers it. |

Every `NEXT_PUBLIC_*` value is compiled into the build. **Redeploy after saving them** or
the site goes on serving what it was built with.

## 3. The console project

| | |
|---|---|
| `DATABASE_URL`, `DIRECT_URL` | injected by step 1 if you provisioned it here. |
| `OPERATOR_EMAILS` | who may request a sign-in link. This is the BOOTSTRAP only: one address is enough, and everybody after that is added from `/people` inside the console, where the grant has an actor, a time and a withdrawal. An empty value used to look like success — the console's front page and `/api/health` now both say "nobody may sign in" out loud. |
| `RESEND_API_KEY` + `MAIL_FROM` | same two, same reason. |
| `PORTAL_URL` | `https://ccn-external.vercel.app` — where a family, a nurse or a partner is sent when this console grants them access. On a production build it has **no default**: with neither this nor `NEXT_PUBLIC_SITE_URL` set, a grant refuses rather than minting a link to localhost, and refuses before writing anything. |

## 4. One secret that is not an environment variable — § 1812.533(c)

In the **CCN-external repository on GitHub**, under Settings → Secrets and variables →
Actions, add a secret called `DATABASE_URL` with the same pooled connection string.

This is not the Vercel variable from step 2 and setting that one does not cover it. A
website is an advertisement, § 1812.533(c) wants a record of every advertisement kept for
a year, and the record is written by a CI job on every push to `main`. With no secret the
job prints `No DATABASE_URL secret; skipping` and exits 0 — green, and nothing recorded.

It is worth doing on the same day as the rest, because this is the one obligation in the
system with no remedy. An assignment log entry can be filed late and say so. You cannot
retrospectively advertise, and a record reconstructed from memory months afterwards is
the false entry § 1812.533(b)(1) is about — so the console's advertising screen reports a
hole and deliberately does not offer a button to fill it. Every deploy made before the
secret exists is a day the trailing-year record cannot answer for.

## 5. Mail, which is the only thing stopping anybody signing in

**One mail provider unblocks all four audiences.** The operator console and the family,
nurse and partner portals both refuse to issue a sign-in link when no mailer is
configured — deliberately, because a link is a bearer credential and the alternative is
printing it to a log. So with `RESEND_API_KEY` and `MAIL_FROM` unset, as they are today,
nobody can sign in to anything, and the only way in is the terminal below.

**THE TRADING NAME DOES NOT BLOCK THIS, and the table at the foot of this file said it
did.** Resend wants a domain IT has verified for the `From` header. It does not care
which domain, and it has never cared what the business is called. Any domain already
under your control can be verified in about fifteen minutes of DNS, and `MAIL_FROM` can
move to the real one the day there is one — changing it is one variable and a redeploy.
Waiting for counsel in order to send yourself an email was the wrong shape of problem,
and it cost roughly a month of nobody being able to open their own tool.

The one thing to know about the shortcut: Resend's own `onboarding@resend.dev` sender
needs no domain at all, and will only deliver to the address that owns the Resend
account. That gets ONE person in. It does not reach a second operator and it does not
reach a single household, so it is a way to look at the console this afternoon rather
than a configuration to leave in place.

Set both variables in BOTH Vercel projects. They are separate deployments and neither
reads the other's environment.

## 5a. Getting in before a mail domain is verified

`MAIL_FROM` needs a verified domain, which waits on the trading name, which waits on
counsel. Until then mint a sign-in link yourself from a machine that can reach the
database:

```bash
npm run operator:link
```

Set `CONSOLE_URL` to stop typing the origin each time. `README.md`, "Getting in before
mail is wired", has the detail.

**Every deploy that ships a migration needs this run again.** Nothing applies them
automatically, and the failure it causes is silent: CI runs against its own fully
migrated database, so a build expecting a table that does not exist compiles, deploys,
and fails on the first request that touches it. Both `/api/health` endpoints report the
drift and answer 503 while it exists.

## 6. Check it

```
https://ccn-external.vercel.app/api/health
https://ccn-registry.vercel.app/api/health
```

Both now carry a `signIn` block — whether a link can be issued at all, which mail driver
resolved, and for the console a COUNT of who may ask for one. That block exists because
this endpoint could report a perfectly healthy database on a deployment where nobody
could get in, which was the live state for about a month:

```bash
curl -s https://ccn-registry.vercel.app/api/health | jq .signIn
curl -s https://ccn-external.vercel.app/api/health | jq .signIn
```

The console's also reports driver, reachability and pending migrations. The public
site's reports the database, the migration drift and which brand facts are still
missing. Neither returns anything about any household or provider, and neither ever
returns a value — only names, counts and sentences.

The console's **front page** says the same three things in English, without signing in:
what the tool is, whether this deployment can sign anybody in, and what is missing if it
cannot. That is what it is for — the page somebody lands on when they cannot get in.

## What is still owed, and by whom

These are not engineering, and three of them are what keeps the site from being V1 rather
than merely live.

| | Owner |
|---|---|
| The trading name, as filed — HSC § 1726(b), 22 CCR § 74600(b), Civ. Code § 1812.533(b)(4). Blocks the public name and the domain. **It does not block `MAIL_FROM` and never did** — Resend verifies a domain, not a business name, and § 5 above has the correction. This line said it blocked signing in, and that sentence is why nobody could open their own tool for a month. | Counsel |
| The § 1812.533(b)(4) nurses' registry residence disclosure and the § 1812.5095(d) provider notice. These are **drafts**. Until counsel clears them **no referral may lawfully be made**, so the console cannot be used for its primary purpose. | Counsel |
| A business telephone number or street address — § 1812.533(b)(2). Every public page wants one. | Operator |
| The two figures on `/pricing`: `NEXT_PUBLIC_FEE_PCT` and `NEXT_PUBLIC_FEE_TERMS`, from the schedule actually posted in the console. § 1812.527 expects a registry to post it. | Operator |
| The five commitments on `/privacy`: retention, requests, contact, sale, processors. Unset, each prints as a marked placeholder naming who owes it. | Operator, on advice |
| The § 1812.533(b)(4) complaint contacts document, which is empty. | Operator |
| **Rows in `rate_ranges`.** The table is readable and has none, so `/pricing` says "no ranges are posted at the moment" and all ten crossed pages say "call us for current ranges" — which, with no telephone set either, leaves a visitor unable to learn a single number by any route. Posted from the console; `CCN-external/lib/rates.ts` refuses a rate typed into a page, deliberately. | Operator |

Until the name and the two texts clear, the honest launch is: the site live and not
indexed, the console in use for intake and screening, and no referral made. Everything
above is set up for the day they clear.

*Not legal advice.*
