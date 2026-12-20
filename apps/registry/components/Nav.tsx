'use client';

/**
 * The console's nav, as a client component so it can say where you are.
 *
 * WHY IT MOVED OUT OF THE LAYOUT. Sixteen links rendered identically on every screen —
 * no `aria-current` anywhere in the application, and no conditional styling on the nav
 * at all. On a flat sixteen-item nav that wraps to two rows, and where `/cases`,
 * `/match` and `/roster` all render similar tables of households and providers, "which
 * screen am I on" is a real question the page did not answer.
 *
 * `usePathname` needs a client component, and the counts are computed in the layout
 * where the three reads are already batched — so they come in as props rather than
 * being fetched again here.
 *
 * WEIGHT AND AN UNDERLINE, not colour. The active item has to be distinguishable without
 * relying on hue, which is the same rule the status badges in `ui.tsx` already follow.
 */
import * as React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Count } from '@/components/ui';

export interface NavItem {
  href: string;
  label: string;
  /** What this screen's badge counts, said as the operator would say it. */
  noun?: string;
  /** First of a group: draws a rule before it. See `NAV` for what the groups are. */
  group?: boolean;
}

export function Nav({ items, counts }: {
  items: readonly NavItem[];
  counts: Record<string, number>;
}) {
  const pathname = usePathname();

  return (
    <nav className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
      {items.map((item) => {
        /*
         * A prefix match, so `/cases/abc123` still marks Cases — but anchored at a
         * segment boundary, or `/register` would light up for `/registry-anything` and
         * `/match` for `/matching`.
         */
        const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
        const n = counts[item.href];
        return (
          <React.Fragment key={item.href}>
            {/*
              * A rule rather than a heading. Three words above a sixteen-link row would
              * take a line of their own on every screen to say something an operator
              * learns once; the break alone is enough to stop Requests and Compliance
              * reading as neighbours.
              */}
            {item.group ? (
              <span aria-hidden className="mx-1 h-4 w-px self-center"
                style={{ background: 'var(--color-line-strong)' }} />
            ) : null}
          <Link
            href={item.href}
            aria-current={active ? 'page' : undefined}
            className={active
              ? 'inline-flex items-center gap-1.5 py-1 font-semibold underline underline-offset-4'
              : 'inline-flex items-center gap-1.5 py-1 underline-offset-4 hover:underline'}
          >
            {item.label}
            {n !== undefined && item.noun ? <Count n={n} noun={item.noun} /> : null}
          </Link>
          </React.Fragment>
        );
      })}
    </nav>
  );
}
