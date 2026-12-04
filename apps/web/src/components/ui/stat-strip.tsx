import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export type StatTone = 'neutral' | 'success' | 'brand' | 'danger' | 'ink' | 'warning';

export type StatItem = {
  label: string;
  value: ReactNode;
  tone?: StatTone;
  hint?: string;
  /** Let the item use the full strip width (useful for an odd trailing item). */
  wide?: boolean;
};

const toneClasses: Record<StatTone, string> = {
  neutral: 'bg-stone-50 text-stone-700',
  success: 'bg-emerald-50 text-emerald-800',
  brand: 'bg-brand-50 text-brand-900',
  danger: 'bg-red-50 text-red-800',
  ink: 'bg-stone-900 text-white',
  warning: 'bg-amber-50 text-amber-900',
};

/**
 * Compact, high-density indicator strip.
 *
 * Level 3 of the KPI hierarchy: the numbers an operator needs while working,
 * without the vertical cost of a full metric card. Use MetricCard for the
 * primary level on tablet and desktop.
 */
export function StatStrip({
  items,
  label,
  columns = 2,
  className,
}: {
  items: StatItem[];
  label: string;
  columns?: 2 | 3;
  className?: string;
}) {
  return (
    <dl
      aria-label={label}
      className={cn('grid gap-1.5', columns === 3 ? 'grid-cols-3' : 'grid-cols-2', className)}
    >
      {items.map((item) => {
        const tone = item.tone ?? 'neutral';
        return (
          <div
            key={item.label}
            className={cn(
              'flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded-xl px-2.5 py-2',
              toneClasses[tone],
              item.wide && 'col-span-full',
            )}
          >
            <dt className="min-w-0 break-words text-[11px] font-semibold leading-tight [overflow-wrap:anywhere]">{item.label}</dt>
            <dd className="numeric-tabular min-w-0 max-w-full break-words text-[15px] font-extrabold leading-tight [overflow-wrap:anywhere]">
              {item.value}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
