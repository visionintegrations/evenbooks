/**
 * Sample-data vendor credits (P4d) for demo sessions: in memory, invented data. Create, list and use in Pay bills
 * work; applying from the credit itself, refunds and void need the engine (sample data posts nothing).
 */
import type { VendorCredit, VendorCreditsSource } from '@/data/vendor-credits';
import { lineAmount } from '@/lib/money';
import { VENDORS } from './fixtures/purchases';

const latency = <T>(value: T, ms = 80): Promise<T> =>
  new Promise((resolve) =>
    setTimeout(() => resolve(structuredClone(value)), import.meta.env.MODE === 'test' ? 0 : ms),
  );

let credits: VendorCredit[] = [];
let seq = 0;

const NEEDS_ENGINE = 'This needs a signed-in company. Sample data posts nothing.';

const summary = ({ memo: _m, locationId: _l, categoryLines: _c, itemLines: _i, ...s }: VendorCredit) => s;

export const mockVendorCredits: VendorCreditsSource = {
  vendorCredits: (opts = {}) =>
    latency(credits.filter((c) => !opts.vendorId || c.vendorId === opts.vendorId).map(summary)),
  vendorCredit: (id) => {
    const c = credits.find((x) => x.id === id);
    return c ? latency(c) : Promise.reject(new Error('Vendor credit not found'));
  },
  createVendorCredit: (input) => {
    seq += 1;
    const itemLines = input.itemLines.map((l) => ({
      ...l,
      amount: lineAmount(l.qty, Number((l.rate * 100).toFixed(6))),
    }));
    const total =
      input.categoryLines.reduce((s, l) => s + l.amount, 0) + itemLines.reduce((s, l) => s + l.amount, 0);
    const credit: VendorCredit = {
      ...input,
      itemLines,
      id: `vc${seq}`,
      number: `VC-${String(seq).padStart(5, '0')}`,
      vendorName: VENDORS.find((v) => v.id === input.vendorId)?.displayName ?? '',
      total,
      remaining: total,
      voided: false,
    };
    credits = [credit, ...credits];
    return latency({ id: credit.id, number: credit.number });
  },
  voidVendorCredit: () => Promise.reject(new Error(NEEDS_ENGINE)),
  applications: () => latency([]),
  applyToBills: () => Promise.reject(new Error(NEEDS_ENGINE)),
  removeApplication: () => Promise.reject(new Error(NEEDS_ENGINE)),
  refunds: () => latency([]),
  recordRefund: () => Promise.reject(new Error(NEEDS_ENGINE)),
  voidRefund: () => Promise.reject(new Error(NEEDS_ENGINE)),
};

/** Pay bills in sample data: lowers the remaining credit of the credits it used. */
export function consumeMockVendorCredits(uses: { vendorCreditId: string; amount: number }[]) {
  for (const u of uses)
    credits = credits.map((c) =>
      c.id === u.vendorCreditId ? { ...c, remaining: Math.max(c.remaining - u.amount, 0) } : c,
    );
}

/** Test hook: forget everything created in this session. */
export function resetVendorCreditsMock() {
  credits = [];
  seq = 0;
}
