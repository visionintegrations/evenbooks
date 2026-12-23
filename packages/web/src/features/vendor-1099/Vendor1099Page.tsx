import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label, Select } from '@/components/ui/input';
import { FormAlert, LoadError, Loading } from '@/components/ui/query-state';
import { useToast } from '@/components/ui/toast';
import { q } from '@/data/queries';
import { ds } from '@/data/source';
import type { TaxFormAccountBox, TaxFormBox } from '@/data/types';
import { useIsSampleData } from '@/data/use-sample-data';
import { errorMessage } from '@/lib/api/errors';
import { cn } from '@/lib/cn';
import { todayIso } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { useCan } from '@/lib/permissions';
import { SummaryTable } from './Vendor1099Tables';
import { defaultTaxYear, downloadBlob, isExpenseAccount, taxYearChoices } from './vendor-1099-logic';

const STEPS = ['Tax year', 'Accounts and boxes', 'Review vendors', 'Summary and export'] as const;

/**
 * Taxes → 1099 filings (`/1099`), four steps: pick the tax year, map expense accounts to form boxes, review the
 * tracked vendors, then see the summary and export it for a filing service. Evenbooks does not file the forms.
 */
export function Vendor1099Page() {
  const today = todayIso();
  const [step, setStep] = useState(0);
  const [year, setYear] = useState(() => defaultTaxYear(today));
  const boxes = useQuery({
    queryKey: ['tax-form-boxes', year],
    queryFn: () => ds().taxFormBoxes(year),
  });

  return (
    <div className="mx-auto max-w-5xl px-6 py-6">
      <h1 className="text-2xl font-semibold tracking-tight">1099 filings</h1>
      <p className="mt-1 text-sm text-muted">
        A working aid for preparing 1099-NEC and 1099-MISC forms from what you paid tracked vendors. It does
        not file anything; check the totals before you send them to a filing service.
      </p>
      <ol className="mt-5 flex flex-wrap gap-2" aria-label="Steps">
        {STEPS.map((label, i) => (
          <li key={label}>
            <button
              type="button"
              aria-current={i === step ? 'step' : undefined}
              onClick={() => setStep(i)}
              className={cn(
                'rounded-full border px-3 py-1 text-sm',
                i === step ? 'border-primary bg-primary text-primary-fg' : 'border-border text-muted',
              )}
            >
              {i + 1}. {label}
            </button>
          </li>
        ))}
      </ol>

      <div className="mt-6">
        {boxes.isPending ? (
          <Loading />
        ) : boxes.isError ? (
          <LoadError error={boxes.error} onRetry={() => void boxes.refetch()} />
        ) : !boxes.data ? (
          <p className="rounded-md border border-border bg-surface px-4 py-6 text-sm text-muted">
            1099 tracking is not available on this server yet.
          </p>
        ) : step === 0 ? (
          <YearStep
            year={year}
            onYear={setYear}
            today={today}
            boxes={boxes.data.boxes}
            provisional={boxes.data.provisional}
            onNext={() => setStep(1)}
          />
        ) : step === 1 ? (
          <AccountsStep boxes={boxes.data.boxes} onNext={() => setStep(2)} />
        ) : step === 2 ? (
          <ReviewStep year={year} boxes={boxes.data.boxes} onNext={() => setStep(3)} />
        ) : (
          <SummaryStep year={year} boxes={boxes.data.boxes} />
        )}
      </div>
    </div>
  );
}

function YearStep({
  year,
  onYear,
  today,
  boxes,
  provisional,
  onNext,
}: {
  year: number;
  onYear: (y: number) => void;
  today: string;
  boxes: TaxFormBox[];
  provisional: boolean;
  onNext: () => void;
}) {
  return (
    <section aria-label="Tax year" className="space-y-4">
      <div className="max-w-xs">
        <Label htmlFor="tax-year">Tax year</Label>
        <Select id="tax-year" value={year} onChange={(e) => onYear(Number(e.target.value))}>
          {taxYearChoices(today).map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </Select>
        <p className="mt-1 text-xs text-muted">
          Payments count in the year they were made (1 January to 31 December), whatever your fiscal year.
        </p>
      </div>
      <div>
        <h2 className="text-sm font-semibold">Reporting thresholds for {year}</h2>
        <ul className="mt-2 grid grid-cols-1 gap-1 text-sm sm:grid-cols-2" aria-label="Thresholds">
          {boxes.map((b) => (
            <li key={b.code}>
              <span className="font-medium">{b.code}</span> {b.name.replace(/^.*?: /, '')}:{' '}
              <span className="num">{formatMoney(b.threshold, { symbol: true })}</span>
            </li>
          ))}
        </ul>
        {provisional ? (
          <p className="mt-2 text-xs text-muted">
            These amounts are provisional for {year}. Check them against the IRS instructions for that year.
          </p>
        ) : null}
      </div>
      <Button readOnlyOk variant="primary" onClick={onNext}>
        Next
      </Button>
    </section>
  );
}

function AccountsStep({ boxes, onNext }: { boxes: TaxFormBox[]; onNext: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const can = useCan();
  const accounts = useQuery(q.accounts());
  const saved = useQuery({ queryKey: ['tax-form-account-boxes'], queryFn: () => ds().taxFormAccountBoxes() });
  const [map, setMap] = useState<Record<string, string>>({});
  useEffect(() => {
    if (saved.data) setMap(Object.fromEntries(saved.data.map((m) => [m.accountId, m.box])));
  }, [saved.data]);
  const expenseAccounts = useMemo(
    () => (accounts.data ?? []).filter((a) => a.active && isExpenseAccount(a)),
    [accounts.data],
  );
  const save = useMutation({
    mutationFn: () => {
      const mappings: TaxFormAccountBox[] = Object.entries(map)
        .filter(([, box]) => box)
        .map(([accountId, box]) => ({ accountId, box }));
      return ds().saveTaxFormAccountBoxes(mappings);
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['tax-form-account-boxes'] });
      toast('Account boxes saved.');
      onNext();
    },
  });
  const canEdit = can('Vendor', 'Edit');

  if (accounts.isPending || saved.isPending) return <Loading />;
  if (accounts.isError) return <LoadError error={accounts.error} onRetry={() => void accounts.refetch()} />;
  if (saved.isError) return <LoadError error={saved.error} onRetry={() => void saved.refetch()} />;

  return (
    <section aria-label="Accounts and boxes" className="space-y-4">
      <p className="text-sm text-muted">
        Choose the form box for each expense account you use to pay contractors and landlords. Payments from
        accounts left as “Not reported” never count.
      </p>
      <div className="relative overflow-x-auto rounded-md border border-border bg-surface">
        <table className="w-full text-sm" aria-label="Expense accounts">
          <thead className="border-b border-border text-left text-xs text-muted">
            <tr>
              <th className="px-3 py-2 font-medium">Account</th>
              <th className="px-3 py-2 font-medium">Form box</th>
            </tr>
          </thead>
          <tbody>
            {expenseAccounts.map((a) => (
              <tr key={a.id} className="border-b border-border last:border-0">
                <td className="px-3 py-2">{a.code ? `${a.code} ${a.name}` : a.name}</td>
                <td className="px-3 py-1.5">
                  <Select
                    aria-label={`Box for ${a.name}`}
                    disabled={!canEdit}
                    value={map[a.id] ?? ''}
                    onChange={(e) => setMap((m) => ({ ...m, [a.id]: e.target.value }))}
                  >
                    <option value="">Not reported</option>
                    {boxes.map((b) => (
                      <option key={b.code} value={b.code}>
                        {b.name}
                      </option>
                    ))}
                  </Select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <FormAlert>{save.isError ? errorMessage(save.error) : null}</FormAlert>
      <div className="flex gap-2">
        {canEdit ? (
          <Button variant="primary" onClick={() => save.mutate()} disabled={save.isPending}>
            {save.isPending ? 'Saving…' : 'Save and continue'}
          </Button>
        ) : (
          <Button readOnlyOk variant="primary" onClick={onNext}>
            Next
          </Button>
        )}
      </div>
    </section>
  );
}

function ReviewStep({ year, boxes, onNext }: { year: number; boxes: TaxFormBox[]; onNext: () => void }) {
  const summary = useQuery({
    queryKey: ['vendor-1099-summary', year, 'all'],
    queryFn: () => ds().vendor1099Summary(year, 'all'),
  });
  if (summary.isPending) return <Loading />;
  if (summary.isError) return <LoadError error={summary.error} onRetry={() => void summary.refetch()} />;
  const missing = summary.data.vendors.filter((v) => v.missingTaxId && v.aboveThreshold).length;
  return (
    <section aria-label="Review vendors" className="space-y-4">
      <p className="text-sm text-muted">
        Every vendor with “Track payments for 1099” turned on, with what you paid them in {year}. Add a
        missing business ID from the vendor’s page.
      </p>
      {missing ? (
        <p role="status" className="rounded-md border border-border bg-surface px-3 py-2 text-sm text-danger">
          {missing === 1 ? '1 vendor over the threshold has' : `${missing} vendors over the threshold have`}{' '}
          no business ID.
        </p>
      ) : null}
      <SummaryTable summary={summary.data} boxes={boxes} label="Tracked vendors" />
      <p className="text-sm">
        <Link to="/vendors" className="text-primary hover:underline">
          Go to vendors
        </Link>
      </p>
      <Button readOnlyOk variant="primary" onClick={onNext}>
        Next
      </Button>
    </section>
  );
}

function SummaryStep({ year, boxes }: { year: number; boxes: TaxFormBox[] }) {
  const sample = useIsSampleData();
  const can = useCan();
  const toast = useToast();
  const [full, setFull] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const summary = useQuery({
    queryKey: ['vendor-1099-summary', year, 'above_threshold'],
    queryFn: () => ds().vendor1099Summary(year, 'above_threshold'),
  });
  const mayExportFull = can('Vendor', 'Export1099TaxIds');
  const exportCsv = async () => {
    setError(null);
    try {
      const { blob, fileName } = await ds().export1099Csv(year, 'above_threshold', full && mayExportFull);
      downloadBlob(blob, fileName);
      if (sample) toast('Sample data: nothing was exported.');
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  if (summary.isPending) return <Loading />;
  if (summary.isError) return <LoadError error={summary.error} onRetry={() => void summary.refetch()} />;
  return (
    <section aria-label="Summary and export" className="space-y-4">
      <p className="text-sm text-muted">
        Vendors whose total in at least one box reached that box’s threshold for {year}.{' '}
        <Link to="/reports/$key" params={{ key: 'vendor-1099' }} className="text-primary hover:underline">
          See the payments behind these totals
        </Link>
      </p>
      <SummaryTable summary={summary.data} boxes={boxes} label="1099 summary" />
      <div className="flex flex-wrap items-center gap-4">
        <Button readOnlyOk variant="primary" onClick={() => void exportCsv()}>
          Export CSV
        </Button>
        {mayExportFull ? (
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              aria-label="Include full tax IDs"
              checked={full}
              onCheckedChange={(v) => setFull(v === true)}
            />
            Include full tax IDs (recorded in the audit log)
          </label>
        ) : (
          <span className="text-xs text-muted">Tax IDs are masked in the export.</span>
        )}
      </div>
      <FormAlert>{error}</FormAlert>
    </section>
  );
}
