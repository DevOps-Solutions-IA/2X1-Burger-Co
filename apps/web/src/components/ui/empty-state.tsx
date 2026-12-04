import type { ReactNode } from 'react';
import { Inbox } from 'lucide-react';
import { cn } from '@/lib/utils';

export function EmptyState({
  title,
  description,
  action,
  className,
  icon,
}: {
  title: string;
  description: string;
  action?: ReactNode;
  className?: string;
  icon?: ReactNode;
}) {
  return (
    <div
      className={cn(
        'min-w-0 rounded-[1.35rem] border border-dashed border-stone-200 bg-stone-50/85 px-4 py-5 text-center sm:px-5 sm:py-6',
        className,
      )}
    >
      <div className="mx-auto flex h-9 w-9 items-center justify-center rounded-[1rem] bg-white text-stone-400 shadow-sm" aria-hidden="true">
        {icon ?? <Inbox className="h-5 w-5" />}
      </div>
      <h2 className="mt-3 break-words text-[14px] font-semibold leading-snug text-ink [overflow-wrap:anywhere]">{title}</h2>
      <p className="mx-auto mt-2 max-w-md break-words text-[12.5px] leading-relaxed text-stone-600 [overflow-wrap:anywhere]">{description}</p>
      {action ? <div className="mt-4 flex flex-wrap justify-center gap-2">{action}</div> : null}
    </div>
  );
}
