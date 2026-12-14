/**
 * Sample-data sales receipts and refund receipts (P4c) for demo sessions: in memory, invented data. Create and
 * list work; void needs the engine (sample data posts nothing, so there is nothing to reverse).
 */
import type {
  CreditMemo,
  RefundReceipt,
  SalesDocInput,
  SalesFormsSource,
  SalesReceipt,
} from '@/data/sales-forms';
import { lineAmount, roundHalfAway } from '@/lib/money';
import { CUSTOMERS, TAX_RATES } from './fixtures/customers';

const latency = <T>(value: T, ms = 80): Promise<T> =>
  new Promise((resolve) =>
    setTimeout(() => resolve(structuredClone(value)), import.meta.env.MODE === 'test' ? 0 : ms),
  );

const nameOf = (id: string) => CUSTOMERS.find((c) => c.id === id)?.displayName ?? '';

/** Lines, discount and tax the way the engine adds them up (tax on the line amounts). */
function built(input: SalesDocInput) {
  const lines = input.lines.map((l) => ({ ...l, amount: lineAmount(l.qty, Math.round(l.rate * 100)) }));
  const subtotal = lines.reduce((s, l) => s + l.amount, 0);
  const tax = lines.reduce((s, l) => {
    const rate = TAX_RATES.find((t) => t.id === l.taxRateId)?.rate ?? 0;
    return s + roundHalfAway((l.amount * rate) / 100);
  }, 0);
  const discount = !input.discount
    ? 0
    : input.discount.kind === 'percent'
      ? roundHalfAway((subtotal * input.discount.value) / 100)
      : Math.round(input.discount.value * 100);
  return { lines, total: subtotal - discount + tax };
}

let receipts: SalesReceipt[] = [];
let refunds: RefundReceipt[] = [];
let memos: CreditMemo[] = [];
let seq = 0;

const summary = (d: SalesReceipt | RefundReceipt | CreditMemo) => ({
  id: d.id,
  number: d.number,
  date: d.date,
  customerId: d.customerId,
  customerName: d.customerName,
  total: d.total,
  voided: d.voided,
});

const NO_VOID = 'Voiding needs a signed-in company. Sample data posts nothing to reverse.';
const NO_CREDIT_USE =
  'Applying or refunding a credit needs a signed-in company. Sample data keeps no invoice balances.';

export const mockSalesForms: SalesFormsSource = {
  salesReceipts: (opts = {}) =>
    latency(receipts.filter((r) => !opts.customerId || r.customerId === opts.customerId).map(summary)),
  salesReceipt: (id) => {
    const r = receipts.find((x) => x.id === id);
    return r ? latency(r) : Promise.reject(new Error('Sales receipt not found'));
  },
  createSalesReceipt: (input) => {
    seq += 1;
    const receipt: SalesReceipt = {
      ...input,
      ...built(input),
      id: `sr${seq}`,
      number: input.number.trim() || String(1000 + seq),
      customerName: nameOf(input.customerId),
      voided: false,
    };
    receipts = [receipt, ...receipts];
    return latency({ receipt, paymentDetailsSaved: true });
  },
  voidSalesReceipt: () => Promise.reject(new Error(NO_VOID)),
  refundReceipts: (opts = {}) =>
    latency(refunds.filter((r) => !opts.customerId || r.customerId === opts.customerId).map(summary)),
  refundReceipt: (id) => {
    const r = refunds.find((x) => x.id === id);
    return r ? latency(r) : Promise.reject(new Error('Refund receipt not found'));
  },
  createRefundReceipt: (input) => {
    seq += 1;
    const receipt: RefundReceipt = {
      ...input,
      ...built(input),
      id: `rr${seq}`,
      number: input.number.trim() || String(1000 + seq),
      customerName: nameOf(input.customerId),
      voided: false,
    };
    refunds = [receipt, ...refunds];
    return latency(receipt);
  },
  editRefundReceipt: (id, edit) => {
    refunds = refunds.map((r) => (r.id === id ? { ...r, ...edit } : r));
    const r = refunds.find((x) => x.id === id);
    return r ? latency(r) : Promise.reject(new Error('Refund receipt not found'));
  },
  voidRefundReceipt: () => Promise.reject(new Error(NO_VOID)),
  creditMemos: (opts = {}) =>
    latency(
      memos
        .filter((m) => !opts.customerId || m.customerId === opts.customerId)
        .map((m) => ({ ...summary(m), remaining: m.remaining })),
    ),
  creditMemo: (id) => {
    const m = memos.find((x) => x.id === id);
    return m ? latency(m) : Promise.reject(new Error('Credit memo not found'));
  },
  createCreditMemo: (input) => {
    seq += 1;
    const b = built(input);
    const memo: CreditMemo = {
      ...input,
      ...b,
      paymentMethod: null,
      id: `cm${seq}`,
      number: input.number.trim() || String(1000 + seq),
      customerName: nameOf(input.customerId),
      remaining: b.total,
      voided: false,
    };
    memos = [memo, ...memos];
    return latency(memo);
  },
  voidCreditMemo: () => Promise.reject(new Error(NO_VOID)),
  creditMemoActivity: () => latency({ applied: [], refunds: [] }),
  applyCreditMemo: () => Promise.reject(new Error(NO_CREDIT_USE)),
  removeCreditApplication: () => Promise.reject(new Error(NO_CREDIT_USE)),
  refundCreditMemo: () => Promise.reject(new Error(NO_CREDIT_USE)),
  voidCreditRefund: () => Promise.reject(new Error(NO_VOID)),
  // Sample data keeps no customer credits to use, so Receive payment shows no Credits grid.
  customerCredits: () => latency([]),
  receivePaymentWithCredits: () => Promise.reject(new Error(NO_CREDIT_USE)),
};

/** Test hook: forget everything created in this session. */
export function resetSalesFormsMock() {
  receipts = [];
  refunds = [];
  memos = [];
  seq = 0;
}
