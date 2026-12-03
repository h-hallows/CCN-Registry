/**
 * `/api/health` is the one route of this console that answers without a session, and
 * what it answers is therefore published.
 *
 * It published thirty-nine migration filenames until 2 December 2026, found by asking
 * the deployment. The filenames here are English sentences, so the list described the
 * schema (`0015_documents.sql`, `0034_the_door_code_travels_with_live_work.sql`), named
 * the authorization model (`0003_rls.sql`, `0012_partner_portal.sql`) and named defects
 * this codebase has shipped and fixed (`0013_close_write_to_read_escalation.sql`,
 * `0036_the_gate_claimed_to_fail_closed.sql`) — which is a map of where to look for the
 * ones not yet found. The route's own comment called it "deliberately thin" throughout.
 *
 * These tests assert the SHAPE of the public answer rather than the wording of the
 * comment, because the comment was accurate about the intent and wrong about the body.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { seededDb } from '@h-hallows/core/testing';
import { GET } from '../app/api/health/route';
import { fingerprint } from '@/lib/schemaFingerprint';

/*
 * The route calls `getDb()` itself, as it must — it is testing reachability, so handing
 * it a handle would test something else. `seededDb()` migrates the shared in-memory
 * instance that `getDb()` then returns, which is what makes the healthy path reachable
 * here at all: without it the route correctly answers `schema: "absent"` and every
 * assertion below would be about the empty branch instead.
 */
beforeAll(async () => { await seededDb(); });

/**
 * Anything that looks like one of this repository's migration filenames. Deliberately
 * loose: the rule is "no filename reaches this response", not "not these filenames".
 */
const MIGRATION_NAME = /\d{4}_[a-z0-9_]+\.sql/;

/** Names this console's configuration keys, which belong in the log and not in a body. */
const CONFIG_KEY = /DATABASE_URL|POSTGRES_URL|SUPABASE|RESEND_API_KEY|MAIL_FROM|SESSION_SECRET|OPERATOR_EMAILS/;

async function health(): Promise<{ status: number; raw: string; body: Record<string, unknown> }> {
  const res = await GET();
  const raw = await res.text();
  return { status: res.status, raw, body: JSON.parse(raw) };
}

describe('the public health route', () => {
  it('answers the question it exists to answer', async () => {
    const { status, body } = await health();
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.database).toBe('ok');
    expect(body.schema).toBe('applied');
    expect(body.appliedCount).toBeGreaterThan(30);
  });

  it('publishes no migration filename', async () => {
    const { raw } = await health();
    expect(raw).not.toMatch(MIGRATION_NAME);
    expect(raw).not.toContain('appliedMigrations');
    expect(raw).not.toContain('pendingMigrations');
  });

  it('publishes no configuration key, present or absent', async () => {
    const { raw } = await health();
    expect(raw).not.toMatch(CONFIG_KEY);
    expect(raw).not.toContain('connectionVariables');
  });

  it('publishes nothing about any person', async () => {
    // The route reads one table and it is `_migrations`. This is the assertion that
    // keeps it that way when somebody decides health should include "a few counts".
    const { raw } = await health();
    for (const word of ['household', 'provider', 'case', 'email', 'referral']) {
      expect(raw.toLowerCase()).not.toContain(word);
    }
  });

  it('would catch a response that started naming migrations again', () => {
    // The planted case. Both patterns above are negative assertions, and a negative
    // assertion nobody has seen fail is a regular expression nobody has tested.
    const leaky = JSON.stringify({ ok: true, appliedMigrations: ['0003_rls.sql'] });
    expect(leaky).toMatch(MIGRATION_NAME);
    expect(JSON.stringify({ connectionVariables: { DATABASE_URL: true } }))
      .toMatch(CONFIG_KEY);
  });
});

describe('the schema fingerprint', () => {
  it('is twelve hex characters, so it can be compared by eye', async () => {
    const { body } = await health();
    expect(body.schemaFingerprint).toMatch(/^[0-9a-f]{12}$/);
  });

  it('is the same for the same schema and different for a different one', () => {
    const a = ['0001_init.sql', '0002_front_door.sql'];
    expect(fingerprint(a)).toBe(fingerprint([...a]));
    expect(fingerprint(a)).not.toBe(fingerprint([...a, '0003_rls.sql']));
    // Order is part of the identity: two databases with the same set applied in a
    // different order are not the same schema, and ORDER BY name in the route makes
    // this deterministic rather than accidental.
    expect(fingerprint(a)).not.toBe(fingerprint([...a].reverse()));
  });

  it('names nothing', () => {
    expect(fingerprint(['0003_rls.sql'])).not.toMatch(MIGRATION_NAME);
  });
});
