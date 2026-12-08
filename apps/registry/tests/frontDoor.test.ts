/**
 * The console's front page, which until now was `redirect('/today')`.
 *
 * TWO RULES, and the first is the one with teeth. Every refusal the page prints names an
 * invariant test in core's own suite; core holds that list to the tests themselves. So a
 * claim on this page cannot outlive the construction behind it — retire the invariant
 * and this fails rather than going on asserting it. The same posture as the claims
 * register on the public platform, applied to the one surface that describes the tool.
 *
 * The second is about what the page must NOT say. The URL is public. A registry
 * publishing which of its statutory texts are still a counsel draft is a different
 * decision from recording it in a repository, and it is not one a front page makes.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { INVARIANT_TEST_IDS } from '@h-hallows/core/claims';
import { AUDIENCES, REFUSALS } from '@/lib/frontDoor';

const APP = join(import.meta.dirname, '..');
const page = readFileSync(join(APP, 'app/page.tsx'), 'utf8');

describe('what the page claims is bound to something', () => {
  it('names only invariant tests that core ships', () => {
    const known = new Set<string>(INVARIANT_TEST_IDS);
    for (const refusal of REFUSALS) {
      expect(known.has(refusal.testId), `${refusal.testId} is not an invariant core knows`)
        .toBe(true);
    }
  });

  it('says something worth reading for each, rather than a label', () => {
    for (const refusal of REFUSALS) {
      expect(refusal.what.length, refusal.testId).toBeGreaterThan(12);
      expect(refusal.why.length, refusal.testId).toBeGreaterThan(60);
    }
    expect(new Set(REFUSALS.map((r) => r.testId)).size).toBe(REFUSALS.length);
  });

  it('describes all four audiences, because that is the whole access model', () => {
    expect(AUDIENCES).toHaveLength(4);
    const who = AUDIENCES.map((a) => a.who.toLowerCase()).join(' ');
    for (const audience of ['families', 'nurses', 'partners', 'operators']) {
      expect(who, `${audience} is not described`).toContain(audience);
    }
  });
});

describe('what the page must not publish', () => {
  it('does not report which statutory texts are a draft', () => {
    /*
     * The most interesting panel available and the one that stays off a public URL.
     * `STATUTORY_STATUS` carries 'draft' and 'unfilled' for texts that are with counsel;
     * rendering it here would publish the registry's own open legal questions to anybody
     * who asked for the home page.
     */
    for (const forbidden of ['STATUTORY_STATUS', 'STATUTORY_VERSIONS', 'hasTextToDeliver']) {
      expect(page, `the front page renders ${forbidden}`).not.toContain(forbidden);
    }
  });

  it('reports a count of who may sign in, never an address', () => {
    expect(page).toContain('operatorCount');
    for (const leak of ['OPERATOR_EMAILS.split', 'permittedEmails', 'operator.email']) {
      expect(page, `the front page could print ${leak}`).not.toContain(leak);
    }
  });
});

describe('what a person who cannot sign in needs', () => {
  it('reports the database, the mailer and whether anybody is permitted', () => {
    // The three facts that decide whether this tool is usable. Every one of them was
    // previously discoverable only by reading the source or the deployment.
    expect(page).toContain('schemaState');
    expect(page).toContain('mailMisconfiguration');
    expect(page).toContain('operatorCount');
  });

  it('offers the way in, as a link rather than a form', () => {
    expect(page).toMatch(/href="\/login"/);
  });

  it('sends a signed-in operator on rather than making them read it twice', () => {
    expect(page).toContain("redirect('/today')");
    expect(page).toContain('getOperator()');
  });
});
