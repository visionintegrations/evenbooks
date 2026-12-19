import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowDownRight,
  ArrowUpRight,
  Eye,
  EyeOff,
  FilePlus2,
  Landmark,
  Receipt,
  Send,
  SlidersHorizontal,
  Wallet,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/misc';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Checkbox } from '@/components/ui/checkbox';
import { q } from '@/data/queries';
import { membersQ } from '@/data/members/queries';
import { useIsSampleData } from '@/data/use-sample-data';
import type { AgingRow, Section } from '@/data/home';
import { formatMoney, type Cents } from '@/lib/money';
import { cn } from '@/lib/cn';
import { useLocalStorage } from '@/lib/use-local-storage';
import { CURRENT_USER } from '@/mocks/fixtures/company';
import { AppName } from '@/components/brand/AppName';

const WIDGETS = [
  { id: 'bank', label: 'Bank accounts' },
  { id: 'pnl', label: 'Profit & loss' },
  { id: 'expenses', label: 'Expenses' },
  { id: 'invoices', label: 'Invoices' },
  { id: 'sales', label: 'Sales' },
  { id: 'aging', label: 'Accounts receivable / payable' },
] as const;
type WidgetId = (typeof WIDGETS)[number]['id'];

const SHORTCUTS = [
  { label: 'Create invoice', to: '/invoices/new', icon: FilePlus2 },
  { label: 'Record expense', to: '/new/expense', icon: Receipt },
  { label: 'Receive payment', to: '/new/receive-payment', icon: Wallet },
  { label: 'Pay bills', to: '/new/pay-bills', icon: Send },
  { label: 'Add bank deposit', to: '/bank-deposits/new', icon: Landmark },
];

/** Home dashboard (spec 1.4): shortcuts strip + widget grid, privacy toggle, customise. */
export function DashboardPage() {
  const { data, isLoading, isError, refetch } = useQuery(q.dashboard());
  const me = useQuery(membersQ.me());
  const sample = useIsSampleData();
  const firstName = me.data?.firstName || (sample ? CURRENT_USER.firstName : '');
  const [privacy, setPrivacy] = useLocalStorage('evenbooks.dashboard.privacy', false);
  const [hidden, setHidden] = useLocalStorage<WidgetId[]>('evenbooks.dashboard.hidden', []);
  const m = (cents: number, opts?: Parameters<typeof formatMoney>[1]) =>
    privacy ? '••••' : formatMoney(cents, { symbol: true, ...opts });
  const show = (id: WidgetId) => !hidden.includes(id);
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';

  return (
    <div className="mx-auto max-w-[1280px] px-6 py-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-sm text-muted">{firstName ? `${greeting}, ${firstName}` : greeting}</p>
          <h1 className="text-2xl font-semibold tracking-tight">Home</h1>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="ghost" onClick={() => setPrivacy(!privacy)} aria-pressed={privacy}>
            {privacy ? <EyeOff /> : <Eye />}
            Privacy
          </Button>
          <Popover>
            <PopoverTrigger asChild>
              <Button>
                <SlidersHorizontal /> Customize
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-60">
              <p className="mb-2 text-sm font-semibold">Show widgets</p>
              <ul className="space-y-2">
                {WIDGETS.map((w) => (
                  <li key={w.id} className="flex items-center gap-2 text-sm">
                    <Checkbox
                      id={`w-${w.id}`}
                      checked={show(w.id)}
                      onCheckedChange={(v) =>
                        setHidden(v ? hidden.filter((x) => x !== w.id) : [...hidden, w.id])
                      }
                    />
                    <label htmlFor={`w-${w.id}`}>{w.label}</label>
                  </li>
                ))}
              </ul>
            </PopoverContent>
          </Popover>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap gap-2" aria-label="Shortcuts">
        {SHORTCUTS.map((s) => {
          const Icon = s.icon;
          return (
            <Link
              key={s.label}
              to={s.to}
              className="flex items-center gap-2 rounded-full border border-border bg-surface px-3.5 py-1.5 text-sm font-medium shadow-sm hover:border-primary hover:text-primary"
            >
              <Icon className="size-4 text-primary" />
              {s.label}
            </Link>
          );
        })}
      </div>

      {isLoading ? (
        <p className="mt-10 text-muted">Loading…</p>
      ) : isError || !data ? (
        <div role="alert" className="mt-10 rounded-md border border-border bg-surface p-4 text-sm">
          <p className="font-medium">Home could not be loaded.</p>
          <Button className="mt-2" onClick={() => void refetch()}>
            Try again
          </Button>
        </div>
      ) : (
        <div className="mt-5 grid grid-cols-1 gap-4 lg:grid-cols-3">
          {show('pnl') ? (
            <Slot title="Profit & loss" section={data.pnl}>
              {(pnl) => (
                <Card className="pb-4">
                  <CardHeader
                    title="Profit & loss"
                    action={<span className="text-xs text-muted">{pnl.period}</span>}
                  />
                  <div className="px-4 pt-2">
                    <p className="text-xs text-muted">Net profit</p>
                    <p className="num text-[28px] font-semibold tracking-tight">{m(pnl.netIncome)}</p>
                    <p className="mt-0.5 flex items-center gap-1 text-xs text-muted">
                      {changeText(pnl.netIncome, pnl.priorNetIncome, privacy)}
                    </p>
                    <div className="mt-4 space-y-2.5">
                      <BarRow label="Income" value={m(pnl.income)} pct={100} color="bg-chart-1" />
                      <BarRow
                        label="Expenses"
                        value={m(pnl.expenses)}
                        pct={pnl.income > 0 ? (pnl.expenses / pnl.income) * 100 : 0}
                        color="bg-chart-3"
                      />
                    </div>
                    {data.toReview ? (
                      <Link
                        to="/banking"
                        className="mt-4 inline-block text-xs font-medium text-primary hover:underline"
                      >
                        {data.toReview} transactions to review
                      </Link>
                    ) : null}
                  </div>
                </Card>
              )}
            </Slot>
          ) : null}

          {show('expenses') ? (
            <Slot title="Expenses" section={data.expenses}>
              {(items) => (
                <Card className="pb-4">
                  <CardHeader
                    title="Expenses"
                    action={<span className="text-xs text-muted">This month</span>}
                  />
                  {items.length ? (
                    <ExpensesDonut
                      items={items}
                      total={items.reduce((t, i) => t + i.amount, 0)}
                      privacy={privacy}
                    />
                  ) : (
                    <Empty text="No expenses this month." to="/new/expense" cta="Record an expense" />
                  )}
                </Card>
              )}
            </Slot>
          ) : null}

          {show('bank') ? (
            <Slot title="Bank accounts" section={data.bank} className="lg:row-span-2">
              {(accounts) => (
                <Card className="pb-2 lg:row-span-2">
                  <CardHeader
                    title="Bank accounts"
                    action={
                      <Link to="/banking" className="text-xs font-medium text-primary hover:underline">
                        Go to registers
                      </Link>
                    }
                  />
                  {accounts.length ? (
                    <ul className="mt-2">
                      {accounts.map((a) => (
                        <li key={a.id} className="border-t border-border first:border-t-0">
                          <Link to="/banking" className="block px-4 py-3 hover:bg-surface-hover">
                            <div className="flex items-center justify-between">
                              <span className="font-medium">{a.name}</span>
                              {a.toReview ? (
                                <span className="rounded-full bg-primary-soft px-2 py-0.5 text-xs font-medium text-primary">
                                  {a.toReview} to review
                                </span>
                              ) : null}
                            </div>
                            <dl className="mt-1.5 grid grid-cols-2 gap-x-2 text-xs">
                              <dt className="text-muted">Bank balance</dt>
                              <dd className="num text-right">
                                {a.bankBalance === null ? '—' : m(a.bankBalance)}
                              </dd>
                              <dt className="text-muted">
                                In <AppName />
                              </dt>
                              <dd className="num text-right">{m(a.booksBalance)}</dd>
                            </dl>
                            {a.updated ? (
                              <p className="mt-1 text-[11px] text-subtle">Updated {a.updated}</p>
                            ) : null}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <Empty text="No bank accounts yet." to="/banking" cta="Add a bank account" />
                  )}
                  <div className="border-t border-border px-4 py-2.5">
                    <Link to="/banking" className="text-xs font-medium text-primary hover:underline">
                      Connect accounts
                    </Link>
                  </div>
                </Card>
              )}
            </Slot>
          ) : null}

          {show('invoices') ? (
            <Slot title="Invoices" section={data.invoices}>
              {(inv) => (
                <Card className="pb-4">
                  <CardHeader title="Invoices" />
                  <div className="space-y-4 px-4 pt-2">
                    <SplitBar
                      heading="Unpaid"
                      sub={`${inv.openCount} open`}
                      a={{ label: 'Overdue', value: inv.unpaidOverdue, color: 'bg-danger' }}
                      b={{ label: 'Not due yet', value: inv.unpaidNotDue, color: 'bg-chart-5' }}
                      fmt={m}
                    />
                    <div>
                      <p className="text-xs">
                        <span className="font-semibold">Paid</span>{' '}
                        <span className="text-muted">· Last 30 days</span>
                      </p>
                      {inv.paidLast30 === null ? (
                        <p className="mt-1 text-sm text-muted">Payments could not be loaded.</p>
                      ) : (
                        <p className="num mt-1 text-lg font-semibold">{m(inv.paidLast30)}</p>
                      )}
                    </div>
                    {inv.openCount === 0 && inv.paidLast30 === 0 ? (
                      <Empty text="No invoices yet." to="/invoices/new" cta="Create an invoice" />
                    ) : null}
                  </div>
                </Card>
              )}
            </Slot>
          ) : null}

          {show('sales') ? (
            <Slot title="Sales" section={data.sales}>
              {(sales) => (
                <Card className="pb-4">
                  <CardHeader
                    title="Sales"
                    action={<span className="text-xs text-muted">Last 12 months</span>}
                  />
                  <div className="px-4 pt-2">
                    <p className="text-xs text-muted">This month</p>
                    <p className="num text-xl font-semibold">{m(sales[sales.length - 1]?.amount ?? 0)}</p>
                    {sales.length > 1 ? <SalesTrend points={sales} /> : null}
                  </div>
                </Card>
              )}
            </Slot>
          ) : null}

          {show('aging') && !(data.ar.status === 'denied' && data.ap.status === 'denied') ? (
            <Card className="pb-4 lg:col-span-2">
              <CardHeader title="Accounts receivable and payable" />
              <div className="grid grid-cols-1 gap-6 px-4 pt-3 sm:grid-cols-2">
                <AgingSlot
                  title="Receivable (A/R)"
                  section={data.ar}
                  fmt={m}
                  icon={<ArrowDownRight className="size-3.5 text-positive" />}
                />
                <AgingSlot
                  title="Payable (A/P)"
                  section={data.ap}
                  fmt={m}
                  icon={<ArrowUpRight className="size-3.5 text-warning" />}
                />
              </div>
            </Card>
          ) : null}
        </div>
      )}
    </div>
  );
}

/** One card's data: hidden when the role cannot see it, a plain message when it could not be read. */
function Slot<T>({
  title,
  section,
  className,
  children,
}: {
  title: string;
  section: Section<T>;
  className?: string;
  children: (data: T) => React.ReactNode;
}) {
  if (section.status === 'denied') return null;
  if (section.status === 'error')
    return (
      <Card className={cn('pb-4', className)}>
        <CardHeader title={title} />
        <p role="alert" className="px-4 pt-2 text-sm text-muted">
          This could not be loaded right now. Try again in a moment.
        </p>
      </Card>
    );
  return <>{children(section.data)}</>;
}

function AgingSlot({
  title,
  section,
  fmt,
  icon,
}: {
  title: string;
  section: Section<AgingRow[]>;
  fmt: (c: number) => string;
  icon: React.ReactNode;
}) {
  if (section.status === 'denied') return null;
  if (section.status === 'error')
    return (
      <div>
        <p className="text-xs font-semibold">{title}</p>
        <p role="alert" className="mt-1 text-xs text-muted">
          This could not be loaded right now.
        </p>
      </div>
    );
  return <Aging title={title} rows={section.data} fmt={fmt} icon={icon} />;
}

function Empty({ text, to, cta }: { text: string; to: string; cta: string }) {
  return (
    <div className="px-4 pt-3 text-sm">
      <p className="text-muted">{text}</p>
      <Link to={to} className="mt-1 inline-block text-xs font-medium text-primary hover:underline">
        {cta}
      </Link>
    </div>
  );
}

/** "12% from last month", or nothing claimed when last month had no profit to compare with. */
export function changeText(now: Cents, prior: Cents | null, privacy: boolean): string {
  if (prior === null || prior <= 0) return '';
  if (privacy) return '•• from last month';
  const pct = Math.round(((now - prior) / prior) * 100);
  return `${pct > 0 ? '+' : ''}${pct}% from last month`;
}

function BarRow({ label, value, pct, color }: { label: string; value: string; pct: number; color: string }) {
  return (
    <div>
      <div className="flex justify-between text-xs">
        <span className="text-muted">{label}</span>
        <span className="num font-medium">{value}</span>
      </div>
      <div className="mt-1 h-2.5 rounded-full bg-surface-hover">
        <div
          className={cn('h-full rounded-full', color)}
          style={{ width: `${Math.max(2, Math.min(100, pct))}%` }}
        />
      </div>
    </div>
  );
}

function SplitBar({
  heading,
  sub,
  a,
  b,
  fmt,
}: {
  heading: string;
  sub: string;
  a: { label: string; value: number; color: string };
  b: { label: string; value: number; color: string };
  fmt: (c: number) => string;
}) {
  const total = a.value + b.value;
  const pa = total ? (a.value / total) * 100 : 50;
  return (
    <div>
      <p className="text-xs">
        <span className="font-semibold">{heading}</span> <span className="text-muted">· {sub}</span>
      </p>
      <div className="mt-1.5 flex h-3 overflow-hidden rounded-full bg-surface-hover">
        <div className={a.color} style={{ width: `${pa}%` }} />
        <div className={b.color} style={{ width: `${100 - pa}%` }} />
      </div>
      <div className="mt-1.5 flex justify-between text-xs">
        <span>
          <span className={cn('mr-1 inline-block size-2 rounded-full', a.color)} />
          <span className="num font-medium">{fmt(a.value)}</span>{' '}
          <span className="text-muted">{a.label}</span>
        </span>
        <span>
          <span className={cn('mr-1 inline-block size-2 rounded-full', b.color)} />
          <span className="num font-medium">{fmt(b.value)}</span>{' '}
          <span className="text-muted">{b.label}</span>
        </span>
      </div>
    </div>
  );
}

const DONUT_COLORS = [
  'var(--chart-1)',
  'var(--chart-2)',
  'var(--chart-3)',
  'var(--chart-4)',
  'var(--chart-6)',
  'var(--chart-5)',
];

function ExpensesDonut({
  items,
  total,
  privacy,
}: {
  items: { name: string; amount: number }[];
  total: number;
  privacy: boolean;
}) {
  const sum = items.reduce((s, i) => s + i.amount, 0) || 1;
  const r = 42;
  const circ = 2 * Math.PI * r;
  let offset = 0;
  return (
    <div className="flex items-center gap-4 px-4 pt-3">
      <svg
        viewBox="0 0 110 110"
        className="size-[120px] shrink-0 -rotate-90"
        role="img"
        aria-label="Expenses by category"
      >
        {items.map((i, idx) => {
          const len = (i.amount / sum) * circ;
          const el = (
            <circle
              key={i.name}
              r={r}
              cx="55"
              cy="55"
              fill="none"
              stroke={DONUT_COLORS[idx % DONUT_COLORS.length]}
              strokeWidth="16"
              strokeDasharray={`${Math.max(0, len - 1.5)} ${circ}`}
              strokeDashoffset={-offset}
            />
          );
          offset += len;
          return el;
        })}
      </svg>
      <div className="min-w-0 flex-1">
        <p className="text-xs text-muted">Total</p>
        <p className="num text-lg font-semibold">{privacy ? '••••' : formatMoney(total, { symbol: true })}</p>
        <ul className="mt-1.5 space-y-0.5 text-xs">
          {items.slice(0, 5).map((i, idx) => (
            <li key={i.name} className="flex items-center gap-1.5">
              <span
                className="inline-block size-2 shrink-0 rounded-full"
                style={{ background: DONUT_COLORS[idx] }}
              />
              <span className="truncate text-muted">{i.name}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function SalesTrend({ points }: { points: { month: string; amount: number }[] }) {
  const w = 300;
  const h = 90;
  const max = Math.max(...points.map((p) => p.amount)) || 1;
  const step = w / Math.max(1, points.length - 1);
  const coords = points.map((p, i) => [i * step, h - (p.amount / max) * (h - 8) - 4] as const);
  const line = coords.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  return (
    <div className="mt-2">
      <svg
        viewBox={`0 0 ${w} ${h}`}
        className="h-[90px] w-full"
        preserveAspectRatio="none"
        role="img"
        aria-label="Sales by month"
      >
        <path d={`${line} L${w},${h} L0,${h} Z`} fill="var(--chart-1)" opacity="0.12" />
        <path
          d={line}
          fill="none"
          stroke="var(--chart-1)"
          strokeWidth="2"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <div className="mt-1 flex justify-between text-[10px] text-subtle">
        {points
          .filter((_, i) => i % 2 === 0)
          .map((p) => (
            <span key={p.month}>{p.month}</span>
          ))}
      </div>
    </div>
  );
}

function Aging({
  title,
  rows,
  fmt,
  icon,
}: {
  title: string;
  rows: { bucket: string; amount: number }[];
  fmt: (c: number) => string;
  icon: React.ReactNode;
}) {
  const total = rows.reduce((s, r) => s + r.amount, 0);
  return (
    <div>
      <p className="flex items-center gap-1 text-xs font-semibold">
        {icon}
        {title}
        <span className="num ml-auto font-semibold">{fmt(total)}</span>
      </p>
      <table className="mt-1.5 w-full text-xs">
        <tbody>
          {rows.map((r) => (
            <tr key={r.bucket} className="border-b border-border last:border-0">
              <td className="py-1 text-muted">{r.bucket}</td>
              <td className="num py-1 text-right">{fmt(r.amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
