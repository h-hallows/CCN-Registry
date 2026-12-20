/**
 * `Section` pads nothing, so its children must pad themselves.
 *
 * `components/ui.tsx` renders a padded header and then `{children}` bare. That is the
 * right default — 28 of this console's screens put a table straight into a Section, and
 * a table pads its own cells; a wrapper padding would double every one of them.
 *
 * The cost is that prose, a form or a list dropped into a Section sits flush against
 * the card's edge while the header above it is inset by a rem. `/people` was doing it
 * four times: two paragraphs, a banner and a form, each starting a rem to the left of
 * the heading that introduced it, on the screen that grants somebody the right to read
 * every clinical note on the platform.
 *
 * So the rule is about padding rather than nesting: a non-table child of a Section
 * carries its own horizontal padding. This is a source assertion because what is being
 * checked is a class on an element, and jsdom would need the stylesheet to tell.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');

function tsx(): { file: string; text: string }[] {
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

describe('nothing sits flush against a card edge its heading is inset from', () => {
  /*
   * `<p>`, `<ul>`, `<dl>` and `<form>` — the four that carry text straight to the edge.
   * A `<div>` is excluded on purpose: it is the wrapper every table screen uses, and it
   * is where the padding belongs rather than something to flag.
   */
  const PROSE = /<Section\b[^>]*>\s*(?:\{\/\*[\s\S]*?\*\/\}\s*)?<(p|ul|dl|form)\b([^>]*)>/g;

  it('pads prose, lists and forms placed straight into a Section', () => {
    const offenders: string[] = [];
    for (const { file, text } of tsx()) {
      for (const m of text.matchAll(PROSE)) {
        const attrs = m[2] ?? '';
        if (!/\bpx-\d/.test(attrs)) {
          offenders.push(`${file}:${text.slice(0, m.index).split('\n').length} <${m[1]}>`);
        }
      }
    }
    expect(offenders, 'give it px-4, or wrap it in a div that has it').toEqual([]);
  });

  it('is looking at something — the pattern still matches real code', () => {
    /*
     * Without this, deleting every Section in the console would make the rule above
     * pass. A rule that cannot tell its own explanation from a violation gets satisfied
     * by deleting the explanation.
     */
    const matches = tsx().flatMap(({ text }) => [...text.matchAll(PROSE)]);
    expect(matches.length, 'the pattern matches nothing, so it proves nothing')
      .toBeGreaterThanOrEqual(3);
  });

  it('keeps one card out of another', () => {
    /*
     * `Section` IS `.card`. A `.card` among its children draws a second bordered,
     * raised surface inside the first — /people did it for every operator row, and it
     * read as a rendering fault rather than a list.
     */
    const offenders: string[] = [];
    for (const { file, text } of tsx()) {
      if (file.endsWith('components/ui.tsx')) continue;
      for (const m of text.matchAll(/<Section\b[\s\S]*?<\/Section>/g)) {
        if (/className="[^"]*\bcard\b/.test(m[0])) offenders.push(file);
      }
    }
    expect([...new Set(offenders)]).toEqual([]);
  });
});

/**
 * The nav row says what each group is for.
 *
 * Sixteen links sat in one row in no order anybody could state. `Requests` and
 * `Submissions` — both queues, both carrying a count — were four apart with `Cases`,
 * `Match` and `Roster` between them, so the two screens an operator opens in the same
 * minute were at opposite ends. `Audit` and `People`, opened once a month, had the same
 * prominence as `Today`.
 *
 * Nothing is hidden behind a menu: a dropdown costs a click on every use, and an
 * operator who has learned where a link sits should not have to hunt. What the groups
 * must keep is the claim they make — the first group is the work that is waiting, and
 * waiting is what a count means.
 */
describe('the nav groups mean what they look like', () => {
  const layout = () => readFileSync(join(ROOT, 'app/(app)/layout.tsx'), 'utf8');

  const items = () => [...(layout().match(/const NAV = \[[\s\S]*?\n\];/)?.[0] ?? '')
    .matchAll(/\{ href: '([^']+)', label: '([^']+)'(?:, noun: '[^']*')?(, group: true)?/g)]
    .map((m) => ({ href: m[1], label: m[2], group: Boolean(m[3]), noun: m[0].includes('noun:') }));

  it('still has every screen in it', () => {
    expect(items().length).toBe(16);
  });

  it('draws exactly two rules, so there are three groups', () => {
    expect(items().filter((i) => i.group).length).toBe(2);
  });

  it('puts every counted screen in the first group and nothing else there', () => {
    /*
     * A count says somebody is waiting. If a counted screen drifts into Records or
     * Oversight, the rule the separator draws stops being true and the grouping becomes
     * decoration.
     */
    const all = items();
    const firstRule = all.findIndex((i) => i.group);
    const queues = all.slice(0, firstRule);
    expect(queues.map((i) => i.label))
      .toEqual(['Today', 'Enquiries', 'Requests', 'Applications', 'Submissions']);
    expect(queues.every((i) => i.noun), 'a queue with no count is not a queue').toBe(true);
    expect(all.slice(firstRule).some((i) => i.noun),
      'a counted screen escaped the queue group').toBe(false);
  });
});
