# Where this stands

The `@h-hallows/core` extraction is done. Three repositories, one copy of everything:

| Repository | What it is |
|---|---|
| [CCN-core](https://github.com/h-hallows/CCN-core) | the schema, the domain, the invariant suite. Consumed from git at a tag. |
| CCN-Registry (this one) | the internal operator console |
| [CCN-external](https://github.com/h-hallows/CCN-external) | the public platform |

No package registry and no tokens: all three are public, so a tagged git dependency
installs with no credentials anywhere, including on Vercel.

## Where the build is

W0–W11 of the web spec are built, reviewed and pushed. The operator half of the portal
loop — the part the console owns — is built too:

| | |
|---|---|
| Publish a bench | `/match/[caseId]`. Re-runs the identical screen inside the transaction, so a provider who lapsed since the list was drawn is refused by name. One case shows one bench. |
| Answer a request | `/requests`. Oldest first. Either a referral with its spoken disclosure, which links the request in the same transaction, or a recorded decision that is not one. |
| Read the feedback | On the case. § 1812.533(b)(5)(B), with no action offered on it — I7. |
| Give portal access | On the case, the provider and `/partners`. One address, one role, one subject; a grant never un-revokes; one live link at a time. |
| Referral partners | `/partners`. Who sends work here and what came of it. No money on that screen, and none belongs there — § 1812.531. |

Verified end to end against the Docker Postgres with both applications running: publish →
the family's portal shows the bench and the note verbatim → they ask → the request reaches
the console queue → referral and disclosure recorded → their screen reads "Introduced" →
their feedback lands on the case.

## Still blocked, and by whom

| Blocker | Blocks | Owner |
|---|---|---|
| Trading name — HSC § 1726(b), 22 CCR § 74600(b), Civ. Code § 1812.533(b)(4) | `NEXT_PUBLIC_LEGAL_NAME`, domain, logo, wordmark | Counsel |
| Nurses' registry residence disclosure and provider notice texts | Any nursing referral | Counsel |
| § 1812.531 fee splitting | Partner compensation. The portal itself is fine with none. | Counsel |
| Trust account structure | All payment code | Counsel |
| Nine-factor audit | The console's scheduling and coverage surface only | Counsel + operator |
| A business telephone number or street address | Every public page — § 1812.533(b)(2) | Operator |
| ~~A Postgres~~ | **Done.** Supabase, provisioned through Vercel and connected to both projects. Thirty-one migrations applied; both deployments answer `database: "ok"`. | — |
| The § 1812.533(c) advertising-log secret — `DATABASE_URL` on CCN-external's GitHub Actions | Nothing blocks, and that is the problem. The job runs on every push to main and exits early without the secret. **Each deploy made before it exists is a day the trailing-year advertising record cannot answer for, and it cannot be backfilled** — the thing it records is that a particular page was published on a particular day. It now emits a GitHub warning annotation rather than an echo in a log nobody opens. | Operator |
| The § 1812.533(b)(4) complaint contacts | Every nursing referral. Unfilled, deliberately: a guessed address sends a complaint nowhere while looking like it works. `COUNSEL.md` carries the Department of Consumer Affairs' published details with the page and date they were read, for someone with authority to confirm; the district attorney's is not something to supply from a search. | Counsel |
| A mail provider — `RESEND_API_KEY` and `MAIL_FROM` | **Signing in to either application.** `MAIL_FROM` needs a verified domain, so this waits on the trading name too. | Operator, after counsel |
| One week of tallies | Nothing technical — it decides what gets funded next | Operator |

No domain purchased. No wordmark drawn.

## CI was red for a fortnight, and the reason was one line in a lockfile

Every run in both application repositories failed from 17 November to 2 December. Fifty-
seven runs in CCN-external, sixty-two here, and the first green one is the commit that
fixed it.

`package.json` was bumped through nine core releases. `package-lock.json`'s `resolved`
field kept naming the 17 November commit — `c1a3337`, whose version is 0.1.30 — and
`npm ci` obeys the lockfile. So CI installed a core from a fortnight earlier and failed
at **Typecheck**, with dozens of missing exports, and the failure named the symptom. The
cause was four steps earlier in a step that reported success.

Local runs stayed green because `npm install` updates the tree without necessarily
rewriting `resolved`, so the laptop had a recent core and CI did not. The deployments
were unaffected: Vercel resolves from `package.json`, which is why `/api/health` could
report thirty-nine migrations from a build whose lockfile pointed at twenty-six.

**This is the second time the same sentence has been true here.** The long comment above
the `git config` step in both `ci.yml` files records the first: a plain YAML scalar
ending in a colon meant GitHub could not parse the workflow at all, so for weeks every
push reported a red run with zero jobs, and every invariant this project describes as
"enforced in CI" was enforced on somebody's laptop. That was fixed. A fortnight later
the same claim was false again by a different mechanism, and nobody looked, because the
local suite was green and the deployment answered `ok`.

Three things now:

- `apps/registry/tests/corePin.test.ts` and its twin in CCN-external assert the **tree**,
  not the text: whatever npm installed must report the version the pinned tag names. That
  catches a stale lock, a cached git ref and a hand-edited `resolved`, because all three
  end in the wrong directory on disk.
- A CI step of the same shape runs **before** the lint and the typecheck, so the run says
  "package.json pins core v0.9.0 and npm ci installed 0.1.30" instead of listing missing
  exports.
- Bumping the pin is `npm install "github:h-hallows/CCN-core#vX.Y.Z"` — the install, not
  an edit to `package.json` — because the edit alone is what produced this.

What is still owed: **nobody is watching the runs.** Both of the failures above lasted
weeks and were found by looking, once, for something else. A red `main` ought to reach
whoever is working, and no mechanism does that today.

## Owed to this repository

~~**Every write button in this console is gated by something no test can drive.**~~
**Done, 5 December 2026 — T12.** `happy-dom` is a devDependency, the environment is
per-file (`// @vitest-environment happy-dom` in `tests/actionForm.test.tsx`) exactly as
this entry asked, `include` also matches `.test.tsx`, and eleven tests drive the gate: the
trigger is not a submit button, the question is asked in the document with the question as
its accessible name, the only submit lives inside the panel, focus lands on cancel,
Escape and Cancel both close it and leave what was typed, Return in a text input is
prevented while a textarea keeps its newline, accepting posts once with the typed values,
and the panel closes afterwards. Each of the three sentences the component calls
load-bearing was sabotage-verified: `type="submit"` on the trigger, the Return guard
removed, and the close-after-post effect removed, each turning red on its own assertion.

One thing that had to change beyond what this entry predicted: `vitest.config.ts` now sets
`esbuild: { jsx: 'automatic' }`. The tsconfig sets `jsx: preserve` and leaves the
transform to Next, so vitest fell back to the classic one and the first component test
failed with "React is not defined" from inside `components/ActionForm.tsx` rather than
from the test. The alternative was adding an import to shipped code to suit the test
runner.

The original entry, for the record:

**Every write button in this console is gated by something no test can drive.** The
native `window.confirm` that used to gate them was replaced with an in-page confirmation
in `components/ActionForm.tsx`, specifically so the write surface would be reachable to
verification — `type="button"` until asked, `data-confirm` / `data-confirm-accept` /
`data-confirm-cancel` hooks, implicit submit blocked on Enter, `role="alertdialog"`. The
gate is well built for testability and **still untested**: `apps/registry/vitest.config.ts`
sets `environment: 'node'` and there is no `jsdom`, `happy-dom` or `@testing-library` in
`node_modules`, so nothing in the suite can click it. The claim made when that shipped —
that the write surface is now reachable to verification — is true of a browser and remains
untrue of the suite, which is the same shape of gap the change set out to close.

Deliberately not done on launch day: it means a new devDependency and a `vitest.config.ts`
change in the repository whose CI had never once run until that morning, for a test-only
gain, while what was actually blocking V1 was a Postgres. That blocker is gone, so this
one has lost its excuse. The low-risk shape when it is done: per-file environment
(`// @vitest-environment happy-dom` in the one new test, or `environmentMatchGlobs`)
rather than switching the whole suite off `node`, so the other 459 tests keep the
environment they pass under.

## Owed to this repository — the page fan-outs, closed 5 December 2026

Each of the eighteen pages under `app/(app)` loads its panels with `Promise.all` over
several query functions, and not one of those call sites was covered by any test in any
engine — they are server components, and until T12 this suite could not render one. One
unit test caught the single fan-out that lives in a query module (`measureForCase`), and
that was the whole of it.

`apps/registry/tests/pageFanOut.test.tsx` renders all eighteen, with `requireOperator`
granted and `@/lib/consoleDb` swappable, and asks two things of each: that it renders at
all, and that it renders the same SIZE for the console as for the owner. The owner's
handle bypasses row-level security on this database, so it is the baseline for what there
is to see; a console render that is smaller means rows it cannot read.

**Two failure modes, and only one is quiet** — measured, not assumed. Revoking a GRANT
from `ccn_console` raises `permission denied for table …`, so the page throws and the
first assertion catches it. Dropping an operator POLICY raises nothing: the rows are not
there, the screen renders, the panel says "none". That is the one the comparison exists
for, and the file carries a planted case that drops `service_failures`' only policy, sees
the measure screen shrink while the owner's does not, and puts it back — so the detector
proves itself on every run rather than having been proved once by hand.

Two things that went wrong on the way, both left in the file's comments. The first version
compared counts of empty-state panels and was vacuous: the busiest screen renders no
empty panels at all, so it compared zero with zero, and the sabotage that should have
failed it passed. And the comparison is on size rather than bytes because `/audit` does
not render identically twice — reading the audit log is itself an audited event, so the
second render sees the row the first one wrote.

## Owed to this repository — the console's own sessions

**`consumeMagicLink` inserts a session without ending the ones already there.** The
public platform's `startSession` deletes first, and the comment above it says why: *"a
user accumulated a live `sessions` row per sign-in for fourteen days each, with no way
to end any of them"*. That was found and fixed in CCN-external. The console never got
the fix, and both applications write the same `sessions` table.

~~It is not purely a defect, which is why it is here rather than done.~~ **Done, 3
December 2026.** It was left here as a decision — whether an operator may stay signed in
on a laptop and a phone at once is a question about how the tool is used, not a bug —
and the decision went the sibling application's way: `consumeMagicLink` now deletes this
operator's sessions before issuing one.

Three reasons it went that way rather than staying open. The sibling application already
answered the same question on the same table, and two applications writing one
`sessions` table with opposite habits is worse than either habit — whichever behaviour
somebody reads, the other is also true somewhere. The console's whole authorisation is a
twelve-hour emailed link, so an unbounded set of live sessions nobody can enumerate is
the larger risk. And the cost is one sentence long and recoverable: signing in on a
second device ends the first.

The second half was never a decision, and it is what made the first one easy: signing
out ends the current session and there was no way to end any of the others. No screen
listed them, so the operator could not end what they could not see, and the only lever
was disabling the account — `npm run operator:revoke`, which works and is a blunt
instrument for "I left myself signed in on a borrowed machine". `tests/auth.test.ts`
asserts the delete runs BEFORE the insert, because a reorder would wipe the session it
had just issued and sign the operator straight back out, and that is the likely
regression here rather than the delete going missing. Both were sabotage-verified.

~~**And the shared `sessions` table is worth stating plainly.**~~ **Done, 4 December
2026** — core v0.13.0 and v0.14.0.

It said: both applications insert into it, keyed on `users.id`, and a session row does not
record which application minted it. The boundary held because the platform's resolver
refused `role === 'operator'` and the console's `getOperator` required
`role = 'operator'` — two predicates in two repositories, each enforcing the line from
its own side, with nothing in the schema saying so. A third consumer, or either predicate
relaxed, and a portal session becomes a console session. *The database should carry it.*

It carries it now, in two steps.

**0041 put the fact on the row.** `sessions.audience` is derived from the user's role by a
trigger and a row that contradicts it is refused, so a household's session cannot be
stamped `console` by any writer. A second trigger refuses a role change while the user
holds sessions, since the first one watches `sessions` and cannot see a role that changes
afterwards. Both applications now assert their own audience when minting — turning a
derivation into a claim the database checks — and require it when looking up. Deliberately
backward compatible: the trigger derives the column when an INSERT omits it, which is what
both deployed apps did, so it could be applied to a running deployment on its own.

**0042 made the wrong row invisible rather than merely unasked for.** Two SELECT policies
let a claimless `ccn_console` see operator sessions and operator users and nothing else,
so `getOperator` no longer runs on the owner's handle: it drops the role and claims
nothing, which resolves the circularity — it cannot ask whether the caller is an operator
while asserting that they are. Deleting the lookup's own predicates would not change what
comes back. Only possible because 0040 gave the console a role of its own.

Verified on the deployed database with its real session rows: the operator's session
resolves under the claimless role, a household's is invisible to the same two queries, and
the owner still sees it — so the difference is the policy choosing rather than the query
failing.

## Owed to core

### Done, in core v0.2.0

**TRUNCATE.** Migration `0031`. This section's first two items are closed, and the
TRUNCATE one was wrong about its own scope in the way it warned against.

It said seven tables, naming the ones that carry `deny_mutation()`. The number is
twelve: `disclosures`, `documents`, `referral_feedback` and `advertising_log` use bespoke
guards, and `fee_schedules` carries `fee_schedule_guard`, which refuses DELETE in its own
words — "a posted fee schedule is a permanent record and cannot be deleted". That one is
the § 1812.527 and § 1812.528 record of what this registry published and from when, and
it had the same hole, missing from the list because the list was built by grepping for a
function name.

The paragraph above anticipated exactly this — "asserting the seven by name would pass
while leaving the next table open" — and then asserted seven by name. So the test is the
rule: every table with a row-level BEFORE DELETE trigger must have a statement-level
TRUNCATE guard, read from the catalogue by trigger timing rather than by function name.
Proving one guard at a time took more care than expected; four of these tables are
referenced by a foreign key, so a plain TRUNCATE is refused by Postgres before any
trigger runs, and with CASCADE whichever guard fires first would have passed the test for
ten tables that had none. Each case stands down every guard but the one under test.

**The physician under a live nursing case.** Closed differently from the shape proposed
here, because core `0029` changed what the question is. The proposal was a BEFORE UPDATE
guard on `households` keyed on `SKILLED` — the care type. Chapter 7 attaches to the
referred provider, so `recordHouseholdFacts` now asks the database's own
`chapter_7_applies(provider_type, care_type)` over the referrals on each live case, which
catches the case the care-type version would have missed: an RN in the house on a case
filed as `companion`. ~~The trigger on `households` is still owed, and should be written
against that predicate rather than against `SKILLED`.~~ **Done, core v0.16.0, migration
0044** — written against that predicate, and sabotaging it back to the care type fails one
test and only one: the RN on a companion case.

It refuses emptying a name that was there, under a live Chapter 7 case, and nothing else:
not a correction, which is what an operator legitimately needs, and not a household with
no physician yet, because an enquiry becomes a household long before anybody asks. Applied
to the deployed database and verified there.

The line in `tests/statutoryFacts.test.ts` that read *"and the database would have allowed
it, which is the point of refusing here"* now asserts the opposite. It had pinned this
exact gap, so closing the gap inverted it — and both halves are asserted, because the
application's refusal is the one that produces a sentence an operator can act on and the
schema's is the one that holds for every writer.

**An application role that does not bypass row-level security.** The largest item in
this file, and it was invisible until Block B went looking for something else.

Both applications connect as `postgres`, which on the deployed Supabase database has
`rolbypassrls = true` — so no policy on any table applies to that connection. The whole
§ 4 matrix is switched off for the console. Core `INVARIANTS.md` I16 has the detail and
`CCN-core: tests/rls.test.ts` now asserts the state so it cannot drift quietly.

What this needs, in order: a role that is neither superuser nor BYPASSRLS; the GRANTs the
console actually uses; `DATABASE_URL` pointed at it; and the 112 `getDb()` call sites in
this app wrapped so they drop to it. The ordering matters: pointing `DATABASE_URL` at a
constrained role before the wrappers are in place means the console reads nothing, and
after them means it reads what the policies allow. Both are verifiable against the live
console in one sitting, and neither should be guessed at.

**The role is done — `ccn_console`, core migration 0040, released as v0.12.0.** No
superuser, no BYPASSRLS, NOLOGIN, SELECT/INSERT/UPDATE on every table, DELETE on
`sessions` alone, no TRUNCATE anywhere. `withRole(handle, 'ccn_console',
operatorClaims(), …)` sets the operator claim and drops the Postgres role in one
transaction, so the policies decide the rows and the GRANTs decide the tables.
`CCN-core: tests/consoleRole.test.ts` proves it reads normally with the claim, reads
nothing without it, and is refused DELETE on `disclosures` — sabotage-verified by giving
it BYPASSRLS and by granting it a compliance DELETE.

The wrapper note above said `withRole(handle, 'operator', …)`, and that would not have
worked: `'operator'` sets the claim and changes no Postgres role, so the connection keeps
`rolbypassrls` and every policy stays inert. The claim was never the missing half — the
role was. `withRole`'s own doc comment carried the same mistake and is corrected in
place.

**Applied and converted, 4 December 2026.** Migration 0040 is applied to the deployed
database and verified there: the role exists, holds no BYPASSRLS, is granted DELETE on
`sessions` alone, and reads **zero rows** without the operator claim where the owner's
connection reads rows regardless. Both apps are re-pinned to core v0.12.0, in that order,
because re-pinning first would have had `/api/health` compare 40 expected migration names
against 39 applied and answer 503.

`lib/consoleDb.ts` then wrapped the handle rather than the 113 call sites — `consoleDb()`
reads the same as `getDb()` at a call site and cannot be used without the drop — and
`tests/consoleHandle.test.ts` holds the rule that nothing else may reach `getDb()`, with
three named exceptions. The console's reads and writes are now subject to the § 4 policy
matrix for the first time.

**`DATABASE_URL` is done, 6 December 2026** — the backstop rather than the mechanism: with
the wrappers in, a call site that forgot `consoleDb()` is unprotected again, and a
constrained connection string is what refuses it. Core migration 0045 grants the login;
`scripts/mint-console-password.mjs` sets the password out of band and verifies the
credential against the live database before writing it anywhere.

Three things had to be fixed to get there, none of them visible from the suite:

1. `ALTER ROLE … NOSUPERUSER NOBYPASSRLS` is refused outright by Supabase's `postgres`,
   which is not a superuser — Postgres checks whether the attribute is MENTIONED. So the
   role's posture cannot be stated in the schema and lives in `CCN-core:
   tests/consoleRole.test.ts` instead.
2. **The operator claim never arrived on this deployment at all.** Core sets it as a libpq
   startup option and Supavisor drops `options`; measured on both ports, with and without.
   Free while the owner connected — `rolbypassrls` ignores policy — and fatal under this
   change: every statement outside `withRole` would have read zero rows, no error, blank
   panels. `ALTER ROLE … SET "request.jwt.claims"` is refused too, because a placeholder
   GUC needs a superuser. So the rule is that every statement carries its own claim, and
   the three files on the raw-handle allow-list were converted: `lib/auth.ts`' link
   request, token exchange and sign-out, and `/api/health`'s `_migrations` read.
3. The token exchange became one transaction while it was being converted. It was three
   autocommits — consume the token, delete old sessions, insert the new one — so a failure
   in the middle burned a single-use link and left the operator signed out.

**What is left is one paste.** The value is in the file the script wrote; setting it in
the console's Vercel project is a dashboard action, and this machine has no Vercel
credentials. `DIRECT_URL` stays the owner's string: migrations are DDL and this role has
none.


## What the eight-category review of 6 December found, and what is left of it

Eight reviewers over the three repositories and both live deployments. Closed the same
day: the § 1812.533(c) recorder (it could not write a row at all, and its test was a text
search), the § 1812.533(b)(4) complaint-contacts gate, `/cases` reporting a disclosure as
sent from a last-writer-wins copy, both name sweeps that were anchored at the front and
refused almost nothing, `ccn-lint` never having run over core, the three definitions of
"the fee schedule in force", the redaction write with no guard on the row, two provider
writers without a transaction, thirteen untied `ORDER BY … LIMIT`s, `/today`'s
soft-deleted bucket, and the provider audit trail's missing truncation note.

**Nine of the ten are closed, 6 December 2026.** In the order they were taken, with
what each one actually turned out to be:

1. **The roster N+1 — done.** `getProviderWithStanding` answered "one provider by id" by
   loading every provider, every live credential and the whole engagement join, then
   calling `.find()`. A case screen with four alternates did that five times. It now runs
   three statements scoped to the id, and the roster's own three statements are memoised
   per request with React `cache()` — the app layout calls `getToday` on every screen, so
   the roster was being loaded twice on `/today`, `/roster` and `/compliance`.
   `requireOperator` is cached too, which halves the session lookup and is what gives the
   roster cache a stable key. `tests/queryVolume.test.ts` asserts the ROWS a
   single-provider read brings back do not grow when the roster does — the first version
   counted statements and passed against the defect, because the old implementation was
   three statements as well.
2. **Pool and timeouts — done, in core 0.21.0.** `max` 8 against sixteen concurrent
   transactions per page view with `connectionTimeoutMillis` unset, so saturation
   presented as the page never finishing. `max` is 16, every wait is bounded, all four
   numbers read from the environment, and a migration gets its own generous limits.
   The statement ceiling is the interesting half: `pg` puts `statement_timeout` in the
   startup packet beside `options`, and **Supavisor drops both** — measured, asking for
   12345 ms and getting Supabase's own `2min`. `SET LOCAL` inside a transaction lands, so
   `withRole` sets it there, where every console statement meets it.
3. **Magic-link origins — done.** Both applications built the link from the `Host` header,
   which the caller supplies. One POST with that header changed made this software mint a
   real single-use token, write it, and email the rightful owner a link to the attacker's
   server — no XSS, no interception, and an audit entry indistinguishable from a sign-in.
   `signInOrigin` takes no request argument, which is the fix: there is no parameter to
   get wrong. `apps/registry/tests/signInOrigin.test.ts`, and its twin in CCN-external, sweep every source file for any
   read of the request's host.
4. **`forEligibilityCheck` — done.** It dropped to `ccn_app`, asserted operator claims,
   and ran whatever callback it was handed: no row restriction on any table and no table
   restriction beyond the GRANTs, one import away from any new query in a public,
   partly unauthenticated application. Replaced by two named reads with their own SQL,
   fixed column lists and ids as parameters. `CCN-external: tests/portalPrivilege.test.ts` holds the
   rule that no exported function may both take a callback and assert operator claims.
5. **Unbounded POST bodies — done.** A Next route handler has no default body cap (the
   1 MB people remember is the old `pages/api` runtime), so three unauthenticated forms
   parsed whatever arrived into memory, into a `zod` version with a memory-exhaustion
   advisory. 64 KB, checked twice — the declared `content-length` refuses the cheap case
   without reading a byte, and the stream is counted as it arrives because a chunked
   request declares nothing. 413 with a sentence that offers the telephone.
   **The rate limiter still fails open, deliberately.** That direction is argued at the
   call site and tested; reversing it would refuse a family arranging care because of a
   database blip, and the comment names what would change it.
6. **`/compliance` and `/audit` — done.** The constraint view ran `count(*) … WHERE NOT
   (expr)` per constraint on every render: five sequential scans, free at today's row
   counts and growing with the tables. Core 0048 gave it a ceiling from the planner's own
   `reltuples` and a third state — NULL for "not counted", which the screen prints in
   words, because `WHERE violating_rows > 0` would have dropped the queue's largest
   entries silently. `/audit`'s integrity summary read the whole log twice to produce
   totals that are a sum of the groups; it reads it once.
7. **The clock sweep over fixtures — done.** All three repositories excluded `tests/` on
   the grounds that a fixture might write `current_date` deliberately. None did:
   twenty-four in core, twenty-two in the public platform, one here. A suite built on the
   server's date passes all afternoon and fails from 16:00 Pacific, which reads as
   flakiness rather than as the rule being broken where nobody swept.
8. **`actions.ts` — the blocking half is done, the split is not.** The seventeen-branch
   error allow-list is gone: every class extended `Error`, so every branch returned what
   the `Error` branch returned, and the list was what forced seventeen imports on any new
   file holding a few actions. `tests/actionErrors.test.ts` constructs every `*Error`
   class under `lib/` and asserts its own message reaches the operator, which is the rule
   the deletion rests on and covers the eighteenth class as well.
   **The file is still 1,887 lines**, and `messageOf` moved to `lib/domain/actionMessage.ts` because a `'use server'` module may export nothing but async functions — the suite was happy and `next build` was not. Splitting it is now mechanical, and mechanical in a
   file where every function is a server action the write surface depends on. Left for a
   change whose only subject is the split, rather than done at the end of a long day.
9. **No CSP — done, and the measurement is the point.** Neither deployment sent one;
   the three headers both configs did set are the three that do not constrain script, and
   HSTS came from Vercel. A middleware in each app now sends one with a per-request nonce
   — but only on routes Next renders per request. Next injects the nonce into HTML it
   renders; a PRERENDERED route is served from the cache with no nonce, and a nonce makes
   `'unsafe-inline'` inert. Built and served locally to check: forcing a nonce onto the
   public homepage produced twenty-seven CSP violations and `self.__next_f` undefined — a
   page that renders perfectly and does nothing. Both shapes were then verified in a
   browser: zero violations, hydration intact, on a static marketing page and on a nonced
   sign-in page in each application.
10. **A stale core pin — done, and it was not hypothetical.** Both `corePin` tests compare
    three things `npm install` makes consistent by construction, so a pin left behind
    agrees with itself forever. This console was pinned at core v0.19.0 while the
    production database had already applied v0.20.0's migration 0047 — the
    § 1812.533(b)(4) complaint-contacts gate — so the suite was green against a schema the
    console does not run on, and three fixtures in `tests/referral.test.ts` could not have
    passed against the real one. `scripts/check-core-pin.mjs` asks the remote: it FAILS
    when the pinned tag does not exist or the resolved commit is not that tag's commit,
    and WARNS when newer releases exist, because being behind is a decision.
    `tests/corePinRemote.test.ts` drives it against a local repository with known tags, so
    the exit codes are asserted without a network.

**What 0047 found when the pin was fixed**, which is the part worth keeping: the console
had no app-level check for the complaint contacts, so an operator engaging a nursing case
read a raised plpgsql exception. That is the exact failure the comment above the
residence-disclosure check describes, arriving by a second route the day the migration
landed. There is a sentence for it now, and it names counsel rather than pointing at a
form the screen deliberately does not show.

And the public site, which is business facts rather than code: there is no way to contact
the business while seven screens tell the visitor to call; `/pricing` renders build notes
in red and contains no number; three pages contradict each other on whether rates are
published; `/privacy` has five `PENDING` blocks including the address a CCPA request goes
to; `/login` renders outside the marketing layout with no navigation.

**The public platform cannot have the same backstop yet.** `ccn_console` would break it in
two places — its portal and intake paths `SET LOCAL ROLE ccn_app`, which a member of no
role cannot do, and its rate limiter deletes from `rate_limit_hits`. It needs a fourth
role: `ccn_app`'s grants plus `DELETE` on `sessions` and `rate_limit_hits`.

`ccn_app` cannot be that role. It has no GRANT on several tables the console writes, and
the invariants file forbids giving it DELETE — correctly, since it is the role the public
front door runs as. Hence a third role rather than a widened one.

**`ccn_app` cannot delete a session, and revoking portal access needs to.** The role is
created `NOLOGIN` by migration 0003 with no DELETE anywhere, which is right for the
compliance tables and is stated as a deliberate choice. But the console deletes from
`sessions` in exactly two places — signing out (`apps/registry/lib/auth.ts`) and revoking
somebody's portal access (`apps/registry/lib/domain/portalAccess.ts`), where the delete
sits inside the transaction that disables the user and revokes their invite. Verified
against the Docker Postgres: under `SET LOCAL ROLE ccn_app`, `DELETE FROM sessions` is
`permission denied for table sessions`. It does not bite today because the console
connects as the owner and never drops the role — but it is what stops
`DATABASE_URL` from being pointed at a reduced role, which is the only way row level
security would cover the console too. ~~`GRANT DELETE ON TABLE sessions TO ccn_app` and nothing else~~ — **withdrawn, and this
is where this file was wrong.** It contradicts core `INVARIANTS.md`, which forbids DELETE
grants to `ccn_app` outright, and the invariants file is the senior document. The
reasoning here was sound about `sessions` holding live sign-ins rather than compliance,
and wrong about which role should hold the privilege: `ccn_app` is what the public
platform's unauthenticated intake path runs as, so the same statement has a different
blast radius there than in the console. `ccn_console` (core 0040) holds that DELETE
instead, and `ccn_app` is unchanged. The contradiction is recorded in both files rather
than resolved in whichever direction a later reader opens first.

A privilege the schema depends on should arrive with the schema, so it belongs beside the
grants in a migration rather than in a hand-run script — that part was right, and 0040
does it. Same file, same reasoning: `ALTER DEFAULT PRIVILEGES IN
SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ccn_app` — 0005 grants
`rate_limit_hits_id_seq` by name, so the next `bigserial` a migration adds is reachable
for INSERT and fails on its sequence, on a path nobody changed.

~~**Two columns for one fact, with nothing stopping them disagreeing.**~~ **Done in core
v0.15.0, migration 0043 — `one_sender_per_family`.** The SQL reasoned out in the doc
comment above `attributionDisagreements` was lifted into a migration unchanged: one
`assert_one_sender_per_family(uuid)`, reached from a `DEFERRABLE INITIALLY DEFERRED`
constraint trigger on each table, plus the safe half of the backfill and only that half.

Deferral turned out to be load-bearing for a different reason than the comment gave. The
comment said an immediate trigger would reject `convertInquiry`'s sequence; it would not —
in that order the household is inserted before any enquiry references it, so the
disagreement never exists as a visible state, and sabotaging the migration to
`INITIALLY IMMEDIATE` failed no test. The order that needs deferral is an operator moving
a family from one sender to the other: two columns, and whichever goes first leaves the
pair disagreeing until the second lands. Both orders are tested now.

The original entry, for the record:

**Two columns for one fact, with nothing stopping them disagreeing.** `inquiries.partner_id`
and `households.partner_id` both answer "which partner sent this family", and
`partner_referrals()` scopes a partner's sight of a referral on the enquiry's key alone
while the household's is the durable record. The console now writes both in one
transaction, refuses a conflicting attach, and reconciles the two on `/partners` — so
anything it finds came from outside it. What it cannot do is make them unable to
disagree. The shape, with the full SQL written into the doc comment above
`attributionDisagreements` in `apps/registry/lib/queries/partners.ts`: a `DEFERRABLE
INITIALLY DEFERRED` constraint trigger on each table calling one
`assert_one_sender_per_family(uuid)`. Deferred is load-bearing — `convertInquiry` inserts
the household before updating the enquiry, so an immediate trigger would reject the
correct sequence. It cannot go in cold: the backfill that fills a null household key from
its enquiry is safe and grants nobody anything, and the reverse is an access grant that
belongs to an operator, which is what the new screen gives them the list for. Reasoned
from the DDL rather than executed.

~~**No CHECK on `providers.rate_hourly`.**~~ **Already done, and this entry was stale** —
closed by core migration 0039, `providers_stated_rate_is_sayable`:
`CHECK (rate_hourly IS NULL OR (rate_hourly > 0 AND rate_hourly <= 1000)) NOT VALID`,
with the I5 and § 1812.5095(b)(3) reasoning written into the migration — the CHECK is not
a cap, it refuses values nobody could have stated. The entry survived the work that
closed it and was nearly rebuilt from this file on 5 December; the migration's own first
sentence is this entry's first sentence, which is how it was caught.

Worth a note on its own account: a "still owed" list that keeps a closed item is worse
than one that is merely incomplete, because the next reader believes it.

## Work order 04 — what landed on 7 December 2026, and what is left

The spine is in. T42 (the claims register), T43 (seeded), T44 (R21), T45 (the SLA
clock), T46 (`p50FirstReferralHours`), T55 (marketing consent and the matcher role),
T57 (as **I18**, not I13 — that number was already in use), T61 (the re-referral
commitment). Core v0.28.1, migrations 0050–0053, applied and verified on production.

**The register found a live defect on its first run, which is the whole argument for
it.** Three pages published "usually within the hour" — the primary call to action on
every marketing page, `/enquire`, and the `/how-it-works` FAQ — a response-time promise
with nothing measuring it, which § 1812.533(b)(1) attaches to the moment it is
published. Same shape as the live WordPress site's "total safety, compliance, and
clinical competence". The interval is gone, the offer is not, and the claim is
registered and **withheld** until the measurement supports a sentence.

### Two decisions waiting on the operator

**1. ~~`GRANT ccn_match TO ccn_console`~~ — decided, allowed, and wired, 7 December 2026.**
Migration 0054 grants the membership. The invariant in
`CCN-core: tests/consoleRole.test.ts` is now a SUBSET rule rather than an empty-set one:
a role the console may drop into must hold no privilege the console lacks, must have no
attribute, and must not be able to log in — all three asked of the catalogue rather than
of the role's name, with an allow-list so a second membership is a deliberate edit, and a
planted case that grants a role with DELETE the console lacks and a role that can log in
and catches both.

`shortlistFor` and the publish path both run the screen as `ccn_match` now. The
assertion that cannot be satisfied by a comment is in
`apps/registry/tests/matcherBoundary.test.ts`: it revokes the matcher's own SELECT on
`providers`, runs the screen, and requires it to fail — every other test there would
pass if the screen quietly used the console's handle.

`consent.marketing-is-free` came off withheld and renders on `/for-providers`:
*"Appearing in our advertising is optional for the people we refer, and declining changes
nothing about the referrals they receive."* Verified live. Conditioning referrals on
marketing consent is a control indicium under § 1812.5095(b), and this is the provable
answer rather than the promised one.

What the boundary does **not** cover, which the migration says too: a code path could
`RESET ROLE` and read the table. It holds against a query that forgets, a join somebody
adds, and a screen that reaches for a column because it is there — not against a query
written to defeat it.

**2. The remaining copy.** R21 is ratcheted at `--claims-max 45` in CCN-external:
forty-five unregistered statements of practice under `app/` and `components/`, and a
forty-sixth fails the build. Eighty-five more are warnings in the ten curated area
pages. None is a promise — every promise was removed rather than counted, because a
promise is never ratcheted. Retiring the backlog is a writer's task with the claims
register in hand, and the number may only go down.

### The build gate is live, and it found four things

`CCN-external: scripts/assert-claims.ts` runs as `prebuild`, so a claim whose binding
stops resolving fails the deployment rather than a pull request. All seven registered
claims resolve against the production database; the response-time promise reports as
`held`.

Its first real run found, in order: a citation pointing at a statutory text file I had
invented a name for, where the real text is `referral-agency-line.ts` in the public
platform's statutory directory — and this paragraph first named the invented path in
full, which `tests/documentation.test.ts` caught within the minute, because a document
that tells a reader to open a file that does not exist is the same defect one level up;
two structural claims failing because core's test suite is not installed, fixed with a
shipped manifest of test ids rather than by shipping the suite; and the claim that is
TRUE failing because its binding was the wrong shape.

That last one is the most useful thing the register has taught so far. *"Before we refer
anyone, we inspect their California licence"* was bound to inspections EXISTING, and a
pre-launch roster has none because it has nobody on it. A universal binds to the absence
of a counterexample — which is also exactly what § 1812.528 requires, and what migration
0004's `nurse_license_inspected` CHECK already counts. The marketing sentence and the
statutory duty are now the same query.

### Still to do from the work order

Closed since the first pass, all pushed and applied: **T44** (R21, in two tiers with a
ratchet), **T48** (terms of service), **T49** (privacy, three gaps), **T50** (the
legal-page date gate), **T51** (`Organization` + `LocalBusiness` with the address
interlock), **T52** (R22, no medical `@type`), **T53** and **T54** (the advertising
snapshot job, both targets, 22 URLs captured against production), **T56** (R23
testimonial rules, enforced in TypeScript and in a trigger with a test that asks both),
**T46** and **T47** (the metric strip, and the metric that goes up when the tool works),
**T60** (COUNSEL.md q22), **T62** (the re-referral claim, rendering), **T67** (one
sitemap, locked by eight assertions).

Since then, on 7 December: **T63** (the founder page, which 404s in production until
five facts are supplied), **T64** (hours beside the number, feeding
`openingHoursSpecification` only when they exist), **T65** (printed phone, verified at
16.96px, non-overflowing at 288 CSS px, header sticky), **T66** (the CTA named after
what the visitor picked), **T70** (first-party events — core 0057, `/api/event`, the
privacy notice corrected to match), **T71** (the funnel on `/measure`, with the
cost-page and phone notes beside the figures), **T58** (core 0058 and the console
screen) and **T59** (the partner surface for care managers — core 0059, three screens
and the handout).

| | | |
|---|---|---|
| T68, T69 | the 22 posts through the lint, and the redirect map — **blocked on the migration decision** | external |

That leaves the work order closed except for the two posts tasks, which are waiting on a
decision nobody has made rather than on work nobody has done.

### The handout is a rendering of the register — T59, 8 December 2026

The part of T59 worth recording here, because it is the first document this platform
produces that nothing can correct after it leaves.

`CCN-external/lib/claimSheet.ts` assembles a one-page PDF from claim ids and refuses two
things: an id no claim is registered under, and a claim the register has not placed on
`/partner/sheet`. The second refusal fired on the first run, over
`response.first-referral-24h` — the withheld response-time claim — and the answer was to
add the surface to the register rather than to loosen the check, so the sheet has six
sections today and seven on the day that measurement supports a sentence. Nobody will
edit a document for that to happen.

`CCN-external/lib/pdf.ts` writes the file by hand, in about two hundred lines, rather than adding a
headless browser or a font library to a five-dependency repository. Uncompressed on
purpose: the sentences are legible in the bytes, so `CCN-external/tests/claimSheet.test.ts` reassembles
the drawn text and compares the DOCUMENT against the REGISTER. A one-word paraphrase
fails it, which was checked by making one.

Rendering a copy is also what found the § 1812.533(b)(2) point: a sheet handed to a
family by somebody recommending the registry is an advertisement, so it carries the
registry's correct name and a contact or the route answers 503 instead of generating it.

### Core 0059 — a fact a professional states, which is not a key

`inquiries.referrer -> continuity` records how long a referring professional stays in the
family's life, in a five-value vocabulary with a CHECK behind it. The test that matters
is the one saying it grants nothing: `partner_referrals()` returns the identical
projection for every value, asserted behaviourally and again against the function's own
definition in the catalogue, because a behavioural sweep only ever proves today's list.

`partner_availability()` gives a signed-in partner head counts by area and licence level
— no names, no rates, not even an average, and I12-filtered through the same
`lapsed_required_credentials()` the bench trigger uses. Sabotaged both ways before it
shipped.

### Could another agency use this? Not yet, and the answer is a decision — 8 December 2026

Raised because it was asked. The honest answer is that **this platform is single-tenant
and nothing in it is scoped to an agency**, and that is not an oversight: there was one
business, so "operator" meant "us".

What that means concretely. Row-level security separates four AUDIENCES — families,
providers, partners, operators — and the operator policies are `FOR ALL USING
(is_operator())`. There is no tenant column on `households`, `cases`, `providers`,
`referrals` or anything else, so a second agency's operator would read the first
agency's families on the day they signed in. The `/people` screen added today makes
granting console access easy, which makes this sharper rather than softer: the grant is
all-or-nothing by construction and the screen says so in those words.

So this is a decision to take before anybody builds toward it, for the same reason T60's
compensation question is: the architecture of a multi-tenant system differs from a
single-tenant one in every table, and retrofitting a tenant key onto a schema with
sixty migrations and a row-level-security matrix is a different and much worse job than
starting with one.

Three things it would need, in order:

1. **A tenant key on every root table**, with the RLS matrix rewritten to scope operator
   policies by it rather than by `is_operator()` alone. Every one of the roughly thirty
   policies, and the SECURITY DEFINER projections, which currently answer "is the caller
   an operator" and would have to answer "an operator of WHICH agency".
2. **An answer on the statutory position.** Each agency is its own registry under
   Chapter 7 with its own § 1812.533(b)(1) exposure, its own fee schedule, its own
   assignment log and its own complaint contacts — several of which this schema holds as
   single values today. The claims register in particular is one register for one
   business; a sentence another agency publishes is their claim, not ours.
3. **An answer on what we become.** Holding another agency's household health records
   makes this business their processor, which reopens COUNSEL q4 (the HIPAA posture) as
   a different question from the one it is now, and brings CCPA service-provider terms
   with it.

None of that is work to start today. What matters today is that nobody builds a feature
on the assumption that it is already true, and that the `/people` screen is understood
for what it is: a grant of access to **everything on this deployment**.

### Migrations do not reach production by themselves — found 7 December 2026

Nothing deploys them. A person runs `db:migrate` with the production connection string,
and until T70 nothing anywhere reported whether that had happened for a given release.
This table said "thirty-one migrations applied" from the day the database was
provisioned; core is on fifty-eight.

That gap is probably closed — the public build's claims gate queries live tables and has
been passing — but "probably" is the wrong state for the question "does the schema this
build was compiled against exist", and the failure it hides is silent: CI runs against
its own fully migrated database, so a build expecting a table a migration has not created
compiles, deploys, and fails on the first request that touches it.

`/api/health` on CCN-external now answers it. The body carries a `migrations` key with
the applied count and, when the deployment is behind, the first five missing file names
— and the route answers **503** rather than reporting it in a body nobody reads. Check it
after every deploy that ships a migration:

```
curl -s https://<the site>/api/health | jq .migrations
```

**Migrations 0032–0058 need confirming against production, and 0057 and 0058 need
applying if they are not there.** The funnel writes to `site_events` and the review
request to `review_requests`; the first fails quietly by design (a lost measurement must
never take a page down) and the second fails loudly at the operator, which is correct
and is still a broken screen.

### What the work order got wrong, and where it is recorded

Three places, each noted in the code rather than here:

- **R21's own regex** (T44) does not match one of the four sentences T56 lists —
  "negotiate the rates", with a determiner in between. The list is the authority; the
  regex beside it was a sketch.
- **T57 calls the new invariant I13**, which has been in use here since the surety-bond
  rule was folded into I9. It is **I18**.
- **T47 names four service-failure kinds**; the schema's enum has five, and they are not
  the same four. The enum is what `recordServiceFailure` writes.

And one thing the work order asked for that turned out to be the wrong shape: T43 binds
*"before we refer anyone, we inspect their licence"* to inspections EXISTING, and a
pre-launch roster has none because it has nobody on it. A universal binds to the absence
of a counterexample — which is also exactly what § 1812.528 requires.

## Repository visibility — a decision, with an order

All three repositories are public. No secrets, a fictional seed, both destructive
commands guarded; that part is clean. The exposure is the **migration history**, which
narrates which statutory factors were understood and when, alongside the row-level
security policy text — a reader can see exactly which gates were added late and what
each one was found to be missing. The remediation commit messages in this programme are
more candid still.

The recommendation is to make all three private before counsel's answers land. **The
order matters, and getting it wrong takes both sites down:**

1. CCN-Registry and CCN-external flip free. Neither is a dependency of anything.
2. CCN-core cannot flip first. It is a pinned git dependency installed over https with
   no credentials — which is stated in both `ci.yml` files as the reason no token is
   needed anywhere. Making it private breaks `npm ci` in both GitHub Actions workflows
   and both Vercel builds, in that order, within minutes.
3. So core needs a read-scoped token in four places first — `GITHUB_TOKEN` is not enough
   for a cross-repository private dependency — and the `git config … insteadOf` step in
   both workflows has to carry it. Or move core to GitHub Packages, which the comment in
   both `ci.yml` files records as having been attempted and abandoned: the npm scope must
   match the repository owner, and the package was never published there.

**Decided 2 December 2026: all three stay public for now, to be made private later.**
Recorded here rather than left as a standing recommendation, so the next reader does not
re-raise it as an open question — and so the steps above are the plan when it happens
rather than something to work out then.

Two things follow from the decision while it holds:

- Commit messages are part of the exposure, not just the code. This programme's are
  candid about which gates did not bind and for how long, which is the right way to write
  them and is readable by anyone.
- Going private is not a retraction. A repository that has been public has been cloned,
  and the history goes with the clone — so the decision to flip later is about what is
  published from then on, not about what has already been read.

`restructure/workspaces` was merged to `main` on 2026-11-06; `main` is the workspace
layout and the branch is gone. `vercel.json` at the repository root sets the build
command and output directory, so the deployment does not need a Root Directory set in
the dashboard — if Vercel ever disagrees, setting it to `apps/registry` is the fallback
and nothing else has to change.

---

## What six parallel audits found and what is still open — 8 December 2026

Six read-only audits ran against all three repositories: core invariants, the claims
register, security and RLS, performance, schema and data integrity, and console
operability. What they found divided cleanly, and the division is the useful part.

**They found almost no live confidentiality break.** Every portal path scopes through
RLS, the partner projections leak nothing, the four-audience matrix is real, and the
auth code is better than most. What they found instead was a recurring shape: a rule
this codebase states in a comment, enforced by a test that could only see one instance
of it. 0034 predicted that a table-wide grant on `cases` would re-open the door codes and
said `CCN-core/tests/rls.test.ts` would catch it; the assertion read one grantee and the migration
that did it granted to another role. 0040 wrote "a trigger is a second opinion: without
the GRANT the statement is refused before any trigger is consulted" one line below the
grant that broke it, and the test beside it required the surplus privilege.

Applied: migrations 0061, 0062, 0063 and the register changes, all live on production
(62 applied, 0 pending). What follows is what was found and deliberately not done.

### Needs a decision or a credential, not code

**CCN-external connects as the schema owner, which holds `rolbypassrls`.** The console
was fixed — 0040/0045 created `ccn_console` (`NOBYPASSRLS`), `mint-console-password.mjs`
gave it a login, and every read goes through it. The public platform never got the
equivalent, so RLS on the four-audience surface rests on `asPortalUser` dropping
privilege inside the process, and the control on that is a test that greps `lib/` for
`await getDb()` against a ten-entry allow-list. One new module added to that list with a
plausible reason runs with RLS bypassed.

`scripts/sql/app-role.sql` says this cannot be done yet because `ccn_app` has no DELETE
and the portals delete from `sessions`. **That note is stale**: 0040:67 is `GRANT DELETE
ON TABLE sessions TO ccn_console`, which is precedent for exactly the narrow grant it
says is missing. The work is `ALTER ROLE ccn_app WITH LOGIN`, a password minted the way
the console's was, `DATABASE_URL` on the external project pointed at it, and the three
session deletes moved behind a `SECURITY DEFINER` function so the prohibition on granting
`ccn_app` DELETE stays intact. That is a deployment change with a new environment
variable, so it is yours.

**`RESEND_API_KEY` and `MAIL_FROM`, on both projects.** Unchanged and still the only
thing stopping anybody signing in. Resend verifies a DOMAIN, not a business name.

### Core — found, not fixed

**I12 holds only at the instant of publication.** `trg_bench_eligible` fires on
`published_shortlist_items` writes and there is no trigger on `providers`, `credentials`
or `households`, so every precondition it checked can be revoked afterwards and nothing
in SQL notices. `appears_available` on `v_shortlist_items_client` is expiry-only — a
soft-deleted or never-filed required credential produces no row, so `NOT EXISTS` is true
and the view says available — and `blocked_provider_ids` is absent from it entirely. The
household's insert policy on `shortlist_requests` checks bench membership rather than
eligibility, which 0013's own header says is there to stop exactly this.

The fix is one `SECURITY DEFINER` boolean predicate, `provider_referable_to_case(provider,
case)`, called by the bench trigger, by the view's advisory column, and by a new
validation trigger on `shortlist_requests` — so every surface answers one predicate
instead of three approximations of it. `SECURITY DEFINER` is load-bearing there:
`lapsed_required_credentials()` is invoker-rights, so under a household's claim inside a
`security_invoker` view it reads zero credential rows and returns "eligible". 0059's
`partner_availability()` is the pattern to copy.

**Assertions about the running schema are made by reading migration files.**
`CCN-core/tests/events.test.ts` checks the `site_event_name` vocabulary, "declares no column for
an address, an agent or a referrer" and "refuses the public role any read" by
`expect(sql).toMatch(...)` over 0057's text. `ALTER TABLE site_events ADD COLUMN
user_agent text` in a later migration leaves all three green. `CCN-core/tests/continuity.test.ts`
states the rule: "read out of the catalogue rather than out of the migration file,
because the file is what was written and the catalogue is what is running."

Related: `site_events.field` is constrained by SHAPE (`^[a-zA-Z][a-zA-Z0-9_]{0,40}$`) and
not by `ABANDON_FIELDS`, and nothing ties `field` to `name = 'inquiry_abandoned'`. Both
are enforced in TypeScript by `readSiteEvent` and the writer is the unauthenticated role.

**`cases.fee_pct` is bounded (0061) but not compared to the posted schedule.** The
seven-day embargo and the immutability-after-delivery guards defend a `max_fee_pct` that
constrains no charge: `max_fee_pct` appears only in the migrations that define and freeze
it. The cross-table rule — a fee may not exceed the schedule in force on the day it
attaches — needs a trigger and the "in force" reading 0026 already defines for
`rate_ranges`. It deserves its own migration.

**No sweep requires `REVOKE EXECUTE ... FROM PUBLIC` on a definer**, and two definers have
no caller check at all: `document_filed_by_provider(d, pr)` takes the provider as an
argument and never compares it to `current_provider()`, and
`household_has_live_chapter_7_case(h_id)` is the same shape. Both are boolean oracles
over unguessable uuids, so the practical yield is confirming a pairing you already
half-know — reported because the fix is one line each and they are the only unguarded
definers in the schema. All 38 do carry `SET search_path = public`; 0061 added the sweep
that keeps that true.

**`current_role_name()` is the one claim never cross-checked against a row.** 0014
hardened `current_household()`, `current_provider()` and `current_partner()` into
`SECURITY DEFINER` lookups that join the membership table, with the stated reason that it
is "the one bug class that turns a scoped leak into an unscoped one". The role claim was
left out of that pass, and `is_operator()` is built on it — `FOR ALL USING
(is_operator())` on all 43 tables. Nothing request-reachable spoofs it today because every
call site builds claims from the session's own rows. Related and worth doing with it:
`CCN-core/src/db/client.ts` puts `request.jwt.claims={"ccn_role":"operator"}` into the pool's libpq
startup options. Supavisor drops it (measured 6 Dec 2026), so it is inert on this
deployment and makes "operator" the connection default on any direct Postgres — local
dev, `DIRECT_URL`, a self-hosted instance.

**The drizzle mirror has drifted** and `CCN-core/tests/schemaParity.test.ts` compares table and
column names only. `CCN-core/src/schema/portal.ts` declares `consents.kind IN ('photo',
'testimonial', 'case_study')` — three values; 0052 permits nine. Harmless today because
no `drizzle-kit` generates DDL from it, and it is a stale copy of a statutory vocabulary
sitting where a reader will trust it.

**`fee_schedule_deliveries.delivered_at` is a calendar date in a `timestamptz`**, written
as `$3::date` and read back as `delivered_at::date`. Both sides are the session TimeZone,
which is UTC today because nothing sets one — so it round-trips correctly by coincidence.
The moment any connection sets `America/Los_Angeles` the two disagree and the § 1812.527
"before the interview" date moves by a day. `CCN-core/src/testing/sqlClock.ts` exists for this bug
class and its rules match only `now()`-derived spellings, so a cast on a column slips
past. There are no columns typed `timestamp` rather than `timestamptz`; this is the one
pointing the other way.

Lower: `households.status` is dead, unconstrained and has drifted three ways;
`disclosures.written_method` and `nurse_disclosure_method` are free text inside a
compliance export; `cases.rate_band_low`/`rate_band_high` are never written, so
`rateVsBand` is a permanently dead match signal; the migration runner wraps each file in
one transaction, so `CREATE INDEX CONCURRENTLY` is structurally impossible (fine at this
size, and worth knowing before the first large table).

### Performance — found, one fixed

0063 fixed the one that was an index. The rest, ranked by the auditor:

The cost model first, because it changes every ranking: `consoleDb` wraps every logical
query in `withRole`, which is a transaction — `pool.connect`, `BEGIN`, `SET LOCAL ROLE`,
two `set_config`s, the statement, `COMMIT`. **Six round trips per query.** So an N+1 in
the console costs 6N.

- **`getToday` runs 8 serial transactions, ~48 round trips, in front of every console
  screen** (the layout awaits it for the nav badge).
- **`standingOn` re-screens every live case one at a time**, two full table scans per
  case, twice per save.
- **`integrity()` issues one transaction per audit entity on every `/audit` render.**
- **One audit-write transaction per household, in a loop, on `/measure` and `/partners`.**
- `screenCase` and `getProviderWithStanding` run independent statements serially on
  separate connections (24 round trips for four statements).
- `coverage_gaps` is read with no case narrowing, so its index is unusable and the RLS
  predicate runs a function per row.
- `recentWrites` scans the `at DESC` index through the reads to find the writes.
- `/portal/provider/[id]` opens four transactions and fetches credentials twice for one
  card. `publishBench` inserts shortlist items one at a time. `/pro` serialises two
  independent transactions on a comment that is wrong about why.
- **Nothing in either app is wrapped in `Suspense`**, so the registry's nav badge gates
  every page's HTML.
- `/care` is `force-dynamic` and ships a client chunk for a page with no per-request data.
- `documents` reads claim an index access path that does not exist.

Constraint on all of it: nothing per-user, per-session or from the four portals may be
cached, and no guard query, permission check or audit write may be dropped to save a
round trip.

### Console and copy — found, not fixed

- Several remedies name files the second operator does not have: "see DEFERRED.md",
  "`LAUNCH.md` has the step", "somebody runs `db:deploy`". A second operator is not a
  second deployer — no repository, no Vercel login, no terminal. The variable names are
  the actionable half; the filenames only help somebody who already has the repo.
- `/audit`'s empty state explains a demo seed that does not exist on that deployment, to
  an operator asking who read a household's record before a complaint.
- Opening a redacted document navigates the tab to raw JSON on a blank page, with the
  back button as the only way out — and `Documents` could render redacted filenames as
  plain text rather than links in the first place.
- Server-action errors return the first Zod issue as free text beside the submit button,
  so a twenty-field form refuses with one sentence and nothing is `aria-invalid`. The
  live region (shipped) covers announcement; tying the message to its field does not.
- `PROMISE` in `claimLiterals.mjs` matches `within (?:the |a |an )?(?:hour|day|…|\d+)`, so
  "within three California business days" on `/terms` is scored practice and cleared by
  the file pragma — the one thing a pragma is documented as never doing. Spelled-out
  numerals belong in that pattern, and the § 1812.5095(f) deadline belongs in the
  register bound to `disclosures`.
- `/pricing` says "The schedule we post sets the most we may charge" and nothing is
  posted; `/terms` and the homepage state the fee structure with no gap marker while
  `/pricing` marks it correctly. `fee.household-fixed-pct` is registrable now —
  `cases.fee_charged_to` already carries the CHECK.
- `/how-it-works`'s FAQ interpolates `claimText(...)` into a prewritten answer, so a
  withdrawn claim leaves "Yes.  Anyone whose required credential has lapsed…" — an
  affirmative answer with nothing behind it, still in the page's `FAQPage` JSON-LD.
- Ten call sites pass a raw `pg` error object to `console.error`. `DatabaseError.detail`
  carries `Failing row contains (…)` — the whole row — and
  `tests/noSecretsInLogs.test.ts` matches the literal SOURCE of the argument, so a
  variable named `err` passes whatever it holds. No trigger is reachable today: every
  violable CHECK on a PII table is closed in Zod first. The rule is that an error
  crossing into a log is summarised, never serialised.
- The console magic link travels in a query string, so it reaches the platform access log
  — a different log with different retention from the function log the no-secrets test
  governs. Well mitigated otherwise (15-minute TTL, single use, `Referrer-Policy:
  no-referrer`). `/invite/[token]` in external has the same property in the path.

### The ratchet

`--claims-max` went 144 → 139 by registering three claims and rendering them where six
paragraphs had been typed by hand. The audit measured, by applying pragmas to a scratch
tree and re-running R21, that **65** is reachable — 79 further sentences — mostly on
`/pricing` (14), `/how-it-works` (11) and `/` (9), and mostly dependent on registering
`fee.household-fixed-pct` and surfacing `model.no-registration-fee` on `/pricing` and
`/apply`. Of the 65 that would remain, the two largest clusters —
`/pro/documents` (8) and `/enquire` (7) — want rewording rather than registration.

---

## The performance audit, applied — 9 December 2026

Fourteen findings plus five smaller ones. The cost model under all of them, which is the
part worth keeping: every `consoleDb().query` is a `withRole` transaction — connect,
BEGIN, `SET LOCAL ROLE`, two `set_config`s, the statement, COMMIT. **Six round trips per
logical query.** So an N+1 in the console costs 6N, and four reads awaited in sequence
cost twenty-four where the same four in a wave cost six. That is why almost every fix
below is about serialisation rather than about SQL.

That overhead is not waste to be optimised away. `withRole`'s own comment records a
6 December 2026 measurement that Supavisor drops libpq startup `options` and the startup
packet's `statement_timeout`, so `SET LOCAL` inside a transaction is the only place a
ceiling can be set and relied on. Hoisting the role switch or the `set_config` calls out
of the transaction would cut round trips and lose both the RLS posture and the timeout.
Nothing below does that.

### Applied

- **`getToday`** — ~48 round trips in front of every console screen, because the layout
  awaits it for one integer in a nav badge. Two waves now.
- **`rosterRows`** — three independent reads, in parallel.
- **`standingOn`** — `screenCases` reads the shared rows once, so a save on a provider
  standing on five cases is four statements rather than forty-two.
- **`getProvidersWithStanding`** — `/cases/[caseId]` was twenty transactions and twenty
  pooled connections for five rows. Three statements now, with one audit row per
  provider preserved.
- **`integrity()`** — up to 168 sequential round trips on `/audit`, chunked to four.
- **Per-household audit writes** on `/measure` and `/partners` — batched by `auditReads`,
  same rows, 25 to a statement.
- **`audit_log_writes_idx`**, **`audit_log_entity_id_idx`** and the three partial
  `documents_*_visible_idx` — core 0063 and 0065, all live.
- **`coverage_gaps`** — narrowed by case id so `coverage_gaps_case_date` is usable. The
  ids are read unfiltered rather than reusing the live-case list, so gaps on ended cases
  still appear: reusing it would have been a behaviour change dressed as an optimisation.
- **`/pro`, `eligibleProviderIds`, `shortlistFor`, `register`, the health route** —
  independent top-level siblings, now parallel.
- **`publishBench`** — one `unnest WITH ORDINALITY` insert, which shortens the critical
  section of a write that `published_shortlists_one_live_per_case` serialises.
- **Suspense** — the nav counts and the readiness banner stream; the shell flushes
  without them. The guard stays blocking because it redirects.
- **`/care`** — `fieldStyle` moved out of a `'use client'` module. Measured: 764 B of
  route JS and 107 kB first load before, 206 B and 106 kB after.
- **The operator photograph** — `width`/`height` so the page does not jump.

### Two findings where the repository was right and the audit was not

Worth recording, because both were confidently argued.

**`/care` and the CSP nonce list.** The audit found three `force-dynamic` marketing
routes missing from `PER_REQUEST_PREFIXES`. Two were real. The third was `/care`, and
`CCN-external: tests/csp.test.ts` caught the addition on its first run with a test named
"keeps /care out of the strict list, and this is the trap" — `/care/[service]/[area]` is
prerendered by `generateStaticParams`, so noncing the prefix would have dropped ten
pages' structured data. The reasoning now lives in `CCN-core: src/csp.ts` beside the list
rather than only in a consumer's test.

**`/care` and `force-dynamic` itself.** The audit called it "a page with no per-request
data and no client component". It reads `searchParams` for its GET form and redirects on
them, so the declaration is correct and the comment above it already says so. The client
chunk half of that finding was real and is fixed.

### Not applied, and why

- **`DATABASE_POOL_MAX`** — decided and measured; see the section at the end of this file.
- **Combining the four nav count queries into one statement** was listed here as a
  thing not done, on the grounds that it would put the definition of "pending" in two
  places. Measuring the pool changed the balance and showed a shape that costs
  nothing: compose the combined statement FROM each module's own predicate rather
  than restating them. Done — see the pool section at the end.
- **`inquiries_household_idx`.** `CCN-core: migrations/0050` creates it `IF NOT EXISTS`
  with a partial clause, and `0024` already created that name without one — so the
  statement is a no-op and the partial index does not exist. Not a performance problem,
  because the full index covers everything the partial would. It needs a rename if the
  smaller one is wanted, and it reads as though it is already there.
- **`marketingPagesServeWithoutADatabase`** in external's health route is a hardcoded
  `true`, not a check. The claim holds, but not for the reason the name gives: `/pricing`
  and `/care/[service]/[area]` both read `rate_ranges`, and they serve without a database
  because `CCN-external: lib/rates.ts` returns `[]` rather than throwing and both are ISR. The honest
  version is "marketing pages degrade to their empty state without a database", derived
  rather than asserted.
- **The fonts.** `app/globals.css` names Spectral, Libre Franklin and IBM Plex Mono first
  in each stack and nothing loads them — no `next/font`, no `@font-face`, no font file in
  either app. So every visitor gets Georgia and the system stack. That is the best
  possible performance outcome and it is probably not what anybody chose. A design
  question, not a performance one: `next/font/google` if those faces are meant, or drop
  them from the stacks so the CSS says what the site looks like.

### Still open

`/measure` fans out eight panels and renders nothing until the slowest returns; a
`Suspense` per `<Section>` is the right shape once there is a reason. `recentWrites`,
`documents` and the `/portal/provider/[id]` card each have a narrowing the new indexes
now make worth doing. None of them is costly today.

### The pool ceiling — decided, 9 December 2026

**`DATABASE_POOL_MAX` stays at 16.** The question was whether to raise it, and measuring
it answered something more useful than yes or no.

`apps/registry/tests/poolDemand.test.ts` counts how many `withRole` transactions are in
flight at once, which is what decides pool demand — a transaction holds a connection for
its whole length. Measured:

| | before | after |
|---|---|---|
| the signed-in layout, on all sixteen screens | 11 | **8** |
| a primary and four alternates | 20 | **3** |
| one page view on `/cases/[caseId]` | — | **16, against a ceiling of 16** |

And that last figure is with five of that page's ten reads simulated. One page view on
the densest screen asks for more than the pool holds.

**Why that is a queue and not yet an error.** The seventeenth transaction waits for the
first, and these finish in milliseconds. It becomes an error only when the queue outlasts
`connectionTimeoutMillis`, which is ten seconds. For one or two operators it will not.
The margin is nil, though, and `poolLimits` records what saturation looked like before
that timeout existed: a page that never finished, no error, no log line, nothing in the
audit trail.

**Why raising the ceiling is the wrong lever, which is the actual finding.** The pool is
per serverless instance, and concurrency on Vercel comes from the NUMBER of instances
rather than the size of each one's pool. So `max` multiplies by instance count at the
pooler — which has connection limits of its own that this deployment does not own and
cannot see. Doubling it to buy headroom for one screen spends a shared budget to fix a
local problem, and when that budget runs out the symptom appears on every other request
instead of this one.

So the lever is demand, and it was pulled where it was free:

- **The four nav counts are one statement.** They were four separate transactions for
  four integers, under every screen in the console. `lib/queries/queues.ts` composes
  them — and composes them from each module's own exported predicate rather than
  restating the four WHERE clauses, because a combined query that restated
  `state = 'submitted'` would be a second place "pending" is decided and the two would
  agree right up until somebody changed one. `tests/queueCounts.test.ts` asserts the
  composed answer equals the four separate answers over a database that has moved, and
  that the predicates are imported rather than retyped. Sabotage-verified.
- The provider reads on `/cases/[caseId]`, from twenty concurrent connections to three.

**The assertion is a ratchet, not a target.** `poolDemand.test.ts` pins the number where
measurement put it, so the next fan-out that pushes it up fails in CI rather than at two
in the morning. It also asserts `max` is still 16, so raising the ceiling to make the
ratchet pass has to be an argument somebody makes rather than a number somebody nudges.

**What would actually buy headroom, if it is ever needed.** The layout's remaining eight
are six from `getToday` and one each from `queueCounts` and `schemaState`. `getToday`
computes the whole Today screen — the roster, every live credential and three case
queries — and the layout wants one integer from it. On `/today` that is shared, because
it is `cache()`d on `ctx`; on the other fifteen screens it is the badge's cost alone.
Making that badge cheap means giving `totalActions` its own cheap definition, and three
of its seven buckets are eligibility — so it is a real piece of work and a second place
the buckets would be defined. Worth doing when there is a third operator, not before.
