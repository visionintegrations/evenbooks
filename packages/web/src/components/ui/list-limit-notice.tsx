import { useQuery } from '@tanstack/react-query';
import { Info } from 'lucide-react';
import { q } from '@/data/queries';
import { LIST_LIMIT, type ListTotals } from '@/data/types';

const LABEL: Record<keyof ListTotals, string> = {
  customers: 'customers',
  invoices: 'invoices',
  payments: 'payments',
  salesReceipts: 'sales receipts',
  creditMemos: 'credit memos',
};

/**
 * Lists load the first LIST_LIMIT rows (no server paging yet). When the engine reports more, say so, because
 * balances, overdue amounts and filters on the page only cover what was loaded.
 */
export function ListLimitNotice({ lists }: { lists: (keyof ListTotals)[] }) {
  const { data } = useQuery(q.listTotals());
  if (!data) return null;
  const over = lists.filter((k) => data[k] > LIST_LIMIT);
  if (!over.length) return null;
  return (
    <p role="status" className="mt-3 flex items-center gap-2 rounded-md bg-warning-soft px-3 py-2 text-sm">
      <Info className="size-4 shrink-0 text-warning" aria-hidden />
      Showing the first {LIST_LIMIT.toLocaleString('en-US')}{' '}
      {over.map((k) => `${LABEL[k]} (of ${data[k].toLocaleString('en-US')})`).join(', ')}. Totals and filters
      on this page cover only those.
    </p>
  );
}
