import {
  RecurringError,
  recurringError,
  RecurringTxnType,
  RECURRING_TXN_TYPES,
} from './RecurringTransactions.types';
import { daysBetween, shiftDays, toDateString } from './schedule';

/**
 * Evenbooks B4: what differs per transaction type, kept free of engine imports so it is unit-testable.
 * The engine bindings (DTO class, create service, created event) live in `TxnEngineBindings.ts`.
 */
export interface TxnTypeSpec {
  label: string;
  /** The payload's transaction date field. */
  dateField: string;
  /** Date fields that keep their offset from the transaction date (due date, expiration date). */
  relatedDates: string[];
  numberField?: string;
  /** auto: the engine numbers it; generated: we must send one (the engine has no auto number). */
  numbering: 'auto' | 'generated' | 'none';
  /** Flags that make the generated transaction post, as saving the form does in QuickBooks. */
  postFlags: Record<string, unknown>;
  contactField?: string;
  /** Payload fields forced on every occurrence. */
  fixed?: Record<string, unknown>;
}

export const TXN_TYPES: Record<RecurringTxnType, TxnTypeSpec> = {
  invoice: {
    label: 'Invoice',
    dateField: 'invoiceDate',
    relatedDates: ['dueDate'],
    numberField: 'invoiceNo',
    numbering: 'auto',
    postFlags: { delivered: true },
    contactField: 'customerId',
  },
  sales_receipt: {
    label: 'Sales Receipt',
    dateField: 'receiptDate',
    relatedDates: [],
    numberField: 'receiptNumber',
    numbering: 'auto',
    postFlags: { closed: true },
    contactField: 'customerId',
  },
  estimate: {
    label: 'Estimate',
    dateField: 'estimateDate',
    relatedDates: ['expirationDate'],
    numberField: 'estimateNumber',
    numbering: 'auto',
    postFlags: {},
    contactField: 'customerId',
  },
  credit_memo: {
    label: 'Credit Memo',
    dateField: 'creditNoteDate',
    relatedDates: [],
    numberField: 'creditNoteNumber',
    numbering: 'auto',
    postFlags: { open: true },
    contactField: 'customerId',
  },
  bill: {
    label: 'Bill',
    dateField: 'billDate',
    relatedDates: ['dueDate'],
    numberField: 'billNumber',
    numbering: 'generated',
    postFlags: { open: true },
    contactField: 'vendorId',
  },
  expense: {
    label: 'Expense',
    dateField: 'paymentDate',
    relatedDates: [],
    numbering: 'none',
    postFlags: { publish: true },
    contactField: 'payeeId',
  },
  vendor_credit: {
    label: 'Vendor Credit',
    dateField: 'vendorCreditDate',
    relatedDates: [],
    numberField: 'vendorCreditNumber',
    numbering: 'auto',
    postFlags: { open: true },
    contactField: 'vendorId',
  },
  journal_entry: {
    label: 'Journal Entry',
    dateField: 'date',
    relatedDates: [],
    numberField: 'journalNumber',
    // POST /manual-journals ignores manual_journals.auto_increment (see repo gotchas).
    numbering: 'generated',
    postFlags: { publish: true },
  },
  transfer: {
    label: 'Transfer',
    dateField: 'date',
    relatedDates: [],
    numberField: 'transactionNumber',
    numbering: 'auto',
    postFlags: { publish: true },
    fixed: { transactionType: 'transfer_to_account' },
  },
};

export function txnSpec(type: unknown): TxnTypeSpec {
  if (!RECURRING_TXN_TYPES.includes(type as RecurringTxnType)) {
    throw recurringError(RecurringError.TXN_TYPE_INVALID);
  }
  return TXN_TYPES[type as RecurringTxnType];
}

// ---- money: integer thousandths (the engine's decimal(13,3)), never floats ----

const DECIMAL = /^(-)?(\d+)(?:\.(\d+))?$/;

/** Parses a decimal number or string into integer thousandths, rounding half away from zero. */
export function toMilli(value: unknown): bigint {
  if (value == null || value === '') return 0n;
  const s =
    typeof value === 'number' ? numberToPlain(value) : String(value).trim();
  const m = DECIMAL.exec(s);
  if (!m) return 0n;
  const [, neg, whole, frac = ''] = m;
  const digits = (frac + '0000').slice(0, 4);
  let milli = BigInt(whole) * 1000n + BigInt(digits.slice(0, 3));
  if (Number(digits[3]) >= 5) milli += 1n;
  return neg ? -milli : milli;
}

const numberToPlain = (n: number): string =>
  Number.isFinite(n)
    ? n.toLocaleString('en-US', {
        useGrouping: false,
        maximumFractionDigits: 20,
      })
    : '0';

/** Multiplies two thousandths amounts, rounding half away from zero. */
export function mulMilli(a: bigint, b: bigint): bigint {
  const p = a * b;
  const neg = p < 0n;
  const abs = neg ? -p : p;
  const q = (abs + 500n) / 1000n;
  return neg ? -q : q;
}

/** `pctMilli` percent (thousandths) of a thousandths amount, rounding half away from zero once. */
export function percentOfMilli(amount: bigint, pctMilli: bigint): bigint {
  const p = amount * pctMilli;
  const neg = p < 0n;
  const abs = neg ? -p : p;
  const q = (abs + 50_000n) / 100_000n;
  return neg ? -q : q;
}

/** Thousandths to a fixed 2-decimal string when exact to the cent, else 3 decimals. */
export function fromMilli(milli: bigint): string {
  const neg = milli < 0n;
  const abs = neg ? -milli : milli;
  const whole = abs / 1000n;
  const frac = (abs % 1000n).toString().padStart(3, '0');
  const fracOut = frac.endsWith('0') ? frac.slice(0, 2) : frac;
  return `${neg ? '-' : ''}${whole}.${fracOut}`;
}

const PERCENT = 'percentage';

/** One item line's amount: quantity × rate less its discount. */
function itemLineMilli(line: any): bigint {
  const gross = mulMilli(toMilli(line?.quantity ?? 1), toMilli(line?.rate));
  const discount = toMilli(line?.discount);
  if (!discount) return gross;
  if ((line?.discountType ?? PERCENT) === PERCENT) {
    return gross - percentOfMilli(gross, discount);
  }
  return gross - discount;
}

/** Template amount before tax: what the list shows in "Amount before tax". Tax is left out on purpose. */
export function payloadTotalMilli(type: RecurringTxnType, p: any): bigint {
  switch (type) {
    case 'journal_entry':
      return (p?.entries ?? []).reduce(
        (sum: bigint, e: any) => sum + toMilli(e?.debit),
        0n,
      );
    case 'expense':
      return (p?.categories ?? []).reduce(
        (sum: bigint, c: any) => sum + toMilli(c?.amount),
        0n,
      );
    case 'transfer':
      return toMilli(p?.amount);
    default: {
      const subtotal = (p?.entries ?? []).reduce(
        (sum: bigint, e: any) => sum + itemLineMilli(e),
        0n,
      );
      const discount = toMilli(p?.discount);
      const afterDiscount = !discount
        ? subtotal
        : (p?.discountType ?? PERCENT) === PERCENT
          ? subtotal - percentOfMilli(subtotal, discount)
          : subtotal - discount;
      return afterDiscount + toMilli(p?.adjustment);
    }
  }
}

/** Journal templates must balance before they are saved. */
export function assertJournalBalanced(p: any): void {
  const entries = p?.entries ?? [];
  const debit = entries.reduce(
    (s: bigint, e: any) => s + toMilli(e?.debit),
    0n,
  );
  const credit = entries.reduce(
    (s: bigint, e: any) => s + toMilli(e?.credit),
    0n,
  );
  if (debit !== credit || debit === 0n) {
    throw recurringError(RecurringError.JOURNAL_UNBALANCED, {
      debit: fromMilli(debit),
      credit: fromMilli(credit),
    });
  }
}

export function payloadContactId(
  type: RecurringTxnType,
  p: any,
): number | null {
  const field = TXN_TYPES[type].contactField;
  const id = field ? Number(p?.[field]) : NaN;
  return Number.isInteger(id) && id > 0 ? id : null;
}

/** A number for types the engine cannot auto-number: RT<template>-<yyyymmdd>[-<suffix>]. */
export function generatedNumber(
  templateId: number,
  date: string,
  suffix?: string,
): string {
  const base = `RT${templateId}-${date.replace(/-/g, '')}`;
  return suffix ? `${base}-${suffix}` : base;
}

/**
 * The create DTO for one occurrence: dated `date`, related dates shifted by the same offset, the number
 * handled per type and the posting flags set. The stored template payload is never mutated.
 */
export function buildOccurrencePayload(
  type: RecurringTxnType,
  payload: Record<string, any>,
  date: string,
  number?: string,
): Record<string, any> {
  const spec = TXN_TYPES[type];
  const out: Record<string, any> = JSON.parse(JSON.stringify(payload ?? {}));
  const original = toDateString(out[spec.dateField]);
  for (const field of spec.relatedDates) {
    const related = toDateString(out[field]);
    if (related && original) {
      out[field] = shiftDays(date, daysBetween(original, related));
    } else if (related) {
      out[field] = date;
    }
  }
  out[spec.dateField] = date;
  if (spec.numberField) {
    if (spec.numbering === 'generated' && number)
      out[spec.numberField] = number;
    else delete out[spec.numberField];
  }
  Object.assign(out, spec.postFlags, spec.fixed ?? {});
  return out;
}

/**
 * The payload as stored: the template's own date fields are kept (they anchor related-date offsets),
 * the number is dropped (each occurrence gets its own) and fixed fields are applied.
 */
export function normaliseTemplatePayload(
  type: RecurringTxnType,
  payload: Record<string, any>,
  fallbackDate: string,
): Record<string, any> {
  const spec = TXN_TYPES[type];
  const out: Record<string, any> = JSON.parse(JSON.stringify(payload ?? {}));
  out[spec.dateField] = toDateString(out[spec.dateField]) ?? fallbackDate;
  for (const field of spec.relatedDates) {
    if (out[field] != null) out[field] = toDateString(out[field]);
  }
  if (spec.numberField) delete out[spec.numberField];
  Object.assign(out, spec.fixed ?? {});
  return out;
}
