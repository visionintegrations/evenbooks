import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Popover, PopoverAnchor, PopoverContent } from './popover';
import { Plus } from 'lucide-react';
import { cn } from '@/lib/cn';
import { fieldClass } from './input';

export interface ComboOption {
  value: string;
  label: string;
  sub?: string;
  /** Not offered in the list; only names a value that is already selected. */
  hidden?: boolean;
}

/**
 * Searchable dropdown with type-ahead and an optional "+ Add new" row (QBO pattern for customer,
 * product/service, account and vendor pickers). ARIA combobox with a listbox popup.
 */
/** Most options drawn at once. */
const MAX_VISIBLE = 100;

export function Combobox({
  options,
  value,
  onChange,
  placeholder,
  onAddNew,
  ariaLabel,
  id,
  className,
  invalid,
  inputClassName,
}: {
  options: ComboOption[];
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  onAddNew?: (text: string) => void;
  ariaLabel?: string;
  id?: string;
  className?: string;
  inputClassName?: string;
  invalid?: boolean;
}) {
  const listId = useId();
  const selected = options.find((o) => o.value === value);
  const [text, setText] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const blurTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // A blur timer still pending at unmount would fire after the component (or a test environment) is gone.
  useEffect(
    () => () => {
      if (blurTimer.current !== null) clearTimeout(blurTimer.current);
    },
    [],
  );
  const shown = text ?? selected?.label ?? '';

  const filtered = useMemo(() => {
    const s = (text ?? '').trim().toLowerCase();
    const offered = options.filter((o) => !o.hidden);
    return s
      ? offered.filter((o) => o.label.toLowerCase().includes(s) || o.sub?.toLowerCase().includes(s))
      : offered;
  }, [options, text]);
  // Thousands of rows make opening and arrow keys slow, so only the first matches are drawn; typing finds the rest.
  // When the list is cut, an exact name and then names starting with the text come first, so they are never cut off.
  const visible = useMemo(() => {
    if (filtered.length <= MAX_VISIBLE) return filtered;
    const s = (text ?? '').trim().toLowerCase();
    if (!s) return filtered.slice(0, MAX_VISIBLE);
    const rank = (o: ComboOption) => {
      const label = o.label.toLowerCase();
      return label === s ? 0 : label.startsWith(s) ? 1 : 2;
    };
    return [...filtered].sort((a, b) => rank(a) - rank(b)).slice(0, MAX_VISIBLE);
  }, [filtered, text]);
  const total = visible.length + (onAddNew ? 1 : 0);

  const commit = (index: number) => {
    if (onAddNew && index === 0) {
      onAddNew(text ?? '');
    } else {
      const opt = visible[index - (onAddNew ? 1 : 0)];
      if (opt) onChange(opt.value);
    }
    setText(null);
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <div className={cn('relative', className)}>
          <input
            ref={inputRef}
            id={id}
            role="combobox"
            aria-label={ariaLabel}
            aria-expanded={open}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-invalid={invalid || undefined}
            aria-activedescendant={open ? `${listId}-${active}` : undefined}
            value={shown}
            placeholder={placeholder}
            autoComplete="off"
            onFocus={() => setOpen(true)}
            onClick={() => setOpen(true)}
            onChange={(e) => {
              setText(e.target.value);
              setActive(onAddNew && e.target.value ? 1 : 0);
              setOpen(true);
            }}
            onBlur={() => {
              // Leave the typed text only while the list is open; otherwise revert to the selection.
              if (blurTimer.current !== null) clearTimeout(blurTimer.current);
              blurTimer.current = setTimeout(() => {
                blurTimer.current = null;
                setText(null);
              }, 120);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' || (e.altKey && e.key === 'ArrowDown')) {
                e.preventDefault();
                setOpen(true);
                setActive((a) => Math.min(total - 1, a + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActive((a) => Math.max(0, a - 1));
              } else if (e.key === 'Enter' && open) {
                e.preventDefault();
                commit(active);
              } else if (e.key === 'Tab' && open && text) {
                commit(active);
              } else if (e.key === 'Escape') {
                setText(null);
                setOpen(false);
              }
            }}
            className={cn(fieldClass, 'h-8', inputClassName)}
          />
        </div>
      </PopoverAnchor>
      <PopoverContent
        className="max-h-72 w-[var(--radix-popover-trigger-width)] min-w-64 overflow-y-auto p-1"
        onOpenAutoFocus={(e) => e.preventDefault()}
        onCloseAutoFocus={(e) => e.preventDefault()}
        onInteractOutside={(e) => {
          if (e.target === inputRef.current) e.preventDefault();
        }}
      >
        <ul id={listId} role="listbox" aria-label={ariaLabel}>
          {onAddNew ? (
            <li
              id={`${listId}-0`}
              role="option"
              aria-selected={active === 0}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => commit(0)}
              className={cn(
                'flex cursor-pointer items-center gap-1.5 rounded-sm px-2 py-1.5 text-sm font-medium text-primary',
                active === 0 && 'bg-primary-soft',
              )}
            >
              <Plus className="size-4" /> Add new{text ? `: ${text}` : ''}
            </li>
          ) : null}
          {visible.map((o, i) => {
            const idx = i + (onAddNew ? 1 : 0);
            return (
              <li
                key={o.value}
                id={`${listId}-${idx}`}
                role="option"
                aria-selected={o.value === value}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActive(idx)}
                onClick={() => commit(idx)}
                className={cn(
                  'cursor-pointer rounded-sm px-2 py-1.5 text-sm',
                  active === idx && 'bg-primary-soft',
                  o.value === value && 'font-semibold',
                )}
              >
                {o.label}
                {o.sub ? <span className="ml-2 text-xs text-subtle">{o.sub}</span> : null}
              </li>
            );
          })}
          {filtered.length === 0 ? <li className="px-2 py-1.5 text-sm text-subtle">No matches</li> : null}
          {filtered.length > visible.length ? (
            <li role="presentation" className="px-2 py-1.5 text-xs text-subtle">
              {(filtered.length - visible.length).toLocaleString('en-US')} more. Type to narrow the list.
            </li>
          ) : null}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
