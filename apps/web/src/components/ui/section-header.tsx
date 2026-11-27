import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/**
 * In-card section header.
 *
 * Level 2 of the type hierarchy: the title of a block inside a page. The
 * explanatory line is desktop-only so mobile keeps a single, scannable line.
 */
export function SectionHeader({
  title,
  description,
  badge,
  actions,
  id,
  className,
}: {
  title: string;
  description?: string;
  badge?: ReactNode;
  actions?: ReactNode;
  id?: string;
  className?: string;
}) {
  return (
    <div className={cn('flex items-start justify-between gap-3', className)}>
      <div className="min-w-0">
        <h2
          id={id}
          className="text-[15px] font-extrabold leading-tight tracking-tight text-ink sm:text-lg sm:font-semibold"
        >
          {title}
        </h2>
        {description ? (
          <p className="mt-1 hidden text-[13px] leading-6 text-stone-500 sm:block">{description}</p>
        ) : null}
      </div>
      {badge || actions ? (
        <div className="flex shrink-0 items-center gap-2">
          {badge}
          {actions}
        </div>
      ) : null}
    </div>
  );
}
