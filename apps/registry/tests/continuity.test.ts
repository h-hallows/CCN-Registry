/**
 * T59 — what the referring professional said about themselves, read by the one person
 * it was collected for.
 *
 * A FIELD NOBODY READS IS A FIELD THAT SHOULD NOT HAVE BEEN ASKED FOR. `continuity`
 * costs a care manager a decision on a form, and the only justification for that cost is
 * that the operator sees the answer when they pick the referral up — a professional who
 * is still the family's care manager in March is the person most likely to hear first
 * that a match is wrong, and the fourteen-day re-referral window is short. So the first
 * assertion here is simply that the console renders it.
 *
 * AND THAT THE CONSOLE NEVER WRITES IT. This is the half worth having a test for. The
 * field is a statement a professional made about their own relationship with a family,
 * recorded at the moment they made it. An operator who could edit it would turn it into
 * a record of what the registry believes, which is a different thing wearing the same
 * name — and the console has no business holding an opinion about somebody else's
 * engagement with their own client.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { CONTINUITY_LABEL, CONTINUITY_ROLES } from '@h-hallows/core/domain';

const APP = join(import.meta.dirname, '..');

function sources(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name === '.next' || name.startsWith('.')) continue;
      const full = join(dir, name);
      if (statSync(full).isDirectory()) { walk(full); continue; }
      if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(full);
    }
  };
  for (const dir of ['app', 'components', 'lib']) walk(join(APP, dir));
  return out;
}

const INTAKE = join(APP, 'app/(app)/intake/page.tsx');

describe('the operator sees what the professional said', () => {
  it('the intake screen reads the field', () => {
    const src = readFileSync(INTAKE, 'utf8');
    expect(src, 'the intake screen does not read referrer.continuity')
      .toContain('referrer.continuity');
  });

  it('and renders core\'s wording rather than a second copy of it', () => {
    /*
     * The same rule `CCN-external/lib/vocabulary.ts` is held to. Two copies of a label
     * map is how one surface says "I stay with it until the care is in place" and
     * another says "through placement" about the identical answer, and the operator
     * reading the second has no way to know they are the same thing.
     */
    const src = readFileSync(INTAKE, 'utf8');
    expect(src).toContain('CONTINUITY_LABEL');
    expect(src).toMatch(/from '@h-hallows\/core\/domain'/);

    const phrases = CONTINUITY_ROLES.map((r) => CONTINUITY_LABEL[r]);
    for (const file of sources()) {
      const text = readFileSync(file, 'utf8');
      for (const phrase of phrases) {
        expect(text, `${file} carries a second copy of "${phrase}"`).not.toContain(phrase);
      }
    }
  });
});

describe('and nothing in the console writes it', () => {
  it('no query updates referrer at all', () => {
    /*
     * `inquiries.referrer` holds what the sender told us: their name, their
     * organisation, the patient's initials, the consent they confirmed and when, and
     * now how long they stay involved. Every one of those is a record of somebody
     * else's statement at a moment in time. An UPDATE anywhere in this console would
     * make the whole block editable, and the consent timestamp is in it.
     */
    for (const file of sources()) {
      const text = readFileSync(file, 'utf8');
      expect(text, `${file} writes to inquiries.referrer`)
        .not.toMatch(/UPDATE\s+inquiries[\s\S]{0,200}?\breferrer\b/i);
      expect(text, `${file} writes a continuity value`)
        .not.toMatch(/set[\s\S]{0,40}continuity/i);
    }
  });

  it('and the vocabulary is nowhere retyped as a literal', () => {
    // A slug written out in this repository is a slug that drifts from the CHECK in
    // core migration 0059 the first time somebody adds a sixth.
    for (const file of sources()) {
      const text = readFileSync(file, 'utf8');
      for (const role of CONTINUITY_ROLES) {
        expect(text, `${file} hardcodes the continuity value "${role}"`)
          .not.toContain(`'${role}'`);
      }
    }
  });
});
