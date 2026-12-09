/**
 * Provider and credential reads/writes. Eligibility is computed here, in the query
 * layer, never in a component (I12).
 */
import { cache } from 'react';
import { consoleDb } from '@/lib/consoleDb';
import { audit, auditRead, auditReads, diffOf, type AuditContext } from '@/lib/audit';
import {
  credStatus, eligibility, LABEL, needsReverification, requiredFor,
  type CredentialLike, type CredStatus, type Eligibility,
} from '@h-hallows/core/domain';
import { asISODate } from '@h-hallows/core/domain';
import { assertInspection, type LicenceInspection } from '@/lib/domain/licenceInspection';
import { emit } from '@/lib/metrics';
import type { CredentialType, ProviderType } from '@h-hallows/core/schema';

export interface ProviderRow {
  id: string;
  status: 'active' | 'inactive' | 'do_not_refer';
  fullName: string;
  preferredName: string | null;
  phone: string | null;
  email: string | null;
  type: ProviderType;
  licenseNumber: string | null;
  rateHourly: string | null;
  rateNotes: string | null;
  transports: boolean;
  areas: string[];
  availability: string[];
  restrictions: string | null;
  specialties: string[];
  languages: string[];
  notes: string | null;
  maxTravelMin: number | null;
  agreementSignedOn: string | null;
  writtenNoticeAckOn: string | null;
  workAuthVerifiedOn: string | null;
  orientationOn: string | null;
  createdAt: string;
}

export interface CredentialRow {
  id: string;
  providerId: string;
  type: CredentialType;
  label: string;
  identifier: string | null;
  issuedOn: string | null;
  expiresOn: string | null;
  verifiedOn: string;
  verifiedBy: string;
  verificationSource: string;
  documentUrl: string | null;
  notes: string | null;
  status: CredStatus;
  required: boolean;
  needsReverify: boolean;
}

export interface ProviderWithStanding {
  provider: ProviderRow;
  credentials: CredentialRow[];
  /** Required credential types with no live row at all. */
  missing: CredentialType[];
  eligibility: Eligibility;
  placements: number;
  avgEngagementWeeks: number | null;
}

const PROVIDER_COLUMNS = `
  p.id, p.status, p.full_name, p.preferred_name, p.phone, p.email, p.type,
  p.license_number, p.rate_hourly, p.rate_notes, p.transports, p.areas, p.availability,
  p.restrictions, p.specialties, p.languages, p.notes, p.max_travel_min,
  p.agreement_signed_on, p.written_notice_ack_on, p.work_auth_verified_on,
  p.orientation_on, p.created_at`;

function toProvider(r: Record<string, unknown>): ProviderRow {
  return {
    id: String(r.id),
    status: r.status as ProviderRow['status'],
    fullName: String(r.full_name),
    preferredName: (r.preferred_name as string) ?? null,
    phone: (r.phone as string) ?? null,
    email: (r.email as string) ?? null,
    type: r.type as ProviderType,
    licenseNumber: (r.license_number as string) ?? null,
    rateHourly: r.rate_hourly === null ? null : String(r.rate_hourly),
    rateNotes: (r.rate_notes as string) ?? null,
    transports: Boolean(r.transports),
    areas: (r.areas as string[]) ?? [],
    availability: (r.availability as string[]) ?? [],
    restrictions: (r.restrictions as string) ?? null,
    specialties: (r.specialties as string[]) ?? [],
    languages: (r.languages as string[]) ?? [],
    notes: (r.notes as string) ?? null,
    maxTravelMin: (r.max_travel_min as number) ?? null,
    agreementSignedOn: asDate(r.agreement_signed_on),
    writtenNoticeAckOn: asDate(r.written_notice_ack_on),
    workAuthVerifiedOn: asDate(r.work_auth_verified_on),
    orientationOn: asDate(r.orientation_on),
    createdAt: asTimestamp(r.created_at),
  };
}

/** Re-exported so the query layer and the domain layer normalise dates identically. */
export const asDate = asISODate;

export function asTimestamp(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  return String(v);
}

const CREDENTIAL_COLUMNS = `
  id, provider_id, type, identifier, issued_on, expires_on, verified_on,
  verified_by, verification_source, document_url, notes`;

/*
 * The engagement history, as an aggregate per provider. The same statement serves the
 * roster and a single provider: the roster groups over the whole table, one provider
 * adds a WHERE on the same column it groups by, and neither shape takes a date — which
 * is the fact the caching below rests on.
 */
const HISTORY_SELECT = `
  SELECT r.provider_id,
         count(*) FILTER (WHERE r.outcome = 'engaged')                  AS placements,
         avg(EXTRACT(epoch FROM (c.ended_on::timestamptz - c.created_at)) / 604800)
           FILTER (WHERE c.ended_on IS NOT NULL)                        AS avg_weeks
    FROM referrals r JOIN cases c ON c.id = r.case_id`;

interface RosterRows {
  providers: Record<string, unknown>[];
  credsByProvider: Map<string, Record<string, unknown>[]>;
  historyById: Map<string, Record<string, unknown>>;
}

/**
 * The roster's three statements, once per request.
 *
 * WHY cache() IS HERE. `getToday` needs the whole roster — three of its seven buckets
 * are eligibility — and the app layout calls `getToday` on EVERY screen, so the roster
 * was being loaded for the nav badge and then again by whichever page was rendering:
 * twice on /today, twice on /roster, twice on /compliance. The three statements take no
 * date parameter, which is what makes this safe to memoise per request while the
 * shaping below still honours whatever date its caller passed. React's `cache` is a
 * no-op outside a render, so the suite calls through to the database every time and the
 * tests that assert a read changes after a write keep working.
 *
 * `auditRead` sits INSIDE the cache deliberately. One render that reads the roster is
 * one read of the roster, and recording it twice because the layout and the page both
 * needed it describes an event that did not happen.
 */
const rosterRows = cache(async (ctx: AuditContext): Promise<RosterRows> => {
  const { query } = await consoleDb();
  /*
   * THREE INDEPENDENT READS, IN PARALLEL, and the arithmetic is the reason.
   *
   * `consoleDb().query` is `withRole`, which is a transaction: connect, BEGIN, SET LOCAL
   * ROLE, two set_configs, the statement, COMMIT. SIX round trips per logical query. So
   * these three awaited in sequence were 18 round trips, and this function is reached
   * from `getToday`, which the signed-in layout awaits to render one integer in the nav
   * badge — on all sixteen console screens.
   *
   * None of the three reads anything the others produce; the shaping below is what joins
   * them, in JavaScript. `Promise.all` is therefore safe in the sense that matters here:
   * no shared transaction (each is its own), and no guard whose failure should prevent
   * another from running.
   *
   * THREE AND NOT MORE, deliberately. `client.ts`'s pool comment records that a ceiling
   * of 8 once produced a page that hung forever; it is 16 now with a 10-second
   * connection timeout, so saturation fails loudly rather than silently. `/measure`
   * already fans out eight panels on top of this layout's reads, so the peak a single
   * page view wants is the thing being managed, not the round-trip count alone.
   */
  const [providers, creds, history] = await Promise.all([
    query(
      `SELECT ${PROVIDER_COLUMNS} FROM providers p
        WHERE p.deleted_at IS NULL
        ORDER BY p.full_name, p.id`,
    ),
    query(`SELECT ${CREDENTIAL_COLUMNS} FROM credentials WHERE deleted_at IS NULL`),
    query(`${HISTORY_SELECT} GROUP BY r.provider_id`),
  ]);

  const credsByProvider = new Map<string, Record<string, unknown>[]>();
  for (const c of creds) {
    const key = String(c.provider_id);
    const list = credsByProvider.get(key) ?? [];
    list.push(c);
    credsByProvider.set(key, list);
  }
  const historyById = new Map(history.map((h) => [String(h.provider_id), h] as const));

  await auditRead(ctx, 'provider');
  return { providers, credsByProvider, historyById };
});

/**
 * One provider's standing from its own rows. The shaping is here, in one place, so the
 * roster and the single-provider read cannot disagree about what "eligible" means —
 * which they would the moment one of them grew a branch the other did not.
 */
function shapeStanding(
  raw: Record<string, unknown>,
  credRows: Record<string, unknown>[],
  historyRow: Record<string, unknown> | undefined,
  today: Date,
): ProviderWithStanding {
  const provider = toProvider(raw);
  const required = requiredFor(provider);
  const credentials = credRows
    .map((c): CredentialRow => {
      const type = c.type as CredentialType;
      const expiresOn = asDate(c.expires_on);
      const verifiedOn = asDate(c.verified_on) ?? '1970-01-01';
      return {
        id: String(c.id),
        providerId: provider.id,
        type,
        label: LABEL[type],
        identifier: (c.identifier as string) ?? null,
        issuedOn: asDate(c.issued_on),
        expiresOn,
        verifiedOn,
        verifiedBy: String(c.verified_by),
        verificationSource: String(c.verification_source),
        documentUrl: (c.document_url as string) ?? null,
        notes: (c.notes as string) ?? null,
        status: credStatus(expiresOn, today),
        required: required.includes(type),
        needsReverify: needsReverification(verifiedOn, today),
      };
    })
    .sort((a, b) => Number(b.required) - Number(a.required) || a.label.localeCompare(b.label));

  const credLikes: CredentialLike[] = credentials.map((c) => ({ type: c.type, expiresOn: c.expiresOn }));
  const present = new Set(credentials.map((c) => c.type));

  return {
    provider,
    credentials,
    missing: required.filter((t) => !present.has(t)),
    eligibility: eligibility(provider, credLikes, today),
    placements: historyRow ? Number(historyRow.placements ?? 0) : 0,
    avgEngagementWeeks: historyRow?.avg_weeks == null
      ? null
      : Math.round(Number(historyRow.avg_weeks) * 10) / 10,
  };
}

/** Every provider with their credential standing. Roster screen and match both use it. */
export async function listProvidersWithStanding(
  ctx: AuditContext,
  today = new Date(),
): Promise<ProviderWithStanding[]> {
  const { providers, credsByProvider, historyById } = await rosterRows(ctx);
  return providers.map((raw) => shapeStanding(
    raw,
    credsByProvider.get(String(raw.id)) ?? [],
    historyById.get(String(raw.id)),
    today,
  ));
}

/**
 * One provider by id, in three statements scoped to that id.
 *
 * This used to answer the question by loading every provider, every live credential and
 * the engagement history of the whole table, and then calling `.find()`. A case screen
 * names a primary and up to four alternates, so it did that five times in one render —
 * fifteen statements and five full scans of `credentials` to describe five rows.
 */
export async function getProvidersWithStanding(
  ctx: AuditContext,
  providerIds: readonly string[],
  today = new Date(),
): Promise<Map<string, ProviderWithStanding>> {
  const out = new Map<string, ProviderWithStanding>();
  const ids = [...new Set(providerIds.filter(Boolean))];
  if (ids.length === 0) return out;

  const { query } = await consoleDb();

  /*
   * THREE STATEMENTS FOR ANY NUMBER OF PROVIDERS, in one wave.
   *
   * `/cases/[caseId]` names a primary and up to four alternates and called the
   * single-provider read once for each. That read is three statements plus an audit
   * write, and each one is a `withRole` transaction — six round trips. So five providers
   * was twenty transactions, about a hundred and twenty round trips, and twenty pooled
   * connections for five rows, against a ceiling of sixteen. It is the one place in the
   * console most likely to hit `connectionTimeoutMillis`, on its densest screen.
   *
   * The call site already wrapped the alternates in `Promise.all`, which was right and
   * is what made the connection count the problem rather than the latency.
   *
   * Same shape as `rosterRows`: read the three sets, join them in JavaScript, and shape
   * each row through `shapeStanding` so "eligible" cannot drift between this and the
   * roster.
   */
  const [rows, creds, history] = await Promise.all([
    query(
      `SELECT ${PROVIDER_COLUMNS} FROM providers p
        WHERE p.id = ANY($1::uuid[]) AND p.deleted_at IS NULL`,
      [ids],
    ),
    query(
      `SELECT ${CREDENTIAL_COLUMNS} FROM credentials
        WHERE provider_id = ANY($1::uuid[]) AND deleted_at IS NULL`,
      [ids],
    ),
    query(
      `${HISTORY_SELECT} WHERE r.provider_id = ANY($1::uuid[]) GROUP BY r.provider_id`,
      [ids],
    ),
  ]);

  const credsBy = new Map<string, Record<string, unknown>[]>();
  for (const c of creds) {
    const key = String(c.provider_id);
    const list = credsBy.get(key) ?? [];
    list.push(c);
    credsBy.set(key, list);
  }
  const historyBy = new Map(history.map((h) => [String(h.provider_id), h] as const));

  /*
   * ONE AUDIT ROW PER PROVIDER, which is the part that must not be traded away. Each
   * provider used to get its own `auditRead(ctx, 'provider', id)`; a batched read that
   * wrote one row for the screen would have lost the per-subject trail. `auditReads`
   * writes the same rows in one statement — and only for the ids that RESOLVED, so a
   * dangling `alternateProviderIds` entry is still not recorded as a read of something
   * that is not there.
   */
  const resolved = rows.map((raw) => String(raw.id));
  await auditReads(ctx, 'provider', resolved);

  for (const raw of rows) {
    const id = String(raw.id);
    out.set(id, shapeStanding(
      raw, credsBy.get(id) ?? [], historyBy.get(id), today,
    ));
  }
  return out;
}

/** One provider by id. Delegates, so the shaping and the audit exist once. */
export async function getProviderWithStanding(
  ctx: AuditContext,
  providerId: string,
  today = new Date(),
): Promise<ProviderWithStanding | null> {
  return (await getProvidersWithStanding(ctx, [providerId], today)).get(providerId)
    ?? null;
}

export async function upsertCredential(
  ctx: AuditContext,
  input: {
    providerId: string;
    type: CredentialType;
    identifier?: string | null;
    issuedOn?: string | null;
    expiresOn?: string | null;
    verifiedOn: string;
    verificationSource: string;
    documentUrl?: string | null;
    notes?: string | null;
    /**
     * § 1812.528. Required for a nursing licence — the `nurse_license_inspected` CHECK
     * refuses the row without it, on a renewal as well as a first record, because an
     * UPDATE is checked even though the constraint is NOT VALID for existing rows.
     * See lib/domain/licenceInspection.
     */
    inspection?: LicenceInspection | null;
  },
): Promise<{ credentialId: string; renewed: boolean }> {
  // Before the transaction opens: nothing to roll back, and the operator gets a sentence
  // rather than a constraint name.
  const { inspectedAt, inspectedBy, inspectedExpiryNoted } =
    assertInspection(input.type, input.inspection, ctx.actor, input.verifiedOn);

  const handle = await consoleDb();
  return handle.transaction(async (tx) => {
    /*
     * THE AUDIT ROW GOES IN WITH THE CREDENTIAL, which it did not.
     *
     * This was `handle.transaction(...).then(result => audit(...))` — the audit written
     * AFTER the commit, on its own connection. `lib/audit.ts` states the rule it broke:
     * "a write that matters should go in with the row it is about". The failure mode is
     * specific rather than theoretical: the audit insert throws, `upsertCredentialAction`
     * catches it and returns `fail(...)`, and the operator reads an error for a credential
     * that IS committed. They re-enter it — a second `credential_events` row and a second
     * audit row for one renewal — or they believe the nurse is still ineligible and leave
     * a case uncovered.
     */
    const auditCredential = (credentialId: string, renewed: boolean) => audit({
      ...ctx,
      action: renewed ? 'update' : 'create',
      entity: 'credential',
      entityId: credentialId,
      diff: { type: input.type, expiresOn: input.expiresOn, verifiedOn: input.verifiedOn },
    }, tx);

    const [existing] = await tx.query<{
      id: string; expires_on: string | null; verified_on: string;
    }>(
      `SELECT id, expires_on, verified_on FROM credentials
        WHERE provider_id = $1 AND type = $2 AND deleted_at IS NULL`,
      [input.providerId, input.type],
    );

    if (existing) {
      await tx.query(
        `UPDATE credentials
            SET identifier = $2, issued_on = $3, expires_on = $4, verified_on = $5,
                verified_by = $6, verification_source = $7, document_url = $8, notes = $9,
                inspected_at = COALESCE($10, inspected_at),
                inspected_by = COALESCE($11, inspected_by),
                inspected_expiry_noted = COALESCE($12, inspected_expiry_noted)
          WHERE id = $1`,
        [existing.id, input.identifier ?? null, input.issuedOn ?? null, input.expiresOn ?? null,
          input.verifiedOn, ctx.actor, input.verificationSource, input.documentUrl ?? null,
          input.notes ?? null, inspectedAt, inspectedBy, inspectedExpiryNoted],
      );
      await tx.query(
        `INSERT INTO credential_events
           (credential_id, actor, prev_expires_on, new_expires_on, prev_verified_on, new_verified_on, note)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [existing.id, ctx.actor, asDate(existing.expires_on), input.expiresOn ?? null,
          asDate(existing.verified_on), input.verifiedOn, input.notes ?? null],
      );
      await emit('credential_renewed', { providerId: input.providerId }, { type: input.type }, tx);
      await auditCredential(existing.id, true);
      return { credentialId: existing.id, renewed: true };
    }

    const [created] = await tx.query<{ id: string }>(
      `INSERT INTO credentials
         (provider_id, type, identifier, issued_on, expires_on, verified_on,
          verified_by, verification_source, document_url, notes,
          inspected_at, inspected_by, inspected_expiry_noted)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       RETURNING id`,
      [input.providerId, input.type, input.identifier ?? null, input.issuedOn ?? null,
        input.expiresOn ?? null, input.verifiedOn, ctx.actor, input.verificationSource,
        input.documentUrl ?? null, input.notes ?? null,
        inspectedAt, inspectedBy, inspectedExpiryNoted],
    );
    if (!created) throw new Error('Could not record the credential.');
    await tx.query(
      `INSERT INTO credential_events
         (credential_id, actor, new_expires_on, new_verified_on, note)
       VALUES ($1, $2, $3, $4, $5)`,
      [created.id, ctx.actor, input.expiresOn ?? null, input.verifiedOn, input.notes ?? null],
    );
    await auditCredential(created.id, false);
    return { credentialId: created.id, renewed: false };
  });
}

/**
 * I5: rate is written only by a provider-origin mutation. The caller must say the
 * provider stated it. Nothing in this codebase computes, suggests, caps or defaults it.
 */
export async function setProviderStatedRate(
  ctx: AuditContext,
  providerId: string,
  statedBy: 'provider',
  rateHourly: string | null,
  rateNotes: string | null,
): Promise<void> {
  if (statedBy !== 'provider') {
    throw new Error('I5: a provider rate may only be recorded as stated by the provider.');
  }
  /*
   * ONE TRANSACTION, AND THE BEFORE-READ TAKES THE LOCK.
   *
   * This was three autocommitted statements — read the before-state, update, insert the
   * audit row — which is the shape every other mutation in this console wraps. Two tabs
   * both read `rate_hourly` as the old value, both update, and the audit log then records
   * two transitions FROM a value only one of them saw. And if the audit insert failed,
   * the rate was already changed with nothing saying who changed it, on a column I5 says
   * may only ever be written from what the provider stated.
   */
  const handle = await consoleDb();
  await handle.transaction(async (tx) => {
    const [before] = await tx.query<{ rate_hourly: string | null; rate_notes: string | null }>(
      `SELECT rate_hourly, rate_notes FROM providers WHERE id = $1 FOR UPDATE`,
      [providerId],
    );
    await tx.query(
      `UPDATE providers SET rate_hourly = $2, rate_notes = $3, updated_at = now()
        WHERE id = $1`,
      [providerId, rateHourly, rateNotes],
    );
    await audit({
      ...ctx, action: 'update', entity: 'provider', entityId: providerId,
      diff: diffOf(before ?? {}, { rate_hourly: rateHourly, rate_notes: rateNotes }),
    }, tx);
  });
}

/**
 * I4: the registry's only lever is to stop referring, forward-only. This never touches
 * an existing engagement, and there is no terminateProvider anywhere in this codebase.
 */
export async function setProviderReferralStatus(
  ctx: AuditContext,
  providerId: string,
  status: 'active' | 'inactive' | 'do_not_refer',
  note: string,
): Promise<void> {
  /*
   * ONE TRANSACTION, AND THE BEFORE-READ TAKES THE LOCK. Same rule as
   * `setProviderStatedRate` above, and the stakes are higher: `providers.status` is the
   * column I4 is about — the registry's only lever is to stop referring — and the note
   * append ran twice as well, so the record of why showed two entries for one decision.
   * An audit insert that failed left the status changed with nothing saying who did it.
   */
  const handle = await consoleDb();
  await handle.transaction(async (tx) => {
    const [before] = await tx.query<{ status: string }>(
      `SELECT status FROM providers WHERE id = $1 FOR UPDATE`, [providerId],
    );
    await tx.query(
      `UPDATE providers SET status = $2, notes = COALESCE(notes || E'\\n', '') || $3,
              updated_at = now()
        WHERE id = $1`,
      [providerId, status, `[${new Date().toISOString().slice(0, 10)}] status -> ${status}: ${note}`],
    );
    await audit({
      ...ctx, action: 'update', entity: 'provider', entityId: providerId,
      diff: diffOf({ status: before?.status }, { status }),
    }, tx);
  });
}
