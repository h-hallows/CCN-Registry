/**
 * ONE MEANING PER COLOUR.
 *
 * This console carries three strong colours and they are load-bearing. `--color-expired`
 * says a thing has lapsed and somebody is out of compliance. `--color-critical` says a
 * statutory or structural breach. `--color-ok` says a requirement is met. An operator
 * learns those in a week and then reads the whole interface by them.
 *
 * They are spent the moment a screen borrows one for something else. `/measure` was
 * painting a household's HOURS with `--color-expired` and `--color-ok` — a case whose
 * hours are falling is in breach of nothing, and a case whose hours are rising is
 * compliant with nothing. Somebody who has seen red for "hours down 30%" reads the red
 * on an expired licence a little less urgently. That is the whole cost, and it is not
 * recoverable by being careful later.
 *
 * There is a second reason for that particular one. Green for rising hours says more
 * hours is good news; more hours means a parent is declining, and the registry's fee
 * rises with the figure. This console does not get to call that good.
 *
 * These are source assertions because the question is which token a screen reaches for,
 * and a render test would have to know what every number on every screen means.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');

function screens(): { file: string; text: string }[] {
  const out: { file: string; text: string }[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(full); }
      else if (e.name.endsWith('.tsx')) {
        out.push({ file: relative(ROOT, full), text: readFileSync(full, 'utf8') });
      }
    }
  };
  for (const d of ['app', 'components']) walk(join(ROOT, d));
  return out;
}

/** Comments argue about the colours; only code applies them. */
const code = (t: string) => t
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
  .replace(/^\s*\/\/.*$/gm, '');

describe('the compliance colours are spent only on compliance', () => {
  it('keeps --color-expired and --color-ok off the hours trend', () => {
    const measure = code(readFileSync(join(ROOT, 'app/(app)/measure/page.tsx'), 'utf8'));
    const block = measure.match(/const TREND_COLOR[\s\S]*?\};/)?.[0] ?? '';
    expect(block, 'TREND_COLOR is gone, so this assertion proves nothing').not.toBe('');
    expect(block, 'falling is not a lapse').not.toContain('--color-expired');
    expect(block, 'rising is not compliance, and is not good news either')
      .not.toContain('--color-ok');
  });

  it('marks only the row anybody acts on', () => {
    const measure = code(readFileSync(join(ROOT, 'app/(app)/measure/page.tsx'), 'utf8'));
    const block = measure.match(/const TREND_COLOR[\s\S]*?\};/)?.[0] ?? '';
    // Falling is the one an operator follows up; the rest are ink.
    expect(block).toMatch(/falling:\s*'var\(--color-soon\)'/);
    expect(block).toMatch(/rising:\s*'var\(--ink-soft\)'/);
  });
});

describe('the strong colours stay rare', () => {
  /*
   * A ratchet, not a ban. --color-critical is right on a statutory breach and this
   * console has real ones to show. What it must not become is a general-purpose
   * emphasis, which is the failure mode: it spreads one screen at a time and nobody
   * notices until it means nothing. Lower the number when a use goes; never raise it
   * without saying here what breach the new one marks.
   */
  it('uses --color-critical in no more than the places that mean a breach', () => {
    const uses = screens()
      .flatMap((s) => (code(s.text).match(/var\(--color-critical\)/g) ?? [])
        .map(() => s.file));
    expect(uses.length, `--color-critical in ${new Set(uses).size} files: ${
      [...new Set(uses)].join(', ')}`).toBeLessThanOrEqual(16);
  });
});
