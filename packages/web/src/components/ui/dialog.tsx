import { Dialog as D } from 'radix-ui';
import { X } from 'lucide-react';
import { cn } from '@/lib/cn';

export const Dialog = D.Root;
export const DialogTrigger = D.Trigger;
export const DialogClose = D.Close;

export function DialogContent({
  className,
  children,
  title,
  description,
  closeDisabled,
  ...props
}: React.ComponentProps<typeof D.Content> & {
  title: string;
  description?: string;
  /** Disable the close button (e.g. while the dialog is posting). */
  closeDisabled?: boolean;
}) {
  return (
    <D.Portal>
      <D.Overlay className="fixed inset-0 z-50 bg-black/40" />
      <D.Content
        className={cn(
          'fixed left-1/2 top-1/2 z-50 max-h-[85dvh] w-[min(640px,calc(100vw-1rem))] -translate-x-1/2 -translate-y-1/2 overflow-auto rounded-lg border border-border bg-surface p-5 text-fg shadow-lg',
          className,
        )}
        {...props}
      >
        <div className="mb-3 flex items-start justify-between gap-4">
          <div>
            <D.Title className="text-lg font-semibold">{title}</D.Title>
            {description ? (
              <D.Description className="mt-0.5 text-sm text-muted">{description}</D.Description>
            ) : (
              <D.Description className="sr-only">{title}</D.Description>
            )}
          </div>
          <D.Close
            aria-label="Close"
            disabled={closeDisabled}
            className="rounded-sm p-1 text-muted hover:bg-surface-hover disabled:opacity-50"
          >
            <X className="size-4" />
          </D.Close>
        </div>
        {children}
      </D.Content>
    </D.Portal>
  );
}

/** Right-side drawer (report Customize panel, help panel). */
export function SheetContent({
  className,
  children,
  title,
  side = 'right',
  ...props
}: React.ComponentProps<typeof D.Content> & { title: string; side?: 'right' | 'left' }) {
  return (
    <D.Portal>
      <D.Overlay className="fixed inset-0 z-50 bg-black/25" />
      <D.Content
        className={cn(
          'fixed inset-y-0 z-50 flex w-[min(400px,94vw)] flex-col border-border bg-surface text-fg shadow-lg',
          side === 'right' ? 'right-0 border-l' : 'left-0 border-r',
          className,
        )}
        {...props}
      >
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <D.Title className="text-base font-semibold">{title}</D.Title>
          <D.Description className="sr-only">{title}</D.Description>
          <D.Close aria-label="Close" className="rounded-sm p-1 text-muted hover:bg-surface-hover">
            <X className="size-4" />
          </D.Close>
        </div>
        {children}
      </D.Content>
    </D.Portal>
  );
}
