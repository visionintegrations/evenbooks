/** Toolbar shared by the Sales and Expense transaction lists (spec 4.0): Type, Status, Date, contact, search. */
import { Search } from 'lucide-react';
import { Select } from '@/components/ui/input';
import { DATE_RANGES, type DateRange, type TxnFilter } from './transaction-filters';

export interface TypeOption {
  value: string;
  label: string;
}

export function TxnToolbar({
  filter,
  onChange,
  typeOptions,
  typeValue,
  onType,
  contactLabel,
  contacts,
  searchPlaceholder,
}: {
  filter: TxnFilter;
  onChange: (patch: Partial<TxnFilter>) => void;
  typeOptions: TypeOption[];
  typeValue: string;
  onType: (value: string) => void;
  contactLabel: string;
  contacts: { id: string; name: string }[];
  searchPlaceholder: string;
}) {
  return (
    <div className="mt-4 flex flex-wrap items-end gap-3">
      <label className="text-xs font-medium text-muted">
        Type
        <Select
          aria-label="Type"
          className="mt-1 w-44"
          value={typeValue}
          onChange={(e) => onType(e.target.value)}
        >
          {typeOptions.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      </label>
      <label className="text-xs font-medium text-muted">
        Status
        <Select
          aria-label="Status"
          className="mt-1 w-32"
          value={filter.status}
          onChange={(e) => onChange({ status: e.target.value as TxnFilter['status'] })}
        >
          <option value="all">All</option>
          <option value="open">Open</option>
          <option value="overdue">Overdue</option>
          <option value="paid">Paid</option>
        </Select>
      </label>
      <label className="text-xs font-medium text-muted">
        Date
        <Select
          aria-label="Date"
          className="mt-1 w-36"
          value={filter.date}
          onChange={(e) => onChange({ date: e.target.value as DateRange })}
        >
          {DATE_RANGES.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </Select>
      </label>
      <label className="text-xs font-medium text-muted">
        {contactLabel}
        <Select
          aria-label={contactLabel}
          className="mt-1 w-52"
          value={filter.contactId}
          onChange={(e) => onChange({ contactId: e.target.value })}
        >
          <option value="">All</option>
          {contacts.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      </label>
      <label className="relative">
        <span className="sr-only">Search transactions</span>
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-subtle" />
        <input
          type="search"
          value={filter.search}
          onChange={(e) => onChange({ search: e.target.value })}
          placeholder={searchPlaceholder}
          className="h-8 w-64 rounded-sm border border-border-strong bg-surface pl-8 pr-2 text-sm outline-none focus:border-primary"
        />
      </label>
    </div>
  );
}

/** Contacts that appear in the rows, sorted by name (the contact filter's options). */
export function contactsOf(rows: { contactId: string; contactName: string }[]) {
  const m = new Map<string, string>();
  for (const r of rows) if (r.contactId && r.contactName) m.set(r.contactId, r.contactName);
  return [...m].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
}
