/**
 * Shortlist construction. Spec § 4.3 and I12.
 *
 * Eligibility is computed HERE. A shortlist must never return an ineligible provider for
 * the UI to filter out — if one reaches the client, the invariant is already broken.
 *
 * The excluded list is required by § 5 (the operator must be able to see why someone is
 * not there, which is how they come to trust the filter), so it is returned alongside —
 * but an excluded entry carries only an id, a name and the reason. No profile, no rate,
 * no credential detail, and never a Live Scan result (COUNSEL.md question 5).
 */
import { consoleDb, matchDb } from '@/lib/consoleDb';
import { type Tx } from '@h-hallows/core/db';
import { auditRead, type AuditContext } from '@/lib/audit';
import {
  compareEligible, screen, type Candidate, type Exclusion, type MatchSignals,
} from '@h-hallows/core/domain';
import { emit } from '@/lib/metrics';
import { asDate } from './providers';
import type { CareType, ProviderType } from '@h-hallows/core/schema';

export interface ShortlistEntry {
  providerId: string;
  fullName: string;
  type: ProviderType;
  rateHourly: string | null;
  rateNotes: string | null;
  areas: string[];
  languages: string[];
  specialties: string[];
  restrictions: string | null;
  signals: MatchSignals;
}

export interface ExcludedEntry {
  providerId: string;
  fullName: string;
  type: ProviderType;
  exclusion: Exclusion;
}

export interface Shortlist {
  caseId: string;
  care: CareType;
  schedule: string[];
  eligible: ShortlistEntry[];
  excluded: ExcludedEntry[];
}

/**
 * The same screen, for several cases, in four statements regardless of how many.
 *
 * WHY THIS EXISTS. `screenCase` reads the whole roster and the whole credentials table
 * to screen one case — correctly, because the question is "who on the roster clears this
 * case's filters" and that is what those two reads are. The cost appears when something
 * asks it per case in a loop.
 *
 * `standingOn` in providerEdits.ts did exactly that, and `saveProviderFields` calls
 * `standingOn` TWICE — before the UPDATE and after it — because the before/after diff is
 * what produces the "no longer clears the filters on N live cases" note and the
 * `casesNoLongerCleared` audit field. Both calls are load-bearing. So for a provider
 * standing on five live cases, one save was 2 × (1 + 4×5) = 42 statements on one
 * connection inside one transaction, ten of them full reads of `providers` and ten full
 * reads of `credentials` — to answer a question about ONE provider. Cost grew as roster
 * size × standing cases, and being inside a `tx` means no amount of `Promise.all` helps.
 *
 * ONE IMPLEMENTATION OF THE FILTERS, which is the constraint that shapes this. I12 says
 * the decision exists once, in `screen()`, and never in a query — so this batches the
 * READS and leaves the screening loop exactly as it was, running `screen()` once per
 * (case, provider) pair in JavaScript. `screenCase` now delegates here, so there is no
 * second copy of the shaping either.
 */
export async function screenCases(
  run: Pick<Tx, 'query'>,
  caseIds: readonly string[],
  today = new Date(),
): Promise<Map<string, Shortlist>> {
  const { query } = run;
  const out = new Map<string, Shortlist>();
  if (caseIds.length === 0) return out;

  const cases = await query(
    `SELECT c.id, c.care, c.schedule, c.language_pref, c.rate_band_low, c.rate_band_high,
            c.adl_needs, h.id AS household_id, h.cr_area, h.blocked_provider_ids
       FROM cases c JOIN households h ON h.id = c.household_id
      WHERE c.id = ANY($1::uuid[]) AND c.deleted_at IS NULL`,
    [[...caseIds]],
  );
  if (cases.length === 0) return out;

  const providers = await query(
    `SELECT p.id, p.full_name, p.type, p.transports, p.status, p.areas, p.availability,
            p.specialties, p.languages, p.rate_hourly, p.rate_notes, p.restrictions
       FROM providers p
      WHERE p.deleted_at IS NULL
      ORDER BY p.full_name`,
  );

  const creds = await query(
    `SELECT provider_id, type, expires_on FROM credentials WHERE deleted_at IS NULL`,
  );
  const credsBy = new Map<string, { type: never; expiresOn: string | null }[]>();
  for (const c of creds) {
    const key = String(c.provider_id);
    const list = credsBy.get(key) ?? [];
    list.push({ type: c.type as never, expiresOn: asDate(c.expires_on) });
    credsBy.set(key, list);
  }

  /*
   * Prior history with THESE households, used as a raw signal column (never a weight).
   * Grouped by household as well as provider, because two cases on this list may belong
   * to different families and the signal is about one family's own experience.
   */
  const householdIds = [...new Set(cases.map((k) => String(k.household_id)))];
  const history = await query(
    `SELECT c.household_id, r.provider_id,
            count(*)                                                        AS prior_referrals,
            count(*) FILTER (
              WHERE c.status = 'ended'
                AND c.end_reason IN ('care_no_longer_needed','moved_to_facility','hospitalized','deceased')
            )                                                               AS ended_well,
            avg(EXTRACT(epoch FROM (c.ended_on::timestamptz - c.created_at)) / 604800)
              FILTER (WHERE c.ended_on IS NOT NULL)                         AS avg_weeks
       FROM referrals r JOIN cases c ON c.id = r.case_id
      WHERE c.household_id = ANY($1::uuid[])
      GROUP BY c.household_id, r.provider_id`,
    [householdIds],
  );
  const historyByHousehold = new Map<string, Map<string, Record<string, unknown>>>();
  for (const h of history) {
    const key = String(h.household_id);
    const inner = historyByHousehold.get(key) ?? new Map();
    inner.set(String(h.provider_id), h);
    historyByHousehold.set(key, inner);
  }

  for (const kase of cases) {
    const historyBy = historyByHousehold.get(String(kase.household_id))
      ?? new Map<string, Record<string, unknown>>();
    const matchCase = {
      care: kase.care as CareType,
      schedule: (kase.schedule as string[]) ?? [],
      languagePref: (kase.language_pref as string) ?? null,
      rateBandLow: kase.rate_band_low === null ? null : String(kase.rate_band_low),
      rateBandHigh: kase.rate_band_high === null ? null : String(kase.rate_band_high),
      specialtiesWanted: (kase.adl_needs as string[]) ?? [],
    };
    const household = {
      crArea: String(kase.cr_area),
      blockedProviderIds: ((kase.blocked_provider_ids as string[]) ?? []).map(String),
    };

    const eligible: ShortlistEntry[] = [];
    const excluded: ExcludedEntry[] = [];

    for (const raw of providers) {
      const candidate: Candidate = {
        id: String(raw.id),
        fullName: String(raw.full_name),
        type: raw.type as ProviderType,
        transports: Boolean(raw.transports),
        status: raw.status as Candidate['status'],
        areas: (raw.areas as string[]) ?? [],
        availability: (raw.availability as string[]) ?? [],
        specialties: (raw.specialties as string[]) ?? [],
        languages: (raw.languages as string[]) ?? [],
        rateHourly: raw.rate_hourly === null ? null : String(raw.rate_hourly),
        credentials: credsBy.get(String(raw.id)) ?? [],
      };

      const h = historyBy.get(candidate.id);
      const result = screen(candidate, matchCase, household, today, {
        priorReferrals: Number(h?.prior_referrals ?? 0),
        priorEngagementsEndedWell: Number(h?.ended_well ?? 0),
        avgEngagementWeeks: h?.avg_weeks == null ? null : Math.round(Number(h.avg_weeks) * 10) / 10,
      });

      if (result.included) {
        eligible.push({
          providerId: candidate.id,
          fullName: candidate.fullName,
          type: candidate.type,
          rateHourly: candidate.rateHourly,
          rateNotes: (raw.rate_notes as string) ?? null,
          areas: candidate.areas,
          languages: candidate.languages,
          specialties: candidate.specialties,
          restrictions: (raw.restrictions as string) ?? null,
          signals: result.signals,
        });
      } else {
        excluded.push({
          providerId: candidate.id,
          fullName: candidate.fullName,
          type: candidate.type,
          exclusion: result.exclusion,
        });
      }
    }

    eligible.sort((a, b) => compareEligible(a.signals, b.signals, a.fullName, b.fullName));


    out.set(String(kase.id), {
      caseId: String(kase.id),
      care: matchCase.care,
      schedule: matchCase.schedule,
      eligible,
      excluded,
    });
  }

  return out;
}

/**
 * One case's screen. Delegates, so the shaping exists once.
 *
 * `run` is destructured inside rather than taken apart in the signature, because the
 * caller may hand over a `tx` whose `query` is a bound method rather than an arrow
 * function, so destructuring it does not lose a receiver.
 */
export async function screenCase(
  run: Pick<Tx, 'query'>,
  caseId: string,
  today = new Date(),
): Promise<Shortlist | null> {
  return (await screenCases(run, [caseId], today)).get(caseId) ?? null;
}

/** The screen as the operator asks for it: recorded as a read, and counted. */
export async function shortlistFor(
  ctx: AuditContext,
  caseId: string,
  today = new Date(),
): Promise<Shortlist | null> {
  /*
   * THE SCREEN RUNS AS `ccn_match`, which cannot read `consents` — so "does marketing
   * consent affect matching" is answered by the catalogue rather than by a promise. See
   * `lib/consoleDb.ts` for the whole argument and for what the boundary does not cover.
   *
   * The audit and the metric below are the console's own writes and stay on the
   * console's handle: the matcher holds no write privilege anywhere, which is deliberate
   * — choosing who is on a bench is a read, and recording that somebody looked is not
   * part of choosing.
   */
  const db = await matchDb();
  const result = await screenCase(db, caseId, today);
  if (!result) return null;

  /*
   * Two independent writes, two transactions, so together. BOTH still happen — the audit
   * row is the § 3.8 record that somebody looked at this household's candidates, and the
   * metric is the § 8 series; neither is a guard for the other and neither is optional.
   * Both are after the `!result` return, so a case that does not resolve is still not
   * recorded as read.
   */
  await Promise.all([
    auditRead(ctx, 'case', caseId, { read: 'the candidate list' }),
    emit('shortlist_generated', { caseId },
      { candidateCount: result.eligible.length, excludedCount: result.excluded.length }),
  ]);

  return result;
}

/** Save the operator's chosen shortlist to the timeline. Not a referral — § 5 keeps these
 *  separate, and the referral action sits behind the disclosure gate. */
export async function saveShortlistToTimeline(
  ctx: AuditContext,
  caseId: string,
  providerIds: string[],
): Promise<void> {
  const handle = await consoleDb();
  const { insertTimeline } = await import('@/lib/domain/referral');
  await handle.transaction(async (tx) => {
    const names = await tx.query<{ full_name: string }>(
      `SELECT full_name FROM providers WHERE id = ANY($1::uuid[]) ORDER BY full_name`,
      [providerIds],
    );
    await insertTimeline(tx, {
      caseId,
      type: 'shortlist',
      author: ctx.actor,
      body: `Shortlist saved: ${names.map((n) => n.full_name).join(', ') || 'none'}.`,
    });
  });
}
