/**
 * Team → Employees: the people who log time, with a default bill rate and effective-dated labor cost rates.
 * Vendors (contractors) have no cost rate: their cost reaches projects through bills and expenses.
 */
import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import { Dialog, SheetContent } from '@/components/ui/dialog';
import { Input, Label, Select, Textarea } from '@/components/ui/input';
import { Badge, Money } from '@/components/ui/misc';
import { FormAlert, Loading, LoadError } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { PROJECT_KEYS, q } from '@/data/queries';
import { ds } from '@/data/source';
import type { CostRate, Employee } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { errorMessage } from '@/lib/api/errors';
import { todayIso } from '@/lib/dates';
import { formatRate, parseRate, rateInputText } from '@/lib/rate';
import { useCan } from '@/lib/permissions';
import { projectAbilities } from '@/features/time/time-logic';
import { useWriteLock } from '@/lib/write-lock';

interface RateRow {
  key: number;
  rate: string;
  from: string;
}

let seq = 0;

/** Cost rate rows → engine rates, or the first problem. */
export function buildCostRates(rows: RateRow[]): { rates: CostRate[] } | { error: string } {
  // A row counts only when it has a rate: the blank row starts with today's date, and that alone is not a rate.
  const filled = rows.filter((r) => r.rate.trim());
  const rates: CostRate[] = [];
  for (const r of filled) {
    // Exact thousandths: a row loaded as 27.385 goes back as 27.385, never rounded to cents.
    const mills = parseRate(r.rate);
    if (mills === null) return { error: 'Enter each cost rate as an amount per hour (up to 3 decimals).' };
    const from = r.from.trim();
    if (!from) return { error: 'Enter the date each cost rate starts.' };
    rates.push({ costRate: mills, effectiveFrom: from });
  }
  if (new Set(rates.map((r) => r.effectiveFrom)).size !== rates.length)
    return { error: 'Two cost rates start on the same date.' };
  return { rates: rates.sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom)) };
}

/** Same rates regardless of order (the engine's list and the built list are both by start date, but don't rely on it). */
function sameRates(a: CostRate[], b: CostRate[]): boolean {
  const key = (rs: CostRate[]) =>
    rs
      .map((r) => `${r.effectiveFrom}:${r.costRate}`)
      .sort()
      .join('|');
  return key(a) === key(b);
}

export function EmployeesPage() {
  const locked = useWriteLock();
  const can = projectAbilities(useCan());
  const sample = useIsSampleData();
  const employees = useQuery(q.employees());
  const queryClient = useQueryClient();
  const toast = useToast();
  const [status, setStatus] = useState<'active' | 'inactive' | 'all'>('active');
  const [editing, setEditing] = useState<Employee | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);

  const rows = useMemo(
    () =>
      (employees.data ?? []).filter((e) => status === 'all' || (status === 'active' ? e.active : !e.active)),
    [employees.data, status],
  );

  const toggle = async (e: Employee) => {
    setError(null);
    try {
      await ds().setEmployeeActive(e.id, !e.active);
      await queryClient.invalidateQueries({ queryKey: ['employees'] });
      toast(`${e.displayName} is now ${e.active ? 'inactive' : 'active'}.`);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  // A role that can view time but not manage employees gets only id, name and status from the engine: drop the
  // columns it has no data for rather than show blanks.
  const showDetails = (employees.data ?? []).some((e) => e.defaultBillRate !== undefined);

  const columns = useMemo<ColumnDef<Employee, unknown>[]>(
    () => [
      {
        id: 'name',
        header: 'Name',
        accessorFn: (e) => e.displayName,
        cell: ({ row: { original: e } }) => (
          <span className="font-medium text-primary">
            {e.displayName} {!e.active ? <span className="text-xs text-subtle">(inactive)</span> : null}
          </span>
        ),
      },
      ...(showDetails
        ? ([
            { id: 'email', header: 'Email', accessorFn: (e) => e.email },
            {
              id: 'phone',
              header: 'Phone',
              accessorFn: (e) => e.phone,
              cell: (i) => <span className="num">{String(i.getValue())}</span>,
            },
            {
              id: 'billRate',
              header: 'Bill rate (/hr)',
              accessorFn: (e) => e.defaultBillRate ?? 0,
              meta: { filterValue: (e) => e.defaultBillRate ?? null, align: 'right', width: '140px' },
              cell: ({ row: { original: e } }) =>
                e.defaultBillRate === null || e.defaultBillRate === undefined ? (
                  <span className="text-subtle">–</span>
                ) : (
                  <Money>{formatRate(e.defaultBillRate)}</Money>
                ),
            },
          ] satisfies ColumnDef<Employee, unknown>[])
        : []),
      {
        id: 'action',
        header: 'Action',
        enableSorting: false,
        meta: { align: 'right', width: '150px' },
        cell: ({ row: { original: e } }) =>
          can.manageEmployees ? (
            <button
              hidden={locked}
              type="button"
              className="text-sm font-medium text-primary hover:underline"
              onClick={(ev) => {
                ev.stopPropagation();
                void toggle(e);
              }}
            >
              {e.active ? 'Make inactive' : 'Make active'}
            </button>
          ) : null,
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [can.manageEmployees, showDetails, locked],
  );

  return (
    <div className="mx-auto max-w-[1280px] px-6 py-5">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold tracking-tight">
          Employees {sample ? <Badge tone="warning">Sample data</Badge> : null}
        </h1>
        {can.manageEmployees ? (
          <Button variant="primary" onClick={() => setEditing(null)}>
            Add employee
          </Button>
        ) : null}
      </div>
      <EmployeeFormSheet
        open={editing !== undefined}
        employee={editing ?? null}
        canManage={can.manageEmployees}
        canViewCosts={can.viewCosts}
        onOpenChange={(o) => !o && setEditing(undefined)}
        onSaved={() =>
          void Promise.all(PROJECT_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })))
        }
      />
      <div className="mt-4 flex items-center gap-2">
        <Select
          aria-label="Status"
          className="w-36"
          value={status}
          onChange={(e) => setStatus(e.target.value as typeof status)}
        >
          <option value="active">Active</option>
          <option value="inactive">Inactive</option>
          <option value="all">All</option>
        </Select>
      </div>
      <div className="mt-3 max-w-xl">
        <FormAlert>{error}</FormAlert>
      </div>
      <div className="mt-3">
        {employees.isError ? (
          <LoadError error={employees.error} onRetry={() => void employees.refetch()} />
        ) : employees.isPending ? (
          <Loading label="Loading employees…" />
        ) : (
          <DataTable
            ariaLabel="Employees"
            data={rows}
            columns={columns}
            getRowId={(e) => e.id}
            onRowClick={(e) => setEditing(e)}
            emptyMessage={
              (employees.data ?? []).length === 0
                ? 'No employees yet. Choose Add employee so they can log time.'
                : 'No employees match this view.'
            }
          />
        )}
      </div>
    </div>
  );
}

function EmployeeFormSheet({
  open,
  employee,
  canManage,
  canViewCosts,
  onOpenChange,
  onSaved,
}: {
  open: boolean;
  employee: Employee | null;
  canManage: boolean;
  canViewCosts: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  // The engine left the details out (time-view-only role): show what there is, not empty fields.
  const detailsHidden = Boolean(employee) && employee?.defaultBillRate === undefined;
  const rates = useQuery({
    ...q.costRates('employee', employee?.id ?? ''),
    enabled: open && Boolean(employee) && canViewCosts,
  });
  const [v, setV] = useState({
    displayName: '',
    firstName: '',
    lastName: '',
    email: '',
    phone: '',
    billRate: '',
    notes: '',
  });
  const [rateRows, setRateRows] = useState<RateRow[]>([]);
  // The employee whose loaded cost rates fill `rateRows`. Saving replaces every rate (PUT), so rows that never
  // loaded for this employee must never be sent.
  const [rowsFor, setRowsFor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setV({
      displayName: employee?.displayName ?? '',
      firstName: employee?.firstName ?? '',
      lastName: employee?.lastName ?? '',
      email: employee?.email ?? '',
      phone: employee?.phone ?? '',
      billRate: rateInputText(employee?.defaultBillRate),
      notes: employee?.notes ?? '',
    });
    setError(null);
    // Never carry rows over from the previous employee: start empty until this one's rates load.
    setRateRows(employee ? [] : [{ key: ++seq, rate: '', from: todayIso() }]);
    setRowsFor(null);
  }, [open, employee]);

  useEffect(() => {
    if (!open || !employee || !rates.isSuccess) return;
    setRowsFor(employee.id);
    setRateRows(
      rates.data.length
        ? rates.data.map((r) => ({
            key: ++seq,
            rate: rateInputText(r.costRate),
            from: r.effectiveFrom,
          }))
        : [{ key: ++seq, rate: '', from: todayIso() }],
    );
  }, [open, employee, rates.isSuccess, rates.data]);

  const set = (patch: Partial<typeof v>) =>
    setV((x) => {
      const next = { ...x, ...patch };
      // Display name follows first + last name until the user types one.
      if (
        (patch.firstName !== undefined || patch.lastName !== undefined) &&
        (!x.displayName || x.displayName === `${x.firstName} ${x.lastName}`.trim())
      )
        next.displayName = `${next.firstName} ${next.lastName}`.trim();
      return next;
    });

  const submit = async () => {
    if (!v.displayName.trim()) return setError('Enter a display name.');
    const bill = v.billRate.trim() ? parseRate(v.billRate) : null;
    if (v.billRate.trim() && bill === null)
      return setError('Enter the bill rate as an amount per hour (up to 3 decimals).');
    // Cost rates go only with rows that are this employee's loaded rates (or a new employee's), and only when
    // they changed: a failed or pending load must never wipe the saved rates.
    const rowsReady = !employee || (rates.isSuccess && rowsFor === employee.id);
    const built = canViewCosts && rowsReady ? buildCostRates(rateRows) : null;
    if (built && 'error' in built) return setError(built.error);
    const sendRates =
      built && 'rates' in built
        ? employee
          ? !sameRates(built.rates, rates.data ?? [])
          : built.rates.length > 0
        : false;
    setBusy(true);
    setError(null);
    try {
      const { id } = await ds().saveEmployee(employee?.id ?? null, {
        displayName: v.displayName,
        firstName: v.firstName,
        lastName: v.lastName,
        email: v.email,
        phone: v.phone,
        defaultBillRate: bill,
        notes: v.notes,
      });
      if (sendRates && built && 'rates' in built) await ds().saveCostRates('employee', id, built.rates);
      onSaved();
      toast(`Employee “${v.displayName.trim()}” saved.`);
      onOpenChange(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const field = (id: keyof typeof v, label: string, extra: { type?: string; className?: string } = {}) => (
    <div className={extra.className}>
      <Label htmlFor={`emp-${id}`}>{label}</Label>
      <Input
        id={`emp-${id}`}
        type={extra.type ?? 'text'}
        value={v[id]}
        onChange={(e) => set({ [id]: e.target.value })}
        className={id === 'billRate' ? 'num text-right' : undefined}
        inputMode={id === 'billRate' ? 'decimal' : undefined}
      />
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <SheetContent title={employee ? 'Employee details' : 'Add employee'} className="w-[min(520px,96vw)]">
        <form
          aria-label="Employee"
          noValidate
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <fieldset disabled={!canManage} className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
            <div className="grid grid-cols-2 gap-3">
              {field('firstName', 'First name')}
              {field('lastName', 'Last name')}
              {field('displayName', 'Display name *', { className: 'col-span-2' })}
              {detailsHidden ? null : (
                <>
                  {field('email', 'Email', { type: 'email' })}
                  {field('phone', 'Phone')}
                  {field('billRate', 'Bill rate (/hr)')}
                </>
              )}
            </div>
            <div>
              <Label htmlFor="emp-notes">Notes</Label>
              <Textarea
                id="emp-notes"
                rows={2}
                value={v.notes}
                onChange={(e) => set({ notes: e.target.value })}
              />
            </div>
            {canViewCosts ? (
              <section aria-labelledby="emp-cost-title" className="border-t border-border pt-4">
                <h3 id="emp-cost-title" className="text-sm font-semibold">
                  Labor cost rates
                </h3>
                <p className="mt-1 text-xs text-muted">
                  What an hour of this person’s time costs you. Each time entry keeps the rate in effect on
                  its date; project profit uses it. It is never posted to the books.
                </p>
                {rates.isError ? (
                  <LoadError error={rates.error} onRetry={() => void rates.refetch()} />
                ) : null}
                <table className="mt-2 w-full text-sm" aria-label="Labor cost rates">
                  <thead>
                    <tr className="text-left text-xs uppercase tracking-wide text-subtle">
                      <th className="py-1">Cost rate (/hr)</th>
                      <th className="py-1">Effective from</th>
                      <th className="w-8" />
                    </tr>
                  </thead>
                  <tbody>
                    {rateRows.map((r, i) => (
                      <tr key={r.key}>
                        <td className="py-1 pr-2">
                          <Input
                            aria-label={`Cost rate, row ${i + 1}`}
                            className="num text-right"
                            inputMode="decimal"
                            value={r.rate}
                            onChange={(e) =>
                              setRateRows((rs) =>
                                rs.map((x) => (x.key === r.key ? { ...x, rate: e.target.value } : x)),
                              )
                            }
                          />
                        </td>
                        <td className="py-1 pr-2">
                          <Input
                            aria-label={`Effective from, row ${i + 1}`}
                            type="date"
                            value={r.from}
                            onChange={(e) =>
                              setRateRows((rs) =>
                                rs.map((x) => (x.key === r.key ? { ...x, from: e.target.value } : x)),
                              )
                            }
                          />
                        </td>
                        <td className="py-1 text-right">
                          <button
                            type="button"
                            aria-label={`Remove cost rate ${i + 1}`}
                            className="rounded-sm p-1 text-muted hover:bg-surface-hover"
                            onClick={() => setRateRows((rs) => rs.filter((x) => x.key !== r.key))}
                          >
                            <Trash2 className="size-4" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <Button
                  size="sm"
                  variant="ghost"
                  className="mt-1"
                  onClick={() => setRateRows((rs) => [...rs, { key: ++seq, rate: '', from: todayIso() }])}
                >
                  <Plus className="size-4" /> Add a rate
                </Button>
              </section>
            ) : null}
            <FormAlert>{error}</FormAlert>
          </fieldset>
          <div className="flex justify-end gap-2 border-t border-border px-4 py-3">
            <Button type="button" onClick={() => onOpenChange(false)}>
              {canManage ? 'Cancel' : 'Close'}
            </Button>
            {canManage ? (
              <Button type="submit" variant="primary" disabled={busy}>
                Save
              </Button>
            ) : null}
          </div>
        </form>
      </SheetContent>
    </Dialog>
  );
}
