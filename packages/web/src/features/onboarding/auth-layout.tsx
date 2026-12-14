/**
 * The frame every "Get in" page shares: no shell, a centred card under the Evenbooks logo (same look as the
 * sign-in page), plus a labelled field with its error and a server-error banner.
 */
import type { ReactNode } from 'react';
import { Logo } from '@/components/brand/Logo';
import { Label } from '@/components/ui/input';
import { cn } from '@/lib/cn';

export function AuthCard({
  title,
  intro,
  children,
  footer,
  wide = false,
}: {
  title: ReactNode;
  intro?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  return (
    <div className="flex min-h-full items-center justify-center bg-bg px-4 py-10">
      <div className={cn('w-full', wide ? 'max-w-[520px]' : 'max-w-[420px]')}>
        <div className="mb-6 flex justify-center text-2xl text-primary">
          <Logo />
        </div>
        <main className="rounded-lg border border-border bg-surface p-7 shadow-md">
          <h1 className="text-xl font-semibold">{title}</h1>
          {intro ? <div className="mt-1 text-sm text-muted">{intro}</div> : null}
          <div className="mt-5">{children}</div>
        </main>
        {footer ? <div className="mt-4 text-center text-sm text-muted">{footer}</div> : null}
      </div>
    </div>
  );
}

export function FormField({
  id,
  label,
  error,
  hint,
  children,
}: {
  id: string;
  label: ReactNode;
  error?: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint && !error ? (
        <p id={`${id}-hint`} className="mt-1 text-xs text-muted">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} className="mt-1 text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** `aria-*` props that tie an input to its FormField error or hint. */
export const describedBy = (id: string, error?: string, hint?: boolean) => ({
  'aria-invalid': Boolean(error),
  'aria-describedby': error ? `${id}-error` : hint ? `${id}-hint` : undefined,
});

export function ErrorBanner({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="rounded-sm bg-danger-soft px-3 py-2 text-sm text-danger">
      {children}
    </p>
  );
}

export function Spinner({ label }: { label: string }) {
  return (
    <div role="status" className="flex items-center gap-3 text-sm text-muted">
      <span
        aria-hidden
        className="size-5 animate-spin rounded-full border-2 border-border-strong border-t-primary"
      />
      {label}
    </div>
  );
}
