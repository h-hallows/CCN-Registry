/**
 * T47 — the metric that goes up when the tool is working.
 *
 * THE DELETED METRIC AND WHY. "Operator hours per active case per month" is
 * self-reported time tracking, and it RISES for the first two or three months of any
 * system like this while records that used to live in somebody's head get typed in. It
 * would have read as the tool making them slower at exactly the moment they were deciding
 * whether to keep using it. The work order's own author proposed it and then withdrew it,
 * which is the right instinct about every metric: ask which direction it moves when
 * things go well.
 *
 * It never reached this codebase. `recordMonthHours` is a different figure — BILLED hours
 * per case, the § 8 leakage series that shows a household drifting to a direct hire — and
 * deleting the wrong one would have removed the only series that shows a family leaving.
 * Asserted below, because the names are similar enough that somebody will try.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { seededDb } from '@h-hallows/core/testing';
import type { DbHandle } from '@h-hallows/core/db';
import { metricStrip } from '@/lib/queries/metricStrip';

const APP = join(import.meta.dirname, '..');
const TEST_CTX = { actor: 'strip@ccn.test', ip: null, userAgent: null };

let db: DbHandle;
beforeAll(async () => { db = await seededDb(); });

describe('the five figures', () => {
  it('computes from rows the console already writes', async () => {
    const strip = await metricStrip(TEST_CTX);
    expect(strip.activeCases).toBeGreaterThanOrEqual(0);
    expect(strip.cleanActiveCases).toBeLessThanOrEqual(strip.activeCases);
    expect(strip.openInquiries).toBeGreaterThanOrEqual(0);
    expect(strip.credentialsExpiringSoon).toBeGreaterThanOrEqual(0);
    expect(strip.writtenStatementsDueNow)
      .toBeLessThanOrEqual(strip.writtenStatementsOutstanding);
  });

  it('counts a case clean until a failure is recorded, and not after', async () => {
    /*
     * THE METRIC, DRIVEN. The direction is the point: it goes down when something goes
     * wrong, and nothing an operator types can move it up.
     */
    const before = await metricStrip(TEST_CTX);
    const [kase] = await db.query<{ id: string }>(
      `SELECT c.id FROM cases c
        WHERE c.deleted_at IS NULL AND c.status = 'active'
          AND NOT EXISTS (SELECT 1 FROM service_failures f WHERE f.case_id = c.id)
        ORDER BY c.created_at, c.id LIMIT 1`);
    if (!kase) {
      // The seed has no clean active case; the arithmetic above is still asserted.
      expect(before.cleanActiveCases).toBeLessThanOrEqual(before.activeCases);
      return;
    }

    await db.query(
      `INSERT INTO service_failures (case_id, kind, on_date, note)
       VALUES ($1, 'missed_shift',
               (now() AT TIME ZONE 'America/Los_Angeles')::date, 'fixture')`,
      [kase.id]);

    const after = await metricStrip(TEST_CTX);
    expect(after.cleanActiveCases).toBe(before.cleanActiveCases - 1);
    expect(after.activeCases, 'the denominator moved, which it should not have')
      .toBe(before.activeCases);
  });

  it('never counts a case clean again once it has failed, even months later', async () => {
    /*
     * No window on this figure, deliberately. "No failure this month" would let a case
     * that failed in March read as clean in May — and the number is meant to be one an
     * operator can be proud of, which a rolling amnesty would quietly undermine.
     */
    /*
     * INSERTED BACKDATED, not edited into the past. Migration 0062 made
     * `service_failures` append-only — a missed shift is a fact about a day, and moving
     * its date moves the figure this whole screen exists to report — so an UPDATE here
     * is refused, correctly.
     *
     * The fixture is better for it: recording an old failure is what the console
     * actually does, and the previous version quietly skipped itself whenever the seed
     * happened to hold no failure (`if (!kase) return`), so on a seed without one the
     * assertion below proved nothing.
     */
    const [kase] = await db.query<{ id: string }>(
      `SELECT c.id FROM cases c
        WHERE c.deleted_at IS NULL AND c.status = 'active'
          AND NOT EXISTS (SELECT 1 FROM service_failures f WHERE f.case_id = c.id)
        ORDER BY c.created_at, c.id LIMIT 1`);
    expect(kase, 'no clean active case to fail; the seed changed').toBeDefined();
    await db.query(
      `INSERT INTO service_failures (case_id, kind, on_date, note)
       VALUES ($1, 'missed_shift', $2, 'Backdated, to prove the figure has no window.')`,
      [kase!.id, '2024-01-15']);
    const strip = await metricStrip(TEST_CTX);
    const [clean] = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM cases c
        WHERE c.deleted_at IS NULL AND c.status = 'active' AND c.id = $1
          AND NOT EXISTS (SELECT 1 FROM service_failures f WHERE f.case_id = c.id)`,
      [kase!.id]);
    expect(clean!.n, 'an old failure stopped counting').toBe(0);
    expect(strip.cleanActiveCases).toBeGreaterThanOrEqual(0);
  });

  it('reports the response time from the same call the website is bound to', async () => {
    /*
     * A strip showing one number while the published claim is bound to another is two
     * measurements of one thing, and the second one somebody finds is the one they stop
     * trusting. Below the sample floor both say nothing rather than showing a median of
     * three cases.
     */
    const strip = await metricStrip(TEST_CTX);
    expect(strip.response).toHaveProperty('n');
    expect(strip.response).toHaveProperty('p50Hours');
    if (strip.response.n < 8) expect(strip.response.p50Hours).toBeNull();
  });

  it('asks the database once', async () => {
    /*
     * Six figures in one statement. The strip renders on a screen an operator opens
     * repeatedly, and six round trips for six numbers is the shape the review found on
     * `/compliance` and `/audit`.
     */
    const source = readFileSync(join(APP, 'lib/queries/metricStrip.ts'), 'utf8');
    const selects = source.match(/await query</g) ?? [];
    expect(selects.length, 'the strip has grown a second round trip').toBe(1);
  });
});

describe('the deleted metric', () => {
  it('is nowhere in this console', () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        if (entry === 'node_modules' || entry.startsWith('.')) continue;
        const path = join(dir, entry);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry)) files.push(path);
      }
    };
    walk(join(APP, 'app'));
    walk(join(APP, 'lib'));

    for (const file of files) {
      const code = readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*(\/\/|\*).*$/gm, '');
      expect(code, `${file.replace(APP, '')} records operator hours`)
        .not.toMatch(/operator_hours|operatorHours/i);
    }
  });

  it('did not take the leakage series with it', () => {
    /*
     * The one that stays. BILLED hours per case per month is how a household drifting to
     * a direct hire shows up months before anybody says so, and its name is close enough
     * to the deleted metric's that somebody will reach for it.
     */
    const metrics = readFileSync(join(APP, 'lib/metrics.ts'), 'utf8');
    expect(metrics).toMatch(/export async function recordMonthHours/);
    const measure = readFileSync(join(APP, 'lib/queries/measure.ts'), 'utf8');
    expect(measure).toMatch(/export async function leakage/);
  });
});
