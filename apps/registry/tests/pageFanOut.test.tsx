/**
 * Every console screen renders, and the policy matrix hides nothing from it.
 *
 * WHAT THIS CLOSES. The console's eighteen pages each load their panels with
 * `Promise.all` over several query functions, and not one of those call sites was covered
 * by any test in any engine — they are server components, and until T12 this suite could
 * not render one. One unit test caught the single fan-out that happens to live in a query
 * module (`measureForCase`), and that was the whole of it.
 *
 * It matters because of the direction this fails in. Every console statement now runs as
 * `ccn_console` with the operator claim, so a missing GRANT or a table the operator
 * policy does not reach returns ZERO ROWS rather than an error: the screen renders, the
 * panel says "none", and nothing is logged. A blank panel on a screen nobody has opened
 * yet is the quietest possible failure, and this project's own write-ups keep arriving at
 * it from different directions.
 *
 * TWO FAILURES, AND ONLY ONE OF THEM IS QUIET. This was measured rather than assumed.
 * Revoking a GRANT from `ccn_console` does not return zero rows — it raises `permission
 * denied for table …`, so the page throws and the first assertion below catches it.
 * Dropping an operator POLICY raises nothing at all: the rows simply are not there, the
 * screen renders, and the panel says "none". That is the quiet one, and it is what the
 * comparison is for.
 *
 * HOW THE DETECTOR WORKS, and why it is not a list of expected strings. Each page is
 * rendered twice: once as the console does it, and once with the role drop removed so
 * the queries run as the owner, which on this database bypasses row-level security
 * entirely. The owner is the baseline for what there is to see, and the two renders are
 * compared BYTE FOR BYTE. That needs no per-page fixture, survives a page being
 * redesigned, and names the page when it fails.
 *
SIZE, NOT BYTES, AND THE AUDIT SCREEN IS WHY. Seventeen of the eighteen screens render
 * byte-identically on the two handles. `/audit` does not, and legitimately: reading the
 * audit log is itself an audited event, so the second render of that page sees the row
 * the first one wrote. Its two renders match in size and differ in content, which is
 * exactly what a page that records being looked at should do.
 *
 * So the comparison is the size of the render. That is the signal a hidden table moves —
 * measured: dropping one policy takes `/audit` from 7132 bytes to 6480 and `/measure`
 * from 32335 to 31238, while the owner's render of each stays where it was. The cost is
 * that a hidden row replaced by an empty state of exactly the same width would pass, and
 * the planted case below is what keeps the signal honest.
 *
 * An earlier version compared counts of empty-state panels instead. It was vacuous: the
 * busiest screen renders no empty panels at all, so it compared zero with zero, and the
 * sabotage that should have failed it passed. That is how this was found.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { DbHandle } from '@h-hallows/core/db';
import { seededDb } from '@h-hallows/core/testing';

/** Flipped below to render the same page as the owner instead of as the console. */
const mode = vi.hoisted(() => ({ dropRole: true }));

vi.mock('@/lib/consoleDb', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/consoleDb')>();
  return {
    ...actual,
    consoleDb: async () => {
      if (mode.dropRole) return actual.consoleDb();
      // The owner's handle: no SET LOCAL ROLE, so no policy applies. This is what the
      // console used to run on, and it is the baseline for what there is to see.
      const { getDb } = await import('@h-hallows/core/db');
      return getDb();
    },
  };
});

/*
 * `requireOperator` reads a cookie through `next/headers`, which needs a request. The
 * question this file asks is what the DATABASE lets a signed-in operator see, so the
 * session is granted and the audit context is the one the query layer takes.
 */
vi.mock('@/lib/operator', () => ({
  requireOperator: async () => ({
    operator: { email: 'pages@ccn.test', displayName: 'Pages' },
    ctx: { actor: 'pages@ccn.test', ip: null, userAgent: null },
  }),
}));

let db: DbHandle;
let caseId: string;
let providerId: string;

beforeAll(async () => {
  db = await seededDb();
  const [k] = await db.query<{ id: string }>(
    `SELECT id FROM cases WHERE deleted_at IS NULL ORDER BY created_at, id LIMIT 1`);
  const [p] = await db.query<{ id: string }>(
    `SELECT id FROM providers ORDER BY created_at, id LIMIT 1`);
  caseId = k!.id;
  providerId = p!.id;
});

/*
 * `props: never` rather than a union of the four prop shapes. A function taking `never`
 * accepts every page component by contravariance — searchParams, params, or nothing —
 * which keeps this table from having to restate each page's signature and then drift
 * from it.
 */
type Page = {
  name: string;
  load: () => Promise<{ default: (props: never) => Promise<React.ReactElement> }>;
  props?: () => unknown;
};

/** Every page under app/(app). A new one not listed here fails the sweep below. */
const PAGES: Page[] = [
  { name: 'today', load: () => import('@/app/(app)/today/page') },
  { name: 'intake', load: () => import('@/app/(app)/intake/page') },
  { name: 'applications', load: () => import('@/app/(app)/applications/page') },
  { name: 'match', load: () => import('@/app/(app)/match/page') },
  { name: 'requests', load: () => import('@/app/(app)/requests/page') },
  { name: 'submissions', load: () => import('@/app/(app)/submissions/page') },
  { name: 'partners', load: () => import('@/app/(app)/partners/page') },
  { name: 'people', load: () => import('@/app/(app)/people/page') },
  { name: 'compliance', load: () => import('@/app/(app)/compliance/page') },
  { name: 'measure', load: () => import('@/app/(app)/measure/page') },
  { name: 'rates', load: () => import('@/app/(app)/rates/page') },
  { name: 'advertising', load: () => import('@/app/(app)/advertising/page') },
  { name: 'audit', load: () => import('@/app/(app)/audit/page'), props: () => ({ searchParams: Promise.resolve({}) }) },
  { name: 'cases', load: () => import('@/app/(app)/cases/page'), props: () => ({ searchParams: Promise.resolve({}) }) },
  { name: 'roster', load: () => import('@/app/(app)/roster/page'), props: () => ({ searchParams: Promise.resolve({}) }) },
  { name: 'register', load: () => import('@/app/(app)/register/page'), props: () => ({ searchParams: Promise.resolve({}) }) },
  { name: 'cases/[caseId]', load: () => import('@/app/(app)/cases/[caseId]/page'), props: () => ({ params: Promise.resolve({ caseId }) }) },
  { name: 'match/[caseId]', load: () => import('@/app/(app)/match/[caseId]/page'), props: () => ({ params: Promise.resolve({ caseId }) }) },
  { name: 'roster/[providerId]', load: () => import('@/app/(app)/roster/[providerId]/page'), props: () => ({ params: Promise.resolve({ providerId }) }) },
];

async function render(page: Page, dropRole: boolean): Promise<string> {
  mode.dropRole = dropRole;
  const mod = await page.load();
  const el = await mod.default((page.props ? page.props() : undefined) as never);
  return renderToStaticMarkup(el);
}

describe('every console screen renders as the console role', () => {
  it('the list covers every page under app/(app)', async () => {
    // A page added and not listed is a page this file silently stops protecting, which
    // is the shape of gap it exists to close.
    const { readdirSync, statSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { app } = await import('./paths');
    const walk = (dir: string): string[] => readdirSync(dir).flatMap((e) => {
      const full = join(dir, e);
      return statSync(full).isDirectory() ? walk(full) : [full];
    });
    const found = walk(app('app/(app)'))
      .filter((f) => f.endsWith('page.tsx'))
      .map((f) => f.split('app/(app)/')[1]!.replace(/\/page\.tsx$/, ''))
      .sort();
    expect(found).toEqual(PAGES.map((p) => p.name).sort());
  });

  it.each(PAGES.map((p) => [p.name, p] as const))('%s renders', async (_name, page) => {
    const html = await render(page, true);
    // A page that throws fails here; a page that renders an empty shell fails the floor.
    expect(html.length, 'rendered almost nothing').toBeGreaterThan(500);
  });

  it.each(PAGES.map((p) => [p.name, p] as const))(
    '%s renders the same size for the console as for the owner', async (name, page) => {
      /*
       * THE ASSERTION THIS FILE IS FOR. Same page, same database: once as the console
       * (dropped to `ccn_console`, operator claim) and once as the owner, which bypasses
       * row-level security. Any difference is rows the console cannot read — a table the
       * operator policy does not reach, and the kind of thing that shows as a blank panel
       * rather than as an error.
       */
      const asConsole = await render(page, true);
      const asOwner = await render(page, false);
      expect(asConsole.length, `${name} renders less for the console than for the owner,`
        + ' so the policy matrix is hiding rows from it').toBe(asOwner.length);
    });

  it('the screens do show data, so the comparison is not comparing nothing', async () => {
    // Equality would also hold if every page rendered an empty shell on both handles.
    let total = 0;
    for (const page of PAGES) total += (await render(page, true)).length;
    expect(total, 'the eighteen screens together rendered almost nothing')
      .toBeGreaterThan(100_000);
  });

  it('and the comparison notices when a policy stops reaching a table', async () => {
    /*
     * THE PLANTED CASE, and it runs every time rather than having been done once by hand.
     *
     * `service_failures` carries exactly one policy — `operator_all` — and the measure
     * screen lists its rows. Dropping it is the quiet failure in its purest form: no
     * error is raised, the console's render simply gets shorter, and the owner's does
     * not. If this ever stops failing, the comparison above has stopped being able to
     * fail with it.
     */
    const measure = PAGES.find((p) => p.name === 'measure')!;
    const before = await render(measure, true);

    await db.query(`DROP POLICY operator_all ON service_failures`);
    try {
      const hidden = await render(measure, true);
      const owner = await render(measure, false);
      expect(hidden, 'dropping the policy raised an error instead of hiding rows')
        .not.toBe('');
      expect(hidden.length, 'a dropped policy went unnoticed by the comparison')
        .not.toBe(owner.length);
      expect(hidden.length, 'the console should see less, not more')
        .toBeLessThan(owner.length);
    } finally {
      await db.query(
        `CREATE POLICY operator_all ON service_failures
           FOR ALL USING (is_operator()) WITH CHECK (is_operator())`);
    }

    // Put back, and the screen is the size it was — so this test leaves the database as
    // it found it for everything that runs after it.
    expect((await render(measure, true)).length).toBe(before.length);
  });
});
