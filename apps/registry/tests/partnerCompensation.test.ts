/**
 * T60 — nothing in this schema could pay a referral partner.
 *
 * § 1812.531 prohibits dividing fees with "any physician, surgeon, nurse, hospital,
 * patient, or their agents or employees". `COUNSEL.md` question 10 reasoned that
 * geriatric care managers are not enumerated; question 22 sharpens it, because they may
 * be — a care manager engaged by a family to recommend providers and oversee the
 * arrangement is plausibly acting as the patient's AGENT, which puts any compensation
 * flowing to them inside the bar. And the bar has no materiality element.
 *
 * SO THE ABSENCE IS THE CONTROL, and it is asserted rather than described. A partner
 * programme with no compensation mechanic is not a fee division; one with a dormant
 * `commission_pct` column is a feature somebody switches on in a quarter when revenue
 * is short, and the decision that it was lawful will have been made by nobody.
 *
 * This is the same shape as I6's assertion that no column anywhere deducts from provider
 * earnings, and the same shape as the rule that `reviews.provider_id` is absent rather
 * than nullable: a column that cannot hold the thing cannot be filled in by accident or
 * on purpose.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { seededDb } from '@h-hallows/core/testing';
import type { DbHandle } from '@h-hallows/core/db';

const APP = join(import.meta.dirname, '..');

let db: DbHandle;
beforeAll(async () => { db = await seededDb(); });

/** The words a compensation column would be called, in any table. */
const MONEY_TO_A_PARTNER = [
  'commission', 'kickback', 'finder', 'finders_fee', 'referral_fee', 'revenue_share',
  'rev_share', 'payout', 'bounty', 'spiff', 'rebate', 'incentive',
];

describe('the schema', () => {
  it('has no column that could pay a partner', async () => {
    const rows = await db.query<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND (${MONEY_TO_A_PARTNER.map((w) => `column_name LIKE '%${w}%'`).join(' OR ')})
        ORDER BY table_name, column_name`);
    expect(
      rows.map((r) => `${r.table_name}.${r.column_name}`),
      'a column that could hold compensation to a referral partner. § 1812.531 has no '
      + 'materiality element, and COUNSEL.md q22 asks whether a care manager is the '
      + "patient's agent — which would put any such payment inside the bar.",
    ).toEqual([]);
  });

  it('has no money column on the partner tables at all', async () => {
    /*
     * Wider than the word list, and narrower in scope: on the two tables that are ABOUT
     * partners, any numeric column that looks like money is a finding regardless of what
     * it is called. A `partner_amount` would pass the list above.
     */
    const rows = await db.query<{ table_name: string; column_name: string; data_type: string }>(
      `SELECT table_name, column_name, data_type FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name IN ('referral_partners', 'partner_users')
          AND data_type IN ('numeric', 'money', 'integer', 'bigint')
        ORDER BY table_name, column_name`);
    const suspicious = rows.filter(
      (r) => /amount|fee|pct|percent|rate|total|paid|owed|value/i.test(r.column_name),
    );
    expect(
      suspicious.map((r) => `${r.table_name}.${r.column_name} (${r.data_type})`),
      'a money-shaped column on a partner table',
    ).toEqual([]);
  });

  it('keeps the partner tables about attribution rather than about money', async () => {
    // What they ARE for: who sent the work, and what came of it. That is the thing the
    // console's /partners screen reads, and it carries no figure.
    const rows = await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'referral_partners'`);
    expect(rows.length, 'the referral_partners table is missing').toBeGreaterThan(2);
  });
});

describe('the console', () => {
  it('has no screen or action that pays a partner', () => {
    /*
     * The source half. A column is the thing that would persist it; an action is the
     * thing that would do it, and one could exist against an external system with no
     * column here at all.
     */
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

    const offenders: string[] = [];
    for (const file of files) {
      const code = readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*(\/\/|\*).*$/gm, '');
      for (const word of ['commission', 'revenueShare', 'referralFee', 'payout', 'kickback']) {
        if (new RegExp(`\\b${word}`, 'i').test(code)) {
          offenders.push(`${file.replace(APP, '')}: ${word}`);
        }
      }
    }
    expect(
      offenders,
      'the console names partner compensation somewhere. COUNSEL.md q22 is unanswered '
      + 'and § 1812.531 has no materiality element.',
    ).toEqual([]);
  });
});

describe('the question is recorded', () => {
  it('is in COUNSEL.md, as a blocking question', () => {
    /*
     * The work order's own "Verify" for T60. A control that exists only as the absence
     * of a column is a control the next person removes by adding one, so the reason has
     * to be written where somebody looks before building a partner programme.
     */
    const counsel = readFileSync(join(APP, '..', '..', 'COUNSEL.md'), 'utf8');
    expect(counsel).toMatch(/1812\.531/);
    expect(counsel, 'the agent-of-the-patient reading is not recorded')
      .toMatch(/patient's AGENT|patient&rsquo;s AGENT|the patient's agent/i);
    expect(counsel, 'the physician endorsement on the live site is not mentioned')
      .toMatch(/physician endorsement/i);
  });
});
