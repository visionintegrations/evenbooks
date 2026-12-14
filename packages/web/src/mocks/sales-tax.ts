/** Sample-data sales tax: invented agencies and rates kept in memory, never sent anywhere. */
import type { DataSource } from '@/data/source';
import type {
  FilingFrequency,
  LiabilityReport,
  SalesTaxRate,
  TaxAgency,
  TaxAmounts,
  TaxPaymentDoc,
  TaxPeriod,
} from '@/data/types';
import { fromIso, toIso, todayIso } from '@/lib/dates';
import { canVoid } from '@/features/sales-tax/sales-tax-logic';

const latency = <T>(value: T, ms = 80): Promise<T> =>
  new Promise((resolve) => setTimeout(() => resolve(structuredClone(value)), ms));

const MONTHS: Record<FilingFrequency, number> = { monthly: 1, quarterly: 3, annual: 12 };

const seedAgencies = (): TaxAgency[] => [
  {
    id: 'ag1',
    name: 'Northfield State Tax Office',
    filingFrequency: 'quarterly',
    startDate: `${new Date().getFullYear() - 1}-01-01`,
    reportingMethod: 'accrual',
    registrationNumber: 'NS-55210',
    active: true,
    rateIds: ['r1'],
  },
  {
    id: 'ag2',
    name: 'Riverbend City Finance',
    filingFrequency: 'monthly',
    startDate: `${new Date().getFullYear()}-01-01`,
    reportingMethod: 'accrual',
    registrationNumber: '',
    active: true,
    rateIds: ['r2'],
  },
];

const seedRates = (): SalesTaxRate[] => [
  {
    id: 'r1',
    name: 'Northfield state',
    code: 'NS',
    rate: 6.25,
    active: true,
    isCombined: false,
    agencyId: 'ag1',
    agencyName: 'Northfield State Tax Office',
    components: [],
    description: '',
  },
  {
    id: 'r2',
    name: 'Riverbend city',
    code: 'RC',
    rate: 1.5,
    active: true,
    isCombined: false,
    agencyId: 'ag2',
    agencyName: 'Riverbend City Finance',
    components: [],
    description: '',
  },
  {
    id: 'r3',
    name: 'Northfield + Riverbend',
    code: 'NS-RC',
    rate: 7.75,
    active: true,
    isCombined: true,
    agencyId: null,
    agencyName: null,
    components: [
      {
        id: 'r1',
        name: 'Northfield state',
        rate: 6.25,
        agencyId: 'ag1',
        agencyName: 'Northfield State Tax Office',
      },
      { id: 'r2', name: 'Riverbend city', rate: 1.5, agencyId: 'ag2', agencyName: 'Riverbend City Finance' },
    ],
    description: 'Shops inside Riverbend',
  },
];

let agencies = seedAgencies();
let rates = seedRates();
let docs: TaxPaymentDoc[] = [];
let filings = new Map<string, TaxAmounts>();
let seq = 1;

function periodsOf(a: TaxAgency): { periodStart: string; periodEnd: string }[] {
  const step = MONTHS[a.filingFrequency];
  const today = todayIso();
  const out = [];
  let start = fromIso(a.startDate);
  // Up to and including the running period.
  while (toIso(start) <= today && out.length < 120) {
    const next = new Date(start.getFullYear(), start.getMonth() + step, 1);
    const end = new Date(next.getFullYear(), next.getMonth(), 0);
    out.push({ periodStart: toIso(start), periodEnd: toIso(end) });
    start = next;
  }
  return out;
}

/** Invented collected tax per period, in cents (stable for a given agency and period). */
function collected(a: TaxAgency, periodStart: string): number {
  const seed = [...`${a.id}${periodStart}`].reduce((s, c) => s + c.charCodeAt(0), 0);
  return (a.filingFrequency === 'monthly' ? 9_000 : 42_000) + (seed % 97) * 113;
}

function amountsFor(a: TaxAgency, periodStart: string): TaxAmounts {
  const live = docs.filter((d) => d.agencyId === a.id && d.periodStart === periodStart && !d.voided);
  const adjusted = live.filter((d) => d.type === 'adjustment').reduce((s, d) => s + d.amount, 0);
  const paid = live.filter((d) => d.type === 'payment').reduce((s, d) => s + d.amount, 0);
  const c = collected(a, periodStart);
  return { collected: c, adjusted, paid, owed: c + adjusted - paid };
}

const key = (agencyId: string, periodStart: string) => `${agencyId}|${periodStart}`;

function findAgency(id: string): TaxAgency {
  const a = agencies.find((x) => x.id === id);
  if (!a) throw new Error('That agency no longer exists.');
  return a;
}

/** Adjustments (and voiding them) need an unfiled period; payments don't (SalesTax.service). */
function assertOpen(agencyId: string, periodStart: string) {
  if (filings.has(key(agencyId, periodStart)))
    throw new Error(
      'This period is already filed. Reopen (unfile) it first, or record the change in the next period.',
    );
}

function periodEndOf(a: TaxAgency, periodStart: string): string {
  return periodsOf(a).find((p) => p.periodStart === periodStart)?.periodEnd ?? periodStart;
}

type SalesTaxMethods =
  | 'taxAgencies'
  | 'saveTaxAgency'
  | 'taxPeriods'
  | 'fileTaxReturn'
  | 'unfileTaxReturn'
  | 'salesTaxRates'
  | 'assignRateAgency'
  | 'saveCombinedRate'
  | 'salesTaxLiability'
  | 'taxPayments'
  | 'recordTaxPayment'
  | 'recordTaxAdjustment'
  | 'voidTaxPayment';

export const salesTaxMock: Pick<DataSource, SalesTaxMethods> = {
  taxAgencies: () => latency(agencies),
  saveTaxAgency: (id, input) => {
    const name = input.name.trim();
    if (agencies.some((a) => a.id !== id && a.name.toLowerCase() === name.toLowerCase()))
      return Promise.reject(new Error('Another agency already has this name.'));
    if (id) {
      agencies = agencies.map((a) =>
        a.id === id ? { ...a, ...input, name, active: input.active ?? a.active } : a,
      );
      return latency({ id });
    }
    const created: TaxAgency = { ...input, name, id: `ag${100 + seq++}`, active: true, rateIds: [] };
    agencies = [...agencies, created].sort((a, b) => a.name.localeCompare(b.name));
    return latency({ id: created.id });
  },
  taxPeriods: (agencyId) => {
    const a = findAgency(agencyId);
    const periods: TaxPeriod[] = periodsOf(a).map((p) => {
      const filed = filings.get(key(a.id, p.periodStart)) ?? null;
      return {
        ...p,
        ...amountsFor(a, p.periodStart),
        filed: filed !== null,
        filedAt: filed ? todayIso() : null,
        filedAmounts: filed,
      };
    });
    return latency({
      agencyId: a.id,
      agencyName: a.name,
      filingFrequency: a.filingFrequency,
      basis: a.reportingMethod,
      periods,
      truncated: false,
    });
  },
  fileTaxReturn: (agencyId, periodStart) => {
    const a = findAgency(agencyId);
    try {
      assertOpen(agencyId, periodStart);
    } catch (err) {
      return Promise.reject(err);
    }
    filings.set(key(agencyId, periodStart), amountsFor(a, periodStart));
    return latency(undefined);
  },
  unfileTaxReturn: (agencyId, periodStart) => {
    filings.delete(key(agencyId, periodStart));
    return latency(undefined);
  },
  salesTaxRates: () => latency(rates),
  assignRateAgency: (taxRateId, agencyId) => {
    const name = agencyId ? (agencies.find((a) => a.id === agencyId)?.name ?? null) : null;
    rates = rates.map((r) => (r.id === taxRateId ? { ...r, agencyId, agencyName: name } : r));
    agencies = agencies.map((a) => ({
      ...a,
      rateIds:
        a.id === agencyId
          ? [...new Set([...a.rateIds, taxRateId])]
          : a.rateIds.filter((x) => x !== taxRateId),
    }));
    return latency(undefined);
  },
  saveCombinedRate: (id, input) => {
    const components = input.componentIds.map((cid) => {
      const r = rates.find((x) => x.id === cid)!;
      return { id: r.id, name: r.name, rate: r.rate, agencyId: r.agencyId, agencyName: r.agencyName };
    });
    const before = id ? rates.find((r) => r.id === id) : undefined;
    const rate: SalesTaxRate = {
      id: id ?? `r${100 + seq++}`,
      description: input.description?.trim() ?? before?.description ?? '',
      name: input.name.trim(),
      code: input.code.trim(),
      rate: components.reduce((s, c) => s + c.rate, 0),
      active: true,
      isCombined: true,
      agencyId: null,
      agencyName: null,
      components,
    };
    rates = id ? rates.map((r) => (r.id === id ? rate : r)) : [...rates, rate];
    return latency(undefined);
  },
  salesTaxLiability: (query = {}) => {
    const from = query.fromDate ?? '0000-01-01';
    const to = query.toDate ?? '9999-12-31';
    const rows = agencies.map((a) => {
      const sum = periodsOf(a)
        .filter((p) => p.periodStart >= from && p.periodEnd <= to)
        .map((p) => amountsFor(a, p.periodStart))
        .reduce(
          (s, x) => ({
            collected: s.collected + x.collected,
            adjusted: s.adjusted + x.adjusted,
            paid: s.paid + x.paid,
            owed: s.owed + x.owed,
          }),
          { collected: 0, adjusted: 0, paid: 0, owed: 0 },
        );
      const rate = rates.find((r) => a.rateIds.includes(r.id));
      return {
        agencyId: a.id,
        agencyName: a.name,
        ...sum,
        rates: rate
          ? [{ taxRateId: rate.id, name: rate.name, rate: rate.rate, collected: sum.collected }]
          : [],
      };
    });
    const totals = rows.reduce(
      (s, x) => ({
        collected: s.collected + x.collected,
        adjusted: s.adjusted + x.adjusted,
        paid: s.paid + x.paid,
        owed: s.owed + x.owed,
      }),
      { collected: 0, adjusted: 0, paid: 0, owed: 0 },
    );
    const report: LiabilityReport = {
      fromDate: query.fromDate ?? null,
      toDate: query.toDate ?? null,
      basis: query.basis ?? 'accrual',
      agencies: rows,
      unassigned: { collected: 0, other: 0, owed: 0, rates: [] },
      totals,
      purchaseTax: 0,
      ledgerBalance: totals.owed,
    };
    return latency(report);
  },
  taxPayments: () => latency([...docs].sort((a, b) => b.date.localeCompare(a.date))),
  recordTaxPayment: (input) => {
    const a = findAgency(input.agencyId);
    const doc: TaxPaymentDoc = {
      id: `tp${seq++}`,
      type: 'payment',
      agencyId: a.id,
      periodStart: input.periodStart,
      periodEnd: periodEndOf(a, input.periodStart),
      date: input.paymentDate,
      amount: input.amount,
      bankAccountId: input.bankAccountId,
      accountId: null,
      reason: null,
      referenceNo: input.referenceNo,
      memo: input.memo,
      voided: false,
      voidReason: '',
    };
    docs = [...docs, doc];
    // Files the period too, unless it is already filed (its snapshot then stays as filed).
    if (input.fileReturn && !filings.has(key(a.id, input.periodStart)))
      filings.set(key(a.id, input.periodStart), amountsFor(a, input.periodStart));
    return latency({ id: doc.id });
  },
  recordTaxAdjustment: (input) => {
    const a = findAgency(input.agencyId);
    try {
      assertOpen(input.agencyId, input.periodStart);
    } catch (err) {
      return Promise.reject(err);
    }
    const doc: TaxPaymentDoc = {
      id: `tp${seq++}`,
      type: 'adjustment',
      agencyId: a.id,
      periodStart: input.periodStart,
      periodEnd: periodEndOf(a, input.periodStart),
      date: input.adjustmentDate,
      amount: input.amount,
      bankAccountId: null,
      accountId: input.accountId,
      reason: input.reason,
      referenceNo: '',
      memo: input.memo,
      voided: false,
      voidReason: '',
    };
    docs = [...docs, doc];
    return latency({ id: doc.id });
  },
  voidTaxPayment: (id, reason) => {
    const doc = docs.find((d) => d.id === id);
    if (!doc) return Promise.reject(new Error('That payment or adjustment no longer exists.'));
    const filed = filings.has(key(doc.agencyId, doc.periodStart));
    if (!canVoid(doc, [{ periodStart: doc.periodStart, filed }]))
      return Promise.reject(
        new Error(
          'This period is already filed. Reopen (unfile) it first, or record the change in the next period.',
        ),
      );
    docs = docs.map((d) => (d.id === id ? { ...d, voided: true, voidReason: reason } : d));
    return latency(undefined);
  },
};

export function resetSalesTaxMock(): void {
  agencies = seedAgencies();
  rates = seedRates();
  docs = [];
  filings = new Map();
  seq = 1;
}
