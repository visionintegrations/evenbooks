import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Button } from '@/components/ui/button';
import { LoadError, Loading } from '@/components/ui/query-state';
import { fxQ, q } from '@/data/queries';
import { MoneyBar } from '@/features/customers/MoneyBar';
import { invoiceSegments } from '@/features/invoices/invoice-segments';
import { todayIso } from '@/lib/dates';

const LINKS: { label: string; to: string; note: string }[] = [
  { label: 'All sales', to: '/sales/all', note: 'Every sales transaction in one list' },
  { label: 'Invoices', to: '/invoices', note: 'Open, overdue and paid invoices' },
  { label: 'Estimates', to: '/estimates', note: 'Quotes waiting for an answer' },
  { label: 'Customers', to: '/customers', note: 'Balances and contact details' },
  { label: 'Products and services', to: '/products', note: 'What you sell and its prices' },
  { label: 'Deposits', to: '/deposits', note: 'Money customers paid in advance' },
];

/**
 * Sales & Get Paid → Overview (design/m8-p9-small-items.md section 4): where the money stands, using the same
 * money bar as the Invoices list, plus shortcuts into the sales lists and forms.
 */
export function SalesOverviewPage() {
  const invoices = useQuery(q.invoices());
  const navigate = useNavigate();
  const fxSettings = useQuery(fxQ.settings()).data;
  const segments = invoiceSegments(invoices.data ?? [], todayIso(), fxSettings);
  return (
    <div className="mx-auto max-w-[1180px] px-6 py-5">
      <h1 className="text-2xl font-semibold tracking-tight">Sales overview</h1>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button variant="primary" onClick={() => void navigate({ to: '/invoices/new' })}>
          Create invoice
        </Button>
        <Button onClick={() => void navigate({ to: '/receive-payment' })}>Receive payment</Button>
        <Button onClick={() => void navigate({ to: '/estimates/new' })}>Create estimate</Button>
        <Button onClick={() => void navigate({ to: '/customers', search: { new: '1' } })}>
          Add customer
        </Button>
      </div>
      <h2 className="mt-6 text-base font-semibold">Invoices</h2>
      {invoices.isError ? (
        <LoadError className="mt-3" error={invoices.error} onRetry={() => void invoices.refetch()} />
      ) : invoices.isPending ? (
        <Loading />
      ) : (
        <MoneyBar
          className="mt-2"
          segments={segments}
          active={null}
          onSelect={(segment) => void navigate({ to: '/invoices', search: segment ? { segment } : {} })}
        />
      )}
      <h2 className="mt-6 text-base font-semibold">Go to</h2>
      <ul className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {LINKS.map((l) => (
          <li key={l.to} className="rounded-lg border border-border bg-surface p-3">
            <Link to={l.to} className="font-medium text-primary hover:underline">
              {l.label}
            </Link>
            <p className="mt-0.5 text-sm text-muted">{l.note}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
