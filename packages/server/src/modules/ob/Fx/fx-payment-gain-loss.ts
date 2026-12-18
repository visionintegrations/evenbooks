/**
 * Evenbooks M8-FX slice 3: realized exchange gain or loss of a customer
 * payment (receive) or vendor payment (pay), in home currency, positive =
 * gain. The preview uses the same settlement rules the GL posts with (R3:
 * the final payment takes the remaining home balance); the saved payment
 * reads what was posted to Exchange Gain or Loss.
 */
import {
  centsToString,
  homeCents,
  toCents,
  centsToNumber,
  type Cents,
} from './fx-money';
import { fxPaymentGainLossCents, type FxCredit } from './fx-settlement';
import { normalizeRoutePath } from './fx-routes';

export type FxPaymentKind = 'receive' | 'pay';

export interface GainLossObject {
  /** Home-currency decimal string, 2 dp; positive = gain, negative = loss. */
  amount: string;
  currency_code: string | null;
}

export interface PreviewEntry {
  paymentAmount: number | string;
  doc: { total: number | string; rate: number | string };
  /** Other payments on the document (undefined: a later payment exists). */
  otherPaidAmounts?: number[];
  otherCredits?: FxCredit[];
}

/** Gain (+) or loss (-) in home cents, as the GL would post it. */
export const previewGainLoss = (
  kind: FxPaymentKind,
  payment: {
    amount?: number | string | null;
    exchangeRate: number | string;
    entries: PreviewEntry[];
  },
): Cents => {
  const applied = payment.entries.reduce(
    (s, e) => s + toCents(e.paymentAmount),
    0n,
  );
  const amount =
    payment.amount === undefined ||
    payment.amount === null ||
    payment.amount === ''
      ? centsToNumber(applied)
      : Number(payment.amount);
  const cents = fxPaymentGainLossCents(
    amount,
    Number(payment.exchangeRate),
    payment.entries.map((e) => ({
      paymentAmount: Number(e.paymentAmount),
      docTotal: Number(e.doc.total),
      docRate: Number(e.doc.rate),
      otherPaidAmounts: e.otherPaidAmounts,
      otherCredits: e.otherCredits,
    })),
  );
  return kind === 'pay' ? -cents : cents;
};

/** The posted gain/loss from the payment's Exchange Gain or Loss rows; null when none. */
export const postedGainLoss = (
  rows: Array<{ debit: unknown; credit: unknown }>,
  homeCurrency: string | null,
): GainLossObject | null => {
  const net = rows.reduce(
    (s, r) => s + toCents(r.credit ?? 0) - toCents(r.debit ?? 0),
    0n,
  );
  return net === 0n
    ? null
    : { amount: centsToString(net), currency_code: homeCurrency };
};

export const gainLossObject = (
  cents: Cents,
  homeCurrency: string | null,
): GainLossObject | null =>
  cents === 0n
    ? null
    : { amount: centsToString(cents), currency_code: homeCurrency };

const PAYMENT_ROUTES: Record<string, FxPaymentKind> = {
  'payments-received': 'receive',
  'bill-payments': 'pay',
};

/** The payment kind whose response carries realized_gain_loss, or null. */
export const paymentGainLossRoute = (
  method: string,
  routePath: string,
): FxPaymentKind | null => {
  const m = String(method).toUpperCase();
  const path = normalizeRoutePath(routePath);
  const [prefix, param, ...rest] = path.split('/');
  const kind = PAYMENT_ROUTES[prefix];
  if (!kind || rest.length) return null;
  if (param === undefined) return m === 'POST' ? kind : null;
  if (!param.startsWith(':')) return null;
  return m === 'GET' || m === 'PUT' || m === 'POST' ? kind : null;
};

const money2 = (v: unknown) => centsToString(toCents(v));

/** One open invoice / bill for receive payment / pay bills. */
export const openDocumentRow = (doc: {
  id: number;
  number: string | null;
  date: string | null;
  due_date: string | null;
  total: number | string;
  due_amount: number | string;
  currency_code: string | null;
  exchange_rate: number | string | null;
}) => ({
  id: doc.id,
  number: doc.number,
  date: doc.date,
  due_date: doc.due_date,
  total: money2(doc.total),
  due_amount: money2(doc.due_amount),
  currency_code: doc.currency_code,
  exchange_rate: doc.exchange_rate,
  due_amount_home: centsToString(
    homeCents(doc.due_amount, doc.exchange_rate ?? 1),
  ),
});
