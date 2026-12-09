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
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Count } from '@/components/ui';

export interface NavItem {
  href: string;
  label: string;
  /** What this screen's badge counts, said as the operator would say it. */
  noun?: string;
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
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? 'page' : undefined}
            className={active
              ? 'inline-flex items-center gap-1.5 py-1 font-semibold underline underline-offset-4'
              : 'inline-flex items-center gap-1.5 py-1 underline-offset-4 hover:underline'}
          >
            {item.label}
            {n !== undefined && item.noun ? <Count n={n} noun={item.noun} /> : null}
          </Link>
        );
      })}
    </nav>
  );
}
