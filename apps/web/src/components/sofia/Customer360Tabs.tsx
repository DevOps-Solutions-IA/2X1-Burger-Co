'use client';

import { cn } from '@/lib/utils';
import { useRef } from 'react';
import type { SofiaCustomer360Section, SofiaCustomer360SectionKey } from '@/features/sofia/navigation';

export function Customer360Tabs({
  sections,
  active,
  onSelect,
  className,
  'data-testid': testId,
}: {
  sections: SofiaCustomer360Section[];
  active: SofiaCustomer360SectionKey;
  onSelect: (key: SofiaCustomer360SectionKey) => void;
  className?: string;
  'data-testid'?: string;
}) {
  const navigation = useRef<HTMLDivElement>(null);
  return (
    <div ref={navigation} className={cn('flex gap-1.5 overflow-x-auto pb-1', className)} role="tablist" aria-label="Ficha del cliente" data-testid={testId}>
      {sections.map((section, index) => {
        const isActive = section.key === active;
        return (
          <button
            key={section.key}
            type="button"
            role="tab"
            aria-selected={isActive}
            tabIndex={isActive ? 0 : -1}
            onClick={() => onSelect(section.key)}
            onKeyDown={(event) => {
              let next = index;
              if (event.key === 'ArrowRight') next = (index + 1) % sections.length;
              else if (event.key === 'ArrowLeft') next = (index - 1 + sections.length) % sections.length;
              else if (event.key === 'Home') next = 0;
              else if (event.key === 'End') next = sections.length - 1;
              else return;
              event.preventDefault();
              const target = sections[next];
              if (!target) return;
              onSelect(target.key);
              navigation.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
            }}
            className={cn(
              'flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border px-3.5 py-2 text-[12px] font-semibold transition-[background-color,border-color,box-shadow] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400 focus-visible:ring-offset-2',
              isActive
                ? 'border-brand-500 bg-brand-500 text-ink shadow-soft'
                : 'border-stone-200 bg-white text-stone-600 hover:border-brand-300 hover:bg-brand-50/60',
            )}
            data-testid={`sofia-customer360-tab-${section.key}`}
          >
            {section.label}
          </button>
        );
      })}
    </div>
  );
}
