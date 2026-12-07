/**
 * The audit context for the current request. Every query-layer call takes one, so no
 * read or write is recorded without an actor.
 */
import { cache } from 'react';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { getOperator } from '@/lib/auth';
import type { AuditContext } from '@/lib/audit';

/**
 * Cached for the length of one request, for two reasons.
 *
 * The app layout and the page it wraps each call this, so every console screen looked
 * the session up twice — two round trips joining `sessions` to `users` before either
 * had asked the database anything about the screen itself.
 *
 * And the `ctx` it returns is the cache key everything downstream is memoised on: the
 * roster's three statements in `lib/queries/providers.ts` are deduplicated per request
 * by argument identity, which only holds if the layout and the page are handed the SAME
 * context object rather than two equal ones.
 *
 * React's `cache` is a no-op outside a render, so a test or a script that calls this
 * twice still gets two lookups.
 */
export const requireOperator = cache(async (): Promise<{ operator: { email: string; displayName: string }; ctx: AuditContext }> => {
  const operator = await getOperator();
  if (!operator) redirect('/login');
  const h = await headers();
  return {
    operator,
    ctx: {
      actor: operator.email,
      ip: h.get('x-forwarded-for')?.split(',')[0]?.trim() ?? null,
      userAgent: h.get('user-agent'),
    },
  };
});
