import { useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input, Label, Select } from '@/components/ui/input';
import { type ReportOptions } from './pnl';
import { useReportPeriods } from './use-report-periods';

/** Customize drawer (spec 6.3): General · Rows/Columns · Filter · Header/Footer, then Run report. */
export function CustomizePanel({
  initial,
  onRun,
  onCancel,
}: {
  initial: ReportOptions;
  onRun: (o: ReportOptions) => void;
  onCancel: () => void;
}) {
  const [o, setO] = useState(initial);
  const periods = useReportPeriods();
  const set = <K extends keyof ReportOptions>(k: K, v: ReportOptions[K]) => setO({ ...o, [k]: v });
  const check = (k: keyof ReportOptions, label: string) => (
    <label className="flex items-center gap-2 text-sm">
      <Checkbox checked={Boolean(o[k])} onCheckedChange={(v) => set(k, (v === true) as never)} />
      {label}
    </label>
  );

  return (
    <>
      <div className="flex-1 space-y-1 overflow-y-auto p-4">
        <Section title="General" defaultOpen>
          <div className="space-y-3">
            <div>
              <Label htmlFor="c-period">Report period</Label>
              <Select
                id="c-period"
                value={o.period}
                onChange={(e) => {
                  const p = periods.find((x) => x.value === e.target.value);
                  setO({ ...o, period: e.target.value, from: p?.from || o.from, to: p?.to || o.to });
                }}
              >
                {periods.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </Select>
            </div>
            <fieldset>
              <legend className="mb-1 text-[13px] font-medium text-muted">Accounting method</legend>
              <div className="flex gap-4 text-sm">
                {(['cash', 'accrual'] as const).map((m) => (
                  <label key={m} className="flex items-center gap-1.5">
                    <input
                      type="radio"
                      name="c-method"
                      checked={o.method === m}
                      onChange={() => set('method', m)}
                      className="size-4 accent-[var(--primary)]"
                    />
                    {m === 'cash' ? 'Cash' : 'Accrual'}
                  </label>
                ))}
              </div>
            </fieldset>
            <div>
              <p className="mb-1.5 text-[13px] font-medium text-muted">Number format</p>
              <div className="space-y-1.5">
                {check('thousands', 'Divide by 1000')}
                {check('withoutCents', 'Without cents')}
                {check('exceptZero', 'Except zero amounts')}
              </div>
            </div>
            <div>
              <Label htmlFor="c-neg">Negative numbers</Label>
              <div className="flex items-center gap-3">
                <Select
                  id="c-neg"
                  className="w-28"
                  value={o.negative}
                  onChange={(e) => set('negative', e.target.value as ReportOptions['negative'])}
                >
                  <option value="minus">-100</option>
                  <option value="parens">(100)</option>
                  <option value="trailing">100-</option>
                </Select>
                {check('negativeRed', 'Show in red')}
              </div>
            </div>
          </div>
        </Section>
        <Section title="Rows/Columns">
          <div className="space-y-3">
            <div>
              <Label htmlFor="c-cols">Columns</Label>
              <Select
                id="c-cols"
                value={o.columns}
                onChange={(e) => set('columns', e.target.value as ReportOptions['columns'])}
              >
                <option value="total">Total only</option>
                <option value="months">Months</option>
                <option value="quarters">Quarters</option>
              </Select>
            </div>
            <div>
              <Label htmlFor="c-rows">Show non-zero or active only</Label>
              <Select
                id="c-rows"
                value={o.showRows}
                onChange={(e) => set('showRows', e.target.value as ReportOptions['showRows'])}
              >
                <option value="active">Active rows/active columns</option>
                <option value="all">All rows/all columns</option>
                <option value="nonzero">Non-zero rows/non-zero columns</option>
              </Select>
            </div>
            <div>
              <p className="mb-1.5 text-[13px] font-medium text-muted">Compare another period</p>
              <div className="space-y-1.5">
                {check('comparePrevious', 'Previous period (PP)')}
                <div className="space-y-1.5 pl-6">
                  {check('compareDollarChange', '$ change')}
                  {check('comparePercentChange', '% change')}
                </div>
                {check('percentOfIncome', '% of Income')}
              </div>
            </div>
          </div>
        </Section>
        <Section title="Filter">
          <div className="space-y-3">
            {['Customer', 'Vendor', 'Product/Service', 'Distribution account', 'Class', 'Location'].map(
              (f) => (
                <div key={f}>
                  <Label htmlFor={`f-${f}`}>{f}</Label>
                  <Input id={`f-${f}`} placeholder="All" />
                </div>
              ),
            )}
          </div>
        </Section>
        <Section title="Header/Footer">
          <div className="space-y-1.5">
            {check('showCompanyName', 'Company name')}
            {check('showTitle', 'Report title')}
            {check('showPeriod', 'Report period')}
            {check('showPrepared', 'Date prepared')}
            {check('showBasis', 'Report basis (cash vs. accrual)')}
          </div>
        </Section>
      </div>
      <div className="flex justify-end gap-2 border-t border-border p-3">
        <Button onClick={onCancel}>Cancel</Button>
        <Button variant="primary" onClick={() => onRun(o)}>
          Run report
        </Button>
      </div>
    </>
  );
}

function Section({
  title,
  children,
  defaultOpen = false,
}: {
  title: string;
  children: ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="border-b border-border last:border-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-1.5 py-2.5 text-left font-semibold"
      >
        {open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
        {title}
      </button>
      {open ? <div className="pb-4 pl-5">{children}</div> : null}
    </section>
  );
}
