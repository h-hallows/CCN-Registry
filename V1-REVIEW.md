# CCN — V1 review

Date: 2026-11-05. Covers all three repositories at `CCN-core cf4b1d3`,
`CCN-Registry 5fea97c`, `CCN-external 3199b38`. Four parallel hostile reviews plus a
first-party pass; every finding below was reproduced before it was acted on.

Not legal advice.

---

## 1. Can this go live?

**The code can. The business cannot yet, for two reasons that are not engineering.**

| Blocker | Who clears it |
|---|---|
| The § 1812.533(b)(4) nurses' registry disclosure and the § 1812.5095(d) provider notice are **drafts**. Spec § 12 closes: they "must be reviewed before any referral is made under them." | Counsel |
| The § 1812.533(b)(4) complaint contacts document is **`unfilled` and empty** — there is no text at all. | A business fact nobody has supplied |
| The trading name (counsel questions 7) blocks every marketing page. | Counsel |

Until the first two clear, **no referral may lawfully be made**, so the operator console
cannot be used for its primary purpose. That is a larger constraint than "the marketing
pages are gated" and it is the headline of this review.

The deployment itself is healthy. Everything is pushed, every suite is green, and the
public site correctly serves a holding page that names nothing.

### To bring the marketing pages up

Three variables in Vercel, then redeploy (`NEXT_PUBLIC_*` is inlined at build time):

- `NEXT_PUBLIC_LEGAL_NAME` — the registry's name **as filed**. This is a fact, not the
  DBA counsel is holding.
- `NEXT_PUBLIC_PHONE` (or `NEXT_PUBLIC_STREET`) — § 1812.533(b)(2) wants the name plus
  one of them.
- `DATABASE_URL` — currently unset, so the portals and live rates are down.

Optional: `NEXT_PUBLIC_OPERATOR_NAME`, which puts a real person's name on the partner
acknowledgement. Unset, it omits the name rather than printing a placeholder.

---

## 2. What the review found, and what was done

Eleven defects were found and fixed in this pass. Each was reproduced first.

### Critical

**A household could read any provider's record in the registry.**
`shortlist_requests_household_insert` checked that the *shortlist* belonged to the
household and never that the provider was **on** it. Migration 0007 then treated the
presence of such a row as proof of a relationship and granted SELECT on the whole
`providers` row — including `providers.notes`, the operator's diligence record.
Reproduced: a household with no sight of a provider gained their name, phone, licence
number and notes in one statement. I12 says an ineligible provider must not reach the
client "and the reason must not reach them either"; the reason is written in `notes`.
It also let a household put an unscreened provider — possibly `do_not_refer`, possibly
on their own blocked list — into the operator's pending queue. **Fixed in core 0013**,
in both halves: the policy requires the provider be on that shortlist, and the helper
proves it through `published_shortlist_items`, which only the operator writes.

**Session takeover via the invite link.** `/invite/[token]` was a bare GET that wrote
the session cookie unconditionally, without checking who was signed in. One top-level
navigation to someone else's invite link silently signed you in as them — and the
household profile autosaves, so the next thing typed (the door code, the 3am routine)
would have been written into the attacker's household under their own claims. RLS
cannot help: the claims are legitimately theirs. **Fixed**: the route refuses when a
different person holds a live session, and leaves the invite unconsumed.

### High

- **I11's physician gate was skipped** by changing `care` without `status` — an active
  companion case could become skilled nursing with no ordering physician. Fixed.
- **The § 1812.533(b)(4) gate read only the newest disclosure**, flag defaulting to
  false. A second referral on the same case silently removed the gate. Fixed; any
  outstanding disclosure now blocks, and it fails closed.
- **`forEligibilityCheck` never dropped the owning role**, so the one documented escape
  hatch bypassed row-level security rather than acting as operator. Fixed.
- **Self-service sign-in was broken entirely.** `/login` wrote an invite naming no
  subject, violating the CHECK — households and providers for some time, every role
  after 0012. Nobody could log in except by operator-issued link. Fixed, with a test
  that runs the statement against the real constraint.

### Medium

- **A draft disclosure was shown as settled text.** `isDeliverable` grades every
  statutory text and only the footer consulted it, so the household's documents screen
  rendered the *empty* complaint-contacts document as a "Read it" panel containing
  nothing — a required disclosure presented as existing and saying nothing. Fixed; both
  document screens check, and say plainly what the position is.
- **Metadata advertised while the page was withheld.** Every title read
  `PENDING_LEGAL_NAME`, each page served its real marketing description under a body
  saying the site is not published, and the home page emitted `LocalBusiness`
  structured data naming the sentinel. Fixed and verified live.
- **Two timezone bugs**, both observable daily: the fee schedule decided "in force"
  from a UTC date, showing a schedule live up to eight hours early on the screen that
  exists to make the § 1812.527 embargo auditable; and the schedule window used
  `current_date`, silently dropping *tonight's* coverage gaps from late afternoon
  Pacific — including the overnight block. Both use California's date now.
- **Both column guards were deny-lists with gaps.** A household could set its own rate
  band, rewrite its ADL needs or soft-delete its own case; a provider could declare any
  specialty, which is shown to households beside verified credentials. Both inverted to
  allow-lists, so a column added later is refused by default.
- **Revocation did not stick** — accepting an invite cleared `disabled_at`. **Nobody
  could sign out**; `endSession` was written at the start and called from nowhere. Both
  fixed.
- Feedback could be double-submitted; a case with two disclosures rendered every
  document twice with duplicate keys; the household's credential view was a deny-list
  of one. All fixed.

### Performance

`getPortalSession` ran two to three times per authenticated request (a five-table join)
and is now deduplicated per request, as is the health probe. `/pro` read the provider
row twice. Seven indexes added for access patterns the portals actually use. `/refer`
was dynamic with nothing request-dependent.

---

## 3. Known gaps, deliberately not closed

These are judgement calls for the business, not oversights.

1. ~~**No document storage.**~~ **Closed.** Core migrations 0015–0017. The bytes live in
   Postgres behind the same row-level security as everything else, the database checks
   the recorded SHA-256 against them, and a document is append-only apart from
   redaction — which drops the file and keeps the row, the digest and the reason,
   because append-only cannot un-leak a document filed against the wrong family.
   Retention is deliberately unbounded while COUNSEL question 4 is open. Invoices and
   the LTC claim packet remain absent and the screen still says so: both are downstream
   of payments, which counsel question 3 blocks.
2. ~~**No mail provider.** Notifications write a row and log a line; sign-in links print
   to the server log.~~ **Closed.** `@h-hallows/core/mail` refuses to print in
   production however it is asked, so an unconfigured deployment says signing in is
   unavailable rather than leaking a bearer credential into a log drain. Needs
   `RESEND_API_KEY` and `MAIL_FROM` set, and `MAIL_FROM` needs a verified domain — which
   needs the trading name.
3. ~~**No file upload.** Credential submissions take a URL, not a file.~~ **Closed.** A
   provider hands in the document itself and the registry holds it. 0017 constrains
   which document a submission may point at — the column 0015 added was unconstrained
   by the 0008 policy, which is the write-to-read pattern arriving through a column
   added later.
4. ~~**The console is thinner than the platform** — 37 tests to 221. It also has no
   screen to publish a bench to a household or to see a household's request, so the
   portal request loop has no operator half; and `referrals.outcome` is displayed but
   written by nothing, so an engagement can never be recorded as started.~~ **Closed.**
   `recordReferralOutcome` writes the outcome and starts the engagement clock; the bench,
   the request queue and the feedback view give the loop its operator half; and portal
   access is issued from the console, which nothing did before — so every portal built in
   W6–W11 was unreachable to everyone. 91 tests.
5. ~~**The console's authorization check is one predicate short.** `getOperator()`
   verifies a session row exists but checks neither `users.role` nor `disabled_at`,
   while `users` and `sessions` are shared across all four audiences and both
   applications. Not exploitable today — the console's only session issuer gates on
   `OPERATOR_EMAILS` and the portal uses a different cookie and token table — but it
   is one shared host or one future entry point away from mattering.~~ **Closed** —
   `getOperator()` and `consumeMagicLink` both check `role` and `disabled_at`.
6. **The statutory texts live only in CCN-external**, yet the console is what delivers
   them. ~~The referral transaction never consults them, and
   `disclosures.statutory_version` is a column default rather than the version actually
   used — so the compliance record cannot prove which wording was delivered.~~ **Half
   closed, and the better half.** Core 0018 lets a disclosure point at the copy of the
   statement that was actually sent, which the operator attaches when recording the
   delivery — a document with a digest the database checked against its own bytes,
   rather than a version number that is hand-bumped and drifts from the text it names.
   Attaching it is optional: some statements go out by post and nobody scans the copy,
   and requiring one would make the choice an unrecorded delivery or a fabricated
   document. The screen says plainly which of the two a record is.

   Still open: the texts themselves are in the wrong repository, and moving them into
   `@h-hallows/core` would let the referral transaction stamp the version it used as
   well. That move has to carry the I9 copy-lint's `content/statutory/` exception with
   it, which is the part worth doing carefully rather than in passing.
7. **"Private duty nursing"** is the industry search term and the I2 copy lint bans
   "duty". Rephrased rather than weakening a statutory gate; worth a counsel
   conversation before anyone changes the ruleset for SEO.
8. **The crossed pages' local claims need a local reader.** They stick to facts that
   are structurally true, and no specific regulation, statistic or timing was invented.
   Each carries `reviewedOn`. Someone who knows the Westside should read them before
   they go live — under § 1812.533(b)(1) a wrong local detail on a public page is a
   misleading-advertising problem.

---

## 4. The structural lesson

Migration 0008 closed one instance of a pattern: a role could write a row, and other
code read the presence of that row as proof. The reviews found the same pattern live in
four more places — a household-written `shortlist_requests.provider_id` proving a
relationship, a partner-written `inquiries.partner_id` proving ownership, a delivery row
proving delivery of mutable content, and a `published` flag proving live consent.

Two things let the original survive review, and both recurred:

1. **A test asserted the bug.** `rls.test.ts` had *"provider role: INSERT INTO
   credentials for themselves succeeds"* inside a describe block named *"a provider
   uploads, the operator verifies"*. A green suite said the rule held. The test guarding
   the critical finding above was a tautology for the same reason — it computed its
   expected set with the same predicate as the policy.
2. **A `NOT NULL` looked like a control.** It made the naive statement fail, which is
   not the same as refusing the action.

The practical consequence: **negative assertions must be proved to fail.** Several tests
in this pass now construct the bug and check the gate catches it.

### 4.1 The third variant, found 2026-12-02

Block A of the December remediation found the same pattern again, in its purest form so
far: **a control that is present, correct, tested, green, and never reached.**

`disclosures.nurse_disclosure_required` was added by migration 0004 as
`NOT NULL DEFAULT false`. `assert_nurse_disclosure` (0013) refuses a case reaching
`active` while any disclosure on it is required-and-undelivered — § 1812.533(b)(4), the
one disclosure that must precede care. That trigger was correct, had a test, and had
never once fired, because nothing in the system had ever set the column. 0018 turned the
guard into an allow-list of six delivery fields, so INSERT was the only chance, and the
single `INSERT INTO disclosures` in the product names six columns, none of them this one.

The test could not have caught it. It wrapped its only assertion in
`if (live.nurse_disclosure_required)` — false for every row in the database — and
swallowed the rest in two `.catch(() => undefined)` calls. That is variant 1 above
("a test asserted the bug") with the bug being the absence of an input.

Three more in the same block had the same shape. I12's wording is "no override exists,
for any role", and `published_shortlist_items` carried no trigger at all:
`providers.status = 'do_not_refer'` was read by **no SQL anywhere in the schema**, and
`households.blocked_provider_ids` only in TypeScript. `referrals.disclosure_id` is
`NOT NULL REFERENCES disclosures(id)` and proved that *a* disclosure existed, not that it
was this case's — variant 2, a foreign key looking like a control. And every Chapter 7
gate keyed on the care type while Chapter 7 attaches to the nurse, so an RN referred for
overnight newborn care was outside three statutory obligations at once.

The practice that catches this class, added to the two above: **break the production code
in a named way and watch the test go red, and read the message it fails with.** Fifty-odd
sabotages across Block A. Four stayed green on the first attempt, and each one was a real
gap in the test rather than a redundant control:

- a `/\.focus\(\)/` source scan matched text that `if (false && …)` had disabled;
- a seed assertion was being satisfied by the test file's own fixtures rather than by the
  seed;
- the § 1812.524 check duplicated in the app had no test on its *wording*, so deleting it
  left the suite green and the operator reading a raw plpgsql exception;
- and one that *should* be green: with the null case stated explicitly, `IS DISTINCT FROM`
  no longer carries any weight, so weakening it changes nothing. A sabotage that stays
  green is a question, not a verdict.

### 4.2 The one underneath all of them, found 2026-12-02

Block B set out to invert the connection's default claim, on the premise that
`is_operator()` being permanently true is what keeps the four-role matrix from binding.

The first test written for it returned a row, and the reason is a level below the claim:
**the role both applications connect as bypasses row-level security outright.** On the
embedded PGlite it is `postgres`, `rolsuper = true`. On the deployed Supabase database,
checked against it, `rolsuper = false` and `rolbypassrls = true`. Either exemption means
no policy on any table applies — FORCEd or not, claim or no claim.

So `FORCE ROW LEVEL SECURITY` on forty tables, the policy matrix, `is_operator()`,
`current_household()`, the ninety-odd assertions in `CCN-core: tests/rls.test.ts` —
all of it is
real, correct, and does not constrain the connection the console makes. The only thing
that makes any of it bite is `SET LOCAL ROLE ccn_app`, which drops to a role with neither
exemption, and until this week that was the portals and nothing else.

This is the same failure as every entry in § 4 and § 4.1, one layer deeper: a control that
is present, correct, tested and never reached. The difference is what was missing. There
was no test asserting that the role the matrix is asserted under is a role the matrix can
constrain — the one assumption every other test in that file rests on. There are three
now, and core `INVARIANTS.md` I16 carries the table of what is actually protected.

The fix is infrastructure, not a migration: an application role that does not bypass, its
GRANTs, and a different `DATABASE_URL`. `ccn_app` cannot be it as it stands — the console
writes to tables it has no GRANT on, `sessions` among them, and adding `DELETE` to that
role is forbidden by the invariants file. It needs a third role between the two, verified
against the live console rather than inferred. Until then the console's authorization is
`requireOperator()` and the policy matrix behind it is defence in depth that is switched
off for that connection.

---

## 5. Numbers

| | |
|---|---|
| CCN-core | 39 migrations, 599 tests |
| CCN-external | 783 tests, 40 routes |
| CCN-Registry | 485 tests, 19 routes |
| CI | every suite runs twice — in-memory PGlite and a real Postgres 16. **Red in all three repositories for a fortnight; see § 4.5.** |
| Deployed | Supabase through Vercel; both `/api/health` endpoints answer `ok: true`, 39 migrations live (the endpoint reports the count and a fingerprint, not the names — § 4.7) |

CI previously ran only against PGlite, a WASM build that has already differed in ways
that mattered: a nested transaction that works pooled deadlocks single-connection, and a
TRUNCATE lock-ordering bug appeared only there. The layer carrying the legal position
was never exercised on the engine it ships on. It is now — and § 4.5 is about the
fortnight in which that sentence was true of the configuration and false of the runs.

### 4.5 CI was red in all three repositories, and nobody looked

Found 2 December 2026, by reading the run history for an unrelated reason.

| Repository | Last green before | Consecutive failures | Failing step |
|---|---|---|---|
| CCN-core | 2 December, 10:40 | 11 | Tests against Postgres 16 |
| CCN-external | before 17 November | ~15 | Typecheck |
| CCN-Registry | before 17 November | ~15 | Typecheck |

**Two independent causes, both of the same kind.**

The applications' was one line in `package-lock.json`. `package.json` was bumped through
nine core releases; the lockfile's `resolved` field kept naming the 17 November commit,
`c1a3337`, whose version is 0.1.30. `npm ci` obeys the lockfile. So CI installed a core
from a fortnight earlier and failed at **Typecheck** with dozens of missing exports —
naming the symptom, four steps after the step that reported success. Local runs were
green because `npm install` updates the tree without necessarily rewriting `resolved`.
The deployments were unaffected: Vercel resolves from `package.json`, which is how
`/api/health` reported thirty-nine migrations from a build whose lockfile pointed at
twenty-six.

Core's was a test written against the wrong engine. The exempt-roles assertion added in
Block B hardcoded `['postgres']` — the connection role on PGlite and on Supabase, and
not the one in CI's `postgres:16` service or the Docker development instance, both of
which run as `ccn`. So it failed on the one engine it existed to cover.

**The same sentence has now been true here twice.** The long comment above the
`git config` step in both `ci.yml` files records the first occurrence: a plain YAML
scalar ending in a colon meant GitHub could not parse the workflow, so for weeks every
push reported a red run with zero jobs, and every invariant this project describes as
"enforced in CI" was enforced on somebody's laptop. That was found, fixed and written up
at length. A fortnight later the claim was false again by a different mechanism, and the
write-up did not help, because what the write-up produced was a correct workflow file
rather than anybody looking at a run.

What changed: both applications assert the **installed tree** against the pinned tag
(`tests/corePin.test.ts`), a CI step of the same shape runs before the lint and the
typecheck so the run names the cause, and bumping the pin is now an `npm install` rather
than an edit to `package.json`.

What has not: **nobody is watching the runs.** Both failures lasted weeks and both were
found by looking once, for something else. That is the gap, and it is not a code change.

**Green again**, on each repository's latest commit: core at 3 December 02:05 UTC,
CCN-external at 02:10, CCN-Registry at 03:49, every step of every job including
`Tests against Postgres 16` — the step that had been red in core for eleven consecutive
runs. Recorded with times because "CI is green" is a claim about a moment, and the whole
of § 4.5 is what happens when it is repeated after it has stopped being true.

### 4.6 Two backfills that could not run, and the database that noticed

Found the same afternoon, by running the suite against the Docker Postgres to confirm the
fix above.

`applyMigrations` raised *"disclosure record is immutable; only the delivery fields may
be set"* — a sentence no test was asking for. Two migrations backfill a column on a table
that refuses UPDATEs:

- **0027** adds `disclosures.for_provider_id` and fills it from the timeline.
  `disclosure_guard` (0018) is an allow-list of six delivery fields. The same file
  brackets its *second* backfill in a trigger stand-down, 75 lines below the one that had
  none.
- **0033** adds `timeline_entries.authored_by_role` and fills it from `author`.
  `trg_tl_append_only` is `deny_mutation()`, the oldest guard in the schema.

Both passed everywhere, and the reason is the one this document keeps writing down in
other words: **a row-level trigger on zero rows never fires.** PGlite is fresh every run.
CI's Postgres service is fresh every run. The Supabase database was fresh when the
migrations were applied to it. The only database in this project with any history is the
Docker development instance, and a backfill is for databases with history — so a backfill
that only works on an empty one only works where it is not needed. What it would have
cost is a restore from backup, a second environment from a dump, or applying 0027 a week
late.

`CCN-core: tests/migrationBackfills.test.ts` reads the guarded tables out of `pg_trigger`
and refuses the next one. On its first run it flagged a third statement, 0014's
`UPDATE testimonials`, which is not a backfill at all but the body of
`unpublish_on_revoked_consent` — so function bodies are stripped, `DO $$ … $$` is not,
and that distinction is itself asserted.

Two more fixtures were loose in the same way and only a real Postgres said so: core's
"counts for the caller, not for the owner" borrowed an arbitrary other household with an
unordered `LIMIT 1` and sometimes got one that owned drift of its own, and the console's
unlogged-referral fixture borrowed an arbitrary disclosure off the case and tripped core
0028's "a disclosure belongs to its own case" gate. Both write their own fixtures now.
Three tests in this programme have failed because a `LIMIT 1` with no `ORDER BY` returned
a different row on a different engine.

### 4.7 What two live walkthroughs of the deployments found

Found 2 December 2026, by driving both deployed sites as a visitor rather than reading
either repository. Nothing below came out of the source; each item was found by asking
the deployment and then traced back to a file.

**What held.** The console's authentication boundary held on every one of its twenty-one
routes. Every protected URL returned an opaque 3xx to `/login` with no body — no partial
render, no flash of layout, none of the five navigation badge counts — checked both by
the landed URL and by a manual-redirect fetch that reported no body at all. `/documents/
not-a-uuid` is refused before the lookup, so a malformed id never reaches the database.
On the public platform the portal, provider and partner surfaces all 307, an invite token
goes to `/login?error=invite`, `/portal-file/...` answers 401 with `noindex`, and the
unguarded API verbs answer 405 with empty bodies. No stack trace, no framework debug
output, no database message, no operator content anywhere on either host.

**`/api/health` was publishing the schema, and some of this project's own defects.**
Thirty-nine migration filenames, to anybody, unauthenticated. The route's comment called
itself "deliberately thin — driver, reachability, and which migrations are applied", and
the third of those is not thin here, because the filenames in this project are English
sentences. `0015_documents.sql` and `0034_the_door_code_travels_with_live_work.sql` name
the data; `0003_rls.sql` and `0012_partner_portal.sql` name the authorization model; and
`0013_close_write_to_read_escalation.sql`,
`0030_an_ineligible_provider_cannot_reach_a_bench.sql` and
`0036_the_gate_claimed_to_fail_closed.sql` name defects this codebase has shipped, which
is a list of the classes of bug worth trying against it. Writing a migration name as a
sentence is a good habit that turned the one public endpoint into a reading list.

It now returns a count and a twelve-character fingerprint over the names, so two
deployments can be compared without either of them describing its schema.
`tests/health.test.ts` asserts the shape of the public body — no filename, no
configuration key, nothing about any person — with the planted cases that make those
negative assertions mean something. The same route also returned `connectionVariables`,
the whole environment presence map, on any database failure: names and booleans, never
values, every name already public in this repository, which is why it looked harmless.
It meant the first outage would publish the deployment's configuration surface at the
moment nobody was watching. It is logged now. A `ConfigError` still names in the body the
one variable that is actually wrong, because that is a fact about the error rather than
an inventory.

**The login page announced its own breakage to anybody who asked for it.**
`/login?error=mail` rendered "this deployment has no mail provider configured" and named
`RESEND_API_KEY` and `MAIL_FROM`. Nothing checked whether it was true: the banner was
driven entirely by the query string, so any passer-by could make the console say it was
broken and how. It now asks `mailConfigured()`. `?sent=1` and `?error=link` stay
query-driven, which is correct — they are facts about the request that was redirected
here, and that is the only kind of thing a query string can honestly carry. The rule is
that distinction, not the parameter.

**The public platform printed its own environment variable names to households.**
`/pricing` and `/privacy` both mark the facts nobody has decided yet, which is right and
argued at length in `CCN-external/lib/feeSchedule.ts` — an invented percentage is a price quoted by a
deployment default. Each placeholder also named the variable that fills it, on the stated
reasoning that "anybody looking at the deployment knows what to do". That reasoning is
about a deployer, and these are the two most public pages on the site: a household
looking for the fee § 1812.527 requires us to post read `NEXT_PUBLIC_FEE_PCT`, and a
Californian exercising a right to see what is held about them was given
`NEXT_PUBLIC_PRIVACY_REQUESTS` as the address to send it to. The names were never secret
— the repository is public — so this is about audience, not confidentiality. The pages
still say what is missing and who may decide it; the names moved to `/api/health`, which
exists to report deployment facts. `CCN-external: tests/configurationNames.test.ts`
enforces it across everything that renders, catching both the literal and the shape that
actually got through: the name was a field on a data object, so grepping for
`NEXT_PUBLIC_` found nothing on either page.

**The console's authentication boundary is opt-in and had no backstop.** There is no
`middleware.ts` anywhere in the repository. Each of the nineteen pages under `app/(app)/`
and the two file-serving route handlers calls `requireOperator()` itself, and the layout
calls it again. Coverage is total, which is why every route above held — and it is an
opt-in guard, so the first page added under `(app)` that forgets the call ships
unprotected, serves registry data to the public internet, and nothing says a word. The
boundary would still be correct, tested and green everywhere it had been written.

`tests/routeGuards.test.ts` now refuses that. Every route file is either guarded or on an
allow-list of four public routes, each with the reason it may be public written beside
it; the list is checked for stale entries, nothing public may import the query layer, and
a planted case fails if the predicate stops matching. Sabotage-verified twice — a guard
removed from the audit page, and a new unguarded page added under `(app)` — each naming
the offending file and nothing else.

**Not middleware, and deliberately.** Middleware would make the default deny, which is
the stronger shape, and it cannot do it honestly here: sessions live in the database and
middleware cannot reach the database, so the most it could check is that some cookie is
present. A guard that admits anybody holding any cookie, sitting in front of pages that
would otherwise be open, is a control that looks like the real thing — which is the
failure this whole document is about. The test refuses the unguarded page before it
deploys instead, and the calls stay where they are, where they also supply the audit
context every query takes.

**Two smaller things from the same sweep.** `X-Powered-By: Next.js` was returned on
`/login`, the one page of the console the public internet sees; `poweredByHeader: false`
is now set, and the shape is worth noting — the header block in `next.config.ts` was
chosen and correct, and the one header nobody chose is the one that talked. And there was
no `not-found.tsx` or `error.tsx` anywhere under `app/`, so a mistyped URL served Next's
unstyled default on a host that otherwise carries this company's name. CCN-external had
already been fixed for exactly this and documents it; the console had it too.

**And one thing the suite could not catch.** The schema fingerprint was first written in
`app/api/health/route.ts` and exported from there so the test could reach it. 501 tests
passed. `tsc --noEmit` passed. `next build` refused the file outright: a route module may
export the HTTP verbs and a short list of config fields, and nothing else. It is in
`lib/schemaFingerprint.ts` now. The build step is in CI for this reason, and this is the
second time in two days that the thing which caught a defect was a step somebody might
reasonably have thought redundant.

### 4.8 All three Chapter 7 documents are undeliverable, and the console cannot know it

Found in the same walkthrough, by following what the public pages promise a household.
**This one is not fixed, because the fix is a decision rather than a change.**

Two `/care/<service>/<area>` pages tell the public, in terms, that the complaint contacts
arrive before care does: "Their addresses and phone numbers are in the written notice you
get before care starts", and "You will get that document, with the complaint contacts on
it, before the first shift." The second is also emitted as `FAQPage` JSON-LD.

In `CCN-external/content/statutory/`, `complaint-contacts.ts` has an empty address and
telephone for both the District Attorney and the Department of Consumer Affairs, so
`contactsComplete()` is false and its status derives to `unfilled`.
`nurses-registry-disclosure.ts` and `provider-notice.ts` are both `status: 'draft'`,
pending counsel questions 8 and 19. `isDeliverable` refuses all three. So of the five
Chapter 7 texts, the two verbatim § 1812.5095(f) ones are deliverable and **the three
that § 1812.533(b)(4) and § 1812.5095(d) require are not**: a nursing household today
gets neither the residence disclosure nor the complaint contacts, and a provider gets no
notice. The portal degrades honestly — it says the wording is with the lawyers and names
the citation, which is the right way to be absent — but the public pages promise the
document, and the promise is the statute's rather than marketing's, so softening the copy
would be the wrong repair.

**TWO CORRECTIONS TO WHAT THIS SECTION FIRST SAID**, both in the direction of the system
being better than the write-up claimed. They are left in rather than edited out, because
the first draft was written from the schema and the second from the code, and the
difference between them is the whole lesson.

It said the delivery record was "a flag derived from a row that exists". It is not.
`markNurseDisclosureDelivered` takes a date and a method from the operator, refuses a
referral Chapter 7 does not reach, refuses a second write, writes a timeline entry naming
the provider and an audit row — a proper attestation, and it was built precisely because
core 0027 armed a gate the console could not otherwise satisfy. The derived thing is
`nurse_disclosure_required`, which is the flag saying the obligation EXISTS, and deriving
that is correct: a flag the caller sets is a flag the next caller forgets.

And it said the problem was that the console "cannot ask whether the document is one the
platform would render". The sharper fact, found by looking for the writer rather than
reading the schema: **`complaint_contacts_sent_on` had no writer at all.** The column
arrived with migration 0004, is named in 0018's allow-list of settable delivery fields,
and `CCN-external/lib/documents.ts` reads it to label the household's § 1812.533(b)(4)
panel `delivered` or `due`. Nothing in either application ever wrote it. So that panel
read "due" for every household from the day it was built, and no sequence of operator
actions could have changed it. The column, the trigger permitting the write, and the
screen reading it all existed. The write did not. The same shape as the two empty
registers and as the nurse-disclosure flag nothing set for years.

**The decision, now taken.** The attestation reading, not the refusal reading. The
statute requires the disclosure to be made and names no channel; refusing a referral
because our portal will not serve a counsel draft would be the software inventing a
prohibition, and it would stop the business on a judgment that belongs to the operator
and their lawyer. So the residence-disclosure path is unchanged, and the complaint
contacts got the writer they never had.

With one line drawn, and it is a fact rather than an opinion: **`unfilled` blocks a
delivery record and `draft` does not.** The complaint contacts' text is an empty string,
so nobody can have handed that document to anybody by any means, and a record saying they
did is false on its face — `markComplaintContactsDelivered` refuses, before it opens a
transaction, because the answer does not depend on the row. A draft has text, and whether
to give a household an unapproved text is not arithmetic the software can do. Core's
`STATUTORY_STATUS` (v0.11.0) carries the statuses to where the console can read them, for
exactly the reason `STATUTORY_VERSIONS` is there, and `hasTextToDeliver` is deliberately
not called `isDeliverable`, because CCN-external has a function of that name meaning the
stricter thing. `CCN-core: tests/statutoryStatus.test.ts` asserts that `complaints` is the
ONLY blocked document, so widening the block becomes a visible change in what the product
refuses rather than a status edit.

**What makes filling the contacts in actually work.**
`COMPLAINT_CONTACTS_DOCUMENT.status` is derived from whether the addresses are present, so
`CCN-external: tests/statutory.test.ts` fails the moment counsel supplies them, naming
core — and the console's form appears by itself, which is asserted in
`tests/complaintContacts.test.ts` against `complaintContactsPanel`, a named decision
rather than a ternary in the page. That assertion is the one that matters here: a control
gated on a condition nobody can reach is this project's most repeated defect, and one
that stays hidden after the condition clears is the same defect with the sign flipped. The
writer's successful path cannot be reached today by any input, so it is tested with
`hasTextToDeliver` mocked — otherwise the fix for an unwritten column would be another
untested writer.

**And the rule, so the next one fails loudly.**
`tests/deliveryColumns.test.ts` reads the settable-field list out of `disclosure_guard`
itself and asserts that something in `lib/domain` writes each one. The allow-list is an
allow-list so that a column added later is refused until somebody names it on purpose —
and naming it is a promise that an operator can set it. Sabotage-verified by removing the
new writer, which turns the suite red naming `complaint_contacts_sent_on`: the rule would
have caught the original defect on the day the column was added.

**What is still counsel's, and unchanged.** The two addresses themselves, and questions 8
and 19 on the wording of both drafts. Until the contacts exist, a nursing household gets
the residence disclosure (a draft, at the operator's discretion) and no complaint
contacts, and two crossed pages still promise them the document. That promise is the
statute's, so the repair is the contacts, not the copy.

### 4.3 The trap that has now been hit nine times

A test that reads source code finds the comment explaining the rule and reads it as the
rule being broken. Nine occurrences, the last four of them in this pass:

- `CORE tests/sectionLayout.test.ts` matched its own explanatory comment.
- `CORE tests/rls.test.ts`, scanning for a bare `SET request.jwt.claims`, would have
  matched the note above `UNSAFE_claimsSettingPersistsOnPool`, which quotes the thing it
  forbids.
- `EXT tests/marketing.test.ts` asserted `/portal-file/:path*` appears in the header
  matcher, and passed on the comment that names it as the thing that had been missing —
  after the route itself was deleted.
- `REG tests/statutoryFacts.test.ts`, checking that no date field is pre-filled, would
  have matched the note explaining which fields must not be.

**Strip comments before scanning. Every time.** `.replace(/\/\*[\s\S]*?\*\//g, '')`
and the `//` and `{/* */}` forms beside it. Four of the nine were caught by sabotage
rather than by review, which is the argument for sabotage in one line.

### 4.4 What a sabotage staying green actually means

Fifty-odd sabotages across this pass. The ones that stayed green were more useful than
the ones that went red, and they fell into three kinds:

1. **The test was wrong.** A seed assertion satisfied by the test file's own fixtures; a
   leak assertion that read a claim through the same call that overwrites it; a
   verbatim-text comparison against a copy in the same repository.
2. **The control was redundant.** `rate_hourly IS NULL OR` in a CHECK, where Postgres
   already passes a NULL. `authored_by_role = 'provider'` beside
   `authored_by_id = current_provider()`, where the id namespaces cannot collide today.
   Both are kept as documentation, and both now say in the code that they are.
3. **The sabotage was wrong.** A mutation that broke the SQL into a runtime error, so the
   test passed on an error rather than on the guard. A file whose write had not landed
   before the test read it, on a synced folder — a FALSE GREEN, which is the dangerous
   direction, and the harness now reads the file back before running.

A sabotage that stays green is a question, not a verdict. Three of those three answers
are different work.

---

## 6. Outstanding, in order

0. ~~What should the software do while the three Chapter 7 texts are undeliverable?~~
   Decided and built: the attestation reading, because the statute names no channel and
   refusing a referral over a counsel draft would be the software inventing a
   prohibition. `unfilled` blocks a delivery record — there is no document — and `draft`
   does not. The complaint contacts now have the writer they never had, and the form
   appears by itself when counsel supplies the addresses. See § 4.8.
1. Counsel: approve the two draft texts and supply the complaint contacts. **Blocks all
   referrals.**
2. Counsel: the trading name. Blocks all marketing.
3. ~~Set the three Vercel variables and redeploy.~~ Done. Supabase provisioned
   through Vercel and connected to both projects, `OPERATOR_EMAILS` set, thirty-one
   migrations applied, both sign-in links tested end to end. Two things worth keeping:
   a Vercel deployment snapshots its environment at build time, so adding a variable
   needs a redeploy; and Supabase's pooler presents a certificate from its own
   self-signed root, which Node has never heard of — the root CA ships in the bundle
   with `NODE_EXTRA_CA_CERTS` pointed at it, rather than turning verification off.
4. ~~Add `role` and `disabled_at` to the console's `getOperator()`.~~ Done.
5. ~~Point Vercel's Root Directory at `apps/registry`, then merge
   `restructure/workspaces` to `main`.~~ Merged. `vercel.json` at the repository root
   carries the build command and output directory instead, so the dashboard setting is
   a fallback rather than a prerequisite.
6. ~~Wire a mail provider.~~ Done, in code. Set `RESEND_API_KEY` and `MAIL_FROM` — and
   note that until they are set, **nobody can sign in to either application**, which is
   deliberate: the alternative was a sign-in link in the function logs.
7. ~~Decide on document storage.~~ Decided and built — see § 3.1.
8. Have someone local read the crossed pages before they go live (§ 3.8).

---

## 7. What a table-by-table audit found, 2026-11-12

Every table in the schema, checked against the code that reads or writes it. Five
tables were written by one half of the product and read by nobody, or read by one half
and written by nobody — and each one was a loop built at both ends that did not join
in the middle.

| | |
|---|---|
| `inquiries` | Written by the three public intake routes. **Read by nothing.** Today's "needs response" bucket reads `cases`, a step later, so a family who filled in the form arrived in a table no screen displayed. |
| `households`, `cases`, `providers` | **Written by nothing.** Every household and provider in the system came from the seed; the console could not onboard anybody, and the whole funnel downstream had nowhere to start. |
| `provider_applications` | Written by `/for-providers`. **Read by nothing.** |
| `fee_schedules`, `fee_schedule_deliveries` | **Written by nothing**, read by the provider portal — so neither § 1812.527 obligation could be met and `/pro/fee-schedule` was permanently empty. |
| `consents` | **Written by nothing**, read by `household_shares_outcome_with_partner()` — so no partner could ever see an outcome, and the partner screen promised otherwise in so many words. |

All five are closed: `/intake`, `/applications`, the § 1812.527 section on `/compliance`,
and consent on the case screen.

### 7.0 § 8 — recorded, unreadable, and partly unrecordable

`metric_events` has been emitted from eight places since the first commit and read by
nothing. Worse: `recordServiceFailure` and `recordMonthHours`, which `lib/metrics.ts`
names in its own header as the two series that decide whether the platform is worth
funding, had **no caller anywhere**. The seed wrote them so the tables would not look
empty. The running system never could, and every test passed, because there was nothing
to test.

Closed:

- `/measure` reads all three questions back. The funnel (where the work stops), the
  sources (whether the constraint is demand or capacity), capacity as concurrent cases
  held without a service failure, and leakage as billed hours per case per month.
- Both record functions now take an audit context and write inside the transaction that
  writes the measurement. A row naming the day a household did not get the care they
  expected is identifiable information about them; it was being written with no actor.
- `service_failure` is an audited entity in the household span (core 0022), so a missed
  shift turns up when someone asks what happened to this family.
- A test asserts every exported function in `lib/metrics.ts` has a caller outside the
  module. It found a third dead export immediately. Dead measurement code is
  indistinguishable from a measurement nobody takes.

Three defects the screen surfaced about itself, all fixed:

- The funnel's later steps exceeded its earlier ones, because `shortlist_generated`
  fires when the operator opens the match screen — an action she can skip. Conversion is
  therefore measured against enquiries arriving, never against the row above, and the
  count that skipped each step is a column of its own.
- "Held now" counted `status = 'active'` while every past month counted
  referred-and-not-ended, so the current month disagreed with the figure printed a
  hand's width above it. Held is now defined once, in one place, and stated on screen.
- Every leakage sparkline shared one vertical scale, so the tapering engagement — the
  one row the section exists for — rendered as six flat bars in the bottom quarter of
  the box.

### 7.1 `audit_log` — written from day one, and unreadable

This one was not a missing screen. `audit_log` has been written faithfully since 0001,
and the question § 3.8 exists for — **who looked at this household** — had no query
behind it.

`entity` is free text and every call site chose its own words, so the table held
`document` beside `documents` and `case` beside `cases`; a query for one silently missed
the other. Worse, `entity_id` did not mean the same thing twice. A read of a case's bench
went in as `('shortlist', caseId)` and a read of its documents as `('documents', caseId)`
— the entity naming one table, the id belonging to another. The pair was not a key into
anything.

That is the dangerous direction. Over-reporting is loud; under-reporting shows a short,
clean history for a household that was read all afternoon, and nothing distinguishes it
from one nobody touched.

Closed:

- `AUDIT_ENTITIES` in core is a closed set, each entity bound to its table and carrying
  the SQL that selects the rows of that table which are about a given household or
  provider. The union is the subject's span, and a row is on the trail when its
  `entity_id` is in it.
- The paths are curated, because they must be: `households` reach `providers` through
  `referrals`, and a provider is not "about" one household, so the foreign-key graph
  cannot be walked for this. The curation is checked instead of trusted — every table is
  either audited through an entity or listed in `UNAUDITED_TABLES` with a reason, and CI
  fails if a new table is neither.
- Each span fragment is executed against the seeded database and the ids it returns are
  asserted to be rows of its own table. A fragment selecting `case_id` where `id` was
  meant would return plausible uuids matching no audit row.
- Migration 0021 holds the same vocabulary as a CHECK, `NOT VALID`: the table is
  append-only because that is what makes it evidence, so the drifted rows stay as written
  and the constraint binds every insert from here on. A test asserts the SQL list and the
  TypeScript list are identical.
- The historical rows are still attributed, because the match is on the id alone — a
  `gen_random_uuid()` belongs to one row whatever the entity column says. Where the two
  disagree the trail marks the row and `/audit` counts it.
- `/audit` answers it three ways: by household, by provider, by actor. Reading a
  household's trail is recorded as a read of that household, so the audit screen is not
  the one place in the console you can look from without leaving a mark.

### 7.2 `assignment_log` — present, empty, and reading as compliance

Civil Code § 1812.529 asks a nurses' registry for permanent log sheets of every order
for nursing service and every assignment made from it — the patient and their address,
the attending physician, the nurse referred, the hour the order arrived, the dates of
service, the fee charged — and forbids false entries in them.

The table was created in core migration 0004 and **nothing ever inserted into it.** That
is the worst of the three states a statutory register can be in. An absent table is an
open gap. A written one is evidence. A present and empty one reads as compliance to
anyone who looks at the schema, while the shelf it stands for holds nothing — and it had
tests: it refused UPDATE, refused DELETE, demanded a note on a correction. All of them
passed against rows the test had inserted itself, which is why none of them noticed that
the application never did.

Closed in core v0.1.24–v0.1.27 and `/register`:

- The log sheet is part of what a referral IS. `makeReferral` writes it in the
  transaction that writes the referral, from one statement in core that the seed uses
  too, and `trg_assignment_logged` — a deferred constraint trigger — checks at COMMIT
  that it did. A Chapter 7 referral that reaches the database without its entry is
  rolled back, whether it came from the app, a script or psql.
- That makes four of the statutory fields into **referral preconditions**: the patient's
  name, the address care is given at, the date care begins, and the fee. Three were
  nullable and unchecked, so a nursing referral recorded without them was never lawful —
  it only looked complete. The match screen computes the blockers from the same list the
  transaction refuses on, and hides the referral form, because the operator gives the
  spoken disclosure out loud BEFORE recording it and a refusal that arrives afterwards
  leaves the act with nothing to show for it.
- `trg_assignment_aligned` refuses a sheet whose case or provider disagrees with the
  referral it points at. An append-only record of an assignment that did not happen as
  written is the false entry the section prohibits by name.
- Nothing invents a value. `feeBasisOf` returns null rather than falling back to the fee
  schedule's maximum: a maximum is what the registry may charge, not what it did.
- The three referrals made before the trigger existed are **not back-filled**. They show
  on `/register` as gaps, with the one honest remedy — file the entry now, from the
  household record, dated today — and the register states how many days after the
  assignment each entry was made.

Still written and never read, deliberately or not yet:

- `operator_notifications` — largely superseded by the specific queues (`/intake`,
  `/requests`, `/submissions`, `/applications`), which are better than one undifferentiated
  inbox. Worth deciding deliberately rather than leaving.
- `advertising_log` — § 1812.533(c). Untouched.
- `testimonials`, `rate_ranges` — front-door content with no operator screen.
- `coverage_gaps` — deliberately unread. See DEFERRED.md.

### And the geography did not line up

The public site sells Century City and West Los Angeles; the seeded roster covered the
San Gabriel Valley, and the two sets did not intersect at a single area. The matcher
compares a household's area to a provider's by string equality, so every enquiry sent
through the live form landed on a case with nobody eligible. Fixed in core v0.1.21.

Behind it was a real defect rather than demo data: the public forms submit slugs
(`santa_monica`), the roster holds what an operator typed (`Santa Monica`), and nothing
reconciled them. Converting an enquiry would have stored the slug — a household that
matches nobody, ever, on a case that looks correct on every screen, because an empty
shortlist is a legitimate answer and nothing distinguished the two. Core v0.1.20 holds
one vocabulary and both applications derive from it.
