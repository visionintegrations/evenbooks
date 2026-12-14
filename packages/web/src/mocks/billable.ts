/** Sample-data billable expenses (M7-3b): kept in memory, never sent anywhere. Fixture text is invented. */
import type { DataSource } from '@/data/source';
import type { BillableCharge, BillableSettings, BillableSourceType, BillableTags } from '@/data/types';
import { chargeAmountCents, percentToMilli } from '@/features/delayed/billable-lines';
import { addDays, todayIso } from '@/lib/dates';
import type { Cents } from '@/lib/money';

const latency = <T>(value: T, ms = 80): Promise<T> =>
  new Promise((resolve) =>
    setTimeout(() => resolve(structuredClone(value)), import.meta.env.MODE === 'test' ? 0 : ms),
  );

const OFF: BillableSettings = {
  enabled: false,
  defaultMarkupPercent: 0,
  incomeAccountId: null,
  markupAccountId: null,
};

function seedCharges(): BillableCharge[] {
  const base = {
    sourceType: 'expense' as const,
    projectId: null,
    customerId: 'c01',
    currencyCode: 'USD',
    status: 'unbilled' as const,
    markupPercent: null,
    markupAmount: 0,
    invoiceId: null,
  };
  return [
    {
      ...base,
      id: 'bc1',
      sourceId: 'exp-sample-1',
      sourceLineIndex: 1,
      sourceDate: addDays(todayIso(), -6),
      sourceNumber: '1042',
      description: 'Rental chairs',
      cost: 18000,
    },
    {
      ...base,
      id: 'bc2',
      sourceType: 'bill',
      sourceId: 'bill-sample-1',
      sourceLineIndex: 2,
      sourceDate: addDays(todayIso(), -3),
      sourceNumber: 'B-77',
      description: 'Floral supplies',
      cost: 6450,
    },
  ];
}

let settings: BillableSettings = { ...OFF };
let charges: BillableCharge[] = seedCharges();
let seq = 0;

export function resetBillableMock(): void {
  settings = { ...OFF };
  charges = seedCharges();
  seq = 0;
}

/** Rebuilds a sample source's unbilled charges from its lines; billed ones stay, like the engine. */
export function syncMockCharges(
  sourceType: BillableSourceType,
  sourceId: string,
  sourceDate: string,
  sourceNumber: string,
  lines: (BillableTags & { description: string; amount: Cents })[],
): void {
  if (!settings.enabled) return;
  const billed = charges.filter((c) => c.sourceId === sourceId && c.status === 'billed');
  const fresh = lines.flatMap((l, i): BillableCharge[] =>
    l.billable && l.billableCustomerId && !billed.some((b) => b.sourceLineIndex === i + 1)
      ? [
          {
            id: `bc-s${++seq}`,
            sourceType,
            sourceId,
            sourceLineIndex: i + 1,
            sourceDate,
            sourceNumber: sourceNumber || null,
            projectId: null,
            customerId: l.billableCustomerId,
            description: l.description || null,
            cost: l.amount,
            currencyCode: 'USD',
            status: 'unbilled',
            markupPercent: null,
            markupAmount: 0,
            invoiceId: null,
          },
        ]
      : [],
  );
  charges = [...charges.filter((c) => c.sourceId !== sourceId || c.status === 'billed'), ...fresh];
}

/** Marks picked charges billed on a sample invoice; returns the cents they add (cost + markup). */
export function billMockCharges(
  picked: { id: string; markupPercent?: number }[],
  customerId: string,
  invoiceId: string,
): Cents {
  let added = 0;
  for (const p of picked) {
    const c = charges.find((x) => x.id === p.id);
    if (!c || c.status !== 'unbilled') throw new Error('A picked billable expense is already on an invoice.');
    if (c.customerId !== customerId)
      throw new Error('A picked billable expense belongs to another customer.');
    const pct = p.markupPercent ?? settings.defaultMarkupPercent;
    const amount = chargeAmountCents(c.cost, percentToMilli(pct));
    added += amount;
    charges = charges.map((x) =>
      x.id === c.id
        ? { ...x, status: 'billed', markupPercent: pct, markupAmount: amount - c.cost, invoiceId }
        : x,
    );
  }
  return added;
}

export const billableMock: Pick<
  DataSource,
  'billableSettings' | 'saveBillableSettings' | 'billableCharges' | 'billableCharge'
> = {
  billableSettings: () => latency(settings),
  saveBillableSettings: (s) => {
    if (s.defaultMarkupPercent < 0 || s.defaultMarkupPercent > 1000)
      return Promise.reject(new Error('The markup must be between 0 and 1000 %.'));
    settings = { ...s, incomeAccountId: s.incomeAccountId ?? (s.enabled ? 'inc1' : null) };
    return latency(settings);
  },
  billableCharges: ({ customerId, status }) =>
    latency(charges.filter((c) => c.customerId === customerId && (!status || c.status === status))),
  billableCharge: (id) => {
    const c = charges.find((x) => x.id === id);
    return c ? latency(c) : Promise.reject(new Error('That billable expense no longer exists.'));
  },
};
