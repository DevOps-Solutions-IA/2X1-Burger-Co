import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/**
 * Marca de identidad puntual del agente SOFIA, junto al eyebrow de cada
 * página — el resto de la página usa el mismo blanco que
 * Inventario/Compras y necesita esa marca puntual.
 */
function SofiaModuleTag() {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-ink bg-ink px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.14em] text-brand-400">
      SOFIA
    </span>
  );
}

/**
 * Encabezado único de cada página. Contiene la ÚNICA descripción de la
 * página — los componentes hijos (cards, paneles) no deben repetir esta
 * descripción con otras palabras; si necesitan contexto adicional, debe
 * ser información nueva, no una paráfrasis.
 */
export function PageHeader({
  eyebrow,
  title,
  description,
  statusBadges,
  actions,
  className,
  'data-testid': testId,
}: {
  eyebrow: string;
  title: string;
  description?: string;
  statusBadges?: ReactNode;
  actions?: ReactNode;
  className?: string;
  'data-testid'?: string;
}) {
  return (
    <header
      className={cn(
        'flex flex-col gap-3 border-b border-stone-200 pb-4 lg:flex-row lg:items-end lg:justify-between',
        className,
      )}
      data-testid={testId}
    >
      <div className="min-w-0 max-w-3xl">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-[10px] font-semibold uppercase tracking-[0.22em] text-brand-900">{eyebrow}</p>
          <SofiaModuleTag />
          {statusBadges && <div className="flex flex-wrap items-center gap-1.5">{statusBadges}</div>}
        </div>
        <h1 className="mt-2 text-[1.66rem] font-bold leading-tight tracking-tight text-ink lg:text-[1.86rem]">{title}</h1>
        {description ? <p className="mt-1.5 max-w-[64ch] text-[13px] leading-6 text-stone-600">{description}</p> : null}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}
