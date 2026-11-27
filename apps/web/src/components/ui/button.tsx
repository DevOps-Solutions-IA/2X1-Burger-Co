import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const buttonVariants = cva(
  'inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-xl text-sm font-bold leading-none text-center transition motion-safe:active:scale-[0.99] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-100 disabled:pointer-events-none disabled:cursor-not-allowed',
  {
    variants: {
      variant: {
        default: 'bg-brand-500 text-ink shadow-soft hover:bg-brand-600 active:bg-brand-700 disabled:bg-stone-200 disabled:text-stone-700',
        secondary: 'bg-white text-ink ring-1 ring-stone-200 hover:bg-stone-50 disabled:bg-stone-100 disabled:text-stone-700',
        ghost: 'bg-transparent text-stone-600 hover:bg-stone-100 hover:text-ink disabled:bg-stone-50 disabled:text-stone-600',
      },
      size: {
        // Mobile: content-sized and discreet. From sm up the original
        // minimum widths return so desktop rhythm stays unchanged.
        default: 'h-11 min-w-0 px-4 sm:min-w-[8.75rem] sm:px-5',
        sm: 'h-10 min-w-0 px-3 text-[12px] sm:h-10 sm:min-w-[7.25rem] sm:px-4 sm:text-[13px]',
        lg: 'h-12 min-w-0 px-5 text-[15px] sm:min-w-[10rem] sm:px-6 sm:text-base',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

export const Button = React.memo(function Button({ className, variant, size, asChild = false, ...props }: ButtonProps) {
  const Comp = asChild ? Slot : 'button';
  return <Comp className={cn(buttonVariants({ variant, size, className }))} {...props} />;
});
