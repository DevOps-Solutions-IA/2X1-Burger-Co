'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@/lib/utils';
import { findActiveSection, type SofiaNavSection } from '@/features/sofia/navigation';

/**
 * Nunca animar el color del TEXTO en hover/focus (`transition-colors` +
 * `hover:text-*`) en este componente: axe-core puede capturar un frame
 * intermedio de la transición con peor contraste que cualquiera de los
 * dos extremos (ya causó un fallo real de CI). El estado hover se
 * comunica solo con borde/fondo, nunca con el color de texto.
 */
export function SectionTabs({
  sections,
  className,
  label = 'Navegación de Sofía',
  'data-testid': testId,
}: {
  sections: SofiaNavSection[];
  className?: string;
  label?: string;
  'data-testid'?: string;
}) {
  const pathname = usePathname() ?? '';
  const active = findActiveSection(sections, pathname);

  return (
    <nav className={cn('flex flex-wrap gap-1.5 border-b border-stone-200 pb-3', className)} aria-label={label} data-testid={testId}>
      {sections.map((section) => {
        const isActive = section.key === active?.key;
        return (
          <Link
            key={section.key}
            href={section.href}
            aria-current={isActive ? 'page' : undefined}
            className={cn(
              'flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border px-3.5 py-2 text-[12px] font-semibold transition-[background-color,border-color,box-shadow] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400 focus-visible:ring-offset-2',
              isActive
                ? 'border-brand-500 bg-brand-500 text-ink shadow-soft'
                : 'border-stone-200 bg-white text-stone-600 hover:border-brand-300 hover:bg-brand-50/60',
            )}
            data-testid={`sofia-nav-tab-${section.key}`}
          >
            {section.label}
          </Link>
        );
      })}
    </nav>
  );
}
