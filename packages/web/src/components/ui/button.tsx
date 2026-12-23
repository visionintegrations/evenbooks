import { forwardRef, type ButtonHTMLAttributes, type ReactElement, type ReactNode } from 'react';
import { Slot } from 'radix-ui';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/cn';
import { isChangingCommand, useWriteLock } from '@/lib/write-lock';

export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        primary: 'bg-primary text-primary-fg hover:bg-primary-hover shadow-sm',
        accent: 'bg-accent text-white hover:brightness-110 shadow-sm',
        secondary: 'border border-border-strong bg-surface text-fg hover:bg-surface-hover shadow-sm',
        ghost: 'text-fg hover:bg-surface-hover',
        link: 'text-primary underline-offset-2 hover:underline px-0 h-auto',
        danger: 'bg-danger text-white hover:brightness-110',
        // Buttons on the dark sticky form footer
        footer: 'border border-white/25 text-footer-bar-fg hover:bg-white/10',
        'footer-primary': 'bg-cta text-cta-fg hover:bg-cta-hover',
        cta: 'bg-cta text-cta-fg hover:bg-cta-hover shadow-sm',
      },
      size: {
        sm: 'h-7 px-2.5 text-[13px] max-md:h-10',
        md: 'h-8 px-3 text-sm max-md:h-10',
        lg: 'h-10 px-4 text-sm',
        icon: 'size-8 max-md:size-10',
        'icon-sm': 'size-7',
      },
    },
    defaultVariants: { variant: 'secondary', size: 'md' },
  },
);

export interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean;
  /** Stays usable by a view-only role: it only filters, prints, downloads, closes or goes to another screen. */
  readOnlyOk?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild, type, readOnlyOk, ...props }, ref) => {
    const locked = useWriteLock();
    const acts =
      ['primary', 'cta', 'footer-primary', 'danger'].includes(variant ?? '') ||
      type === 'submit' ||
      isChangingCommand(props.children);
    if (locked && !readOnlyOk && acts) {
      // A link can't be disabled, so it becomes a disabled button with the same label.
      const child = props.children as ReactElement<{ children?: ReactNode }>;
      return (
        <button
          ref={ref}
          type="button"
          className={cn(buttonVariants({ variant, size }), className)}
          aria-label={props['aria-label']}
          disabled
        >
          {asChild ? child.props.children : props.children}
        </button>
      );
    }
    const Comp = asChild ? Slot.Root : 'button';
    return (
      <Comp
        ref={ref}
        type={asChild ? undefined : (type ?? 'button')}
        className={cn(buttonVariants({ variant, size }), className)}
        {...props}
      />
    );
  },
);
Button.displayName = 'Button';
