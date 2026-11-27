import type { ReactNode } from 'react';
export function SectionTitle({
  eyebrow,
  title,
  description,
  actions,
  status,
}: {
  eyebrow: string;
  title: string;
  description: string;
  actions?: ReactNode;
  status?: ReactNode;
}) {
  return (
    <header className="flex flex-col gap-2.5 sm:gap-3 lg:flex-row lg:items-end lg:justify-between">
      <div className="min-w-0 max-w-3xl">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-[9.5px] font-semibold uppercase tracking-[0.22em] text-brand-900 sm:text-[10px] sm:tracking-[0.24em]">{eyebrow}</p>
          {status}
        </div>
        <h1 className="mt-1.5 text-[1.35rem] font-bold leading-tight tracking-tight text-ink sm:mt-2 sm:text-[1.66rem] lg:text-[1.86rem]">{title}</h1>
        <p className="mt-1 hidden max-w-[62ch] text-[12.5px] leading-5.5 text-stone-600 sm:block lg:text-[13.5px] lg:leading-6">
          {description}
        </p>
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2 sm:gap-2.5">{actions}</div> : null}
    </header>
  );
}
