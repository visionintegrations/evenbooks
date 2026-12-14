/**
 * Evenbooks M7-3a: the 1099 report as a pure function over loaded documents
 * (see docs/evenbooks/design/m7-po-1099-mileage.md). Cash basis: an expense or
 * check counts on its payment date; a bill payment is spread over the paid
 * bill's lines (largest remainder to the cent) and counts on its payment date.
 * Nothing here posts or writes. Money is BigInt cents.
 */
import { csvText } from '../TieOut/csv';
import { allocateCents } from './allocate';
import {
  BOX_CODES,
  BoxCode,
  thresholdMilli,
  thresholdsForYear,
} from './Vendor1099.constants';
import { formatTaxId, maskTaxId } from './taxId';

export interface VendorInfo {
  id: number;
  name: string;
  taxIdType: string | null;
  taxIdLast4: string | null;
}

export interface AccountInfo1099 {
  name: string;
  type: string;
}

export interface ExpenseSource {
  id: number;
  number: string | null;
  date: string;
  vendorId: number;
  paymentAccountId: number;
  published: boolean;
  voided: boolean;
  /** Category lines; amounts already in base currency. */
  lines: { index: number; accountId: number; amountCents: bigint }[];
}

/** A bill as seen by one payment or credit: weights for spreading the amount. */
export interface BillShare {
  billId: number;
  billNumber: string | null;
  billVoided: boolean;
  /** Amount applied to this bill, base currency. */
  amountCents: bigint;
  /** Line weights (any consistent unit, e.g. document-currency thousandths). */
  lines: { index: number; accountId: number | null; weight: bigint }[];
  /** Bill total minus the lines (tax, adjustment, discount), same unit. */
  otherWeight: bigint;
}

export interface BillPaymentSource {
  id: number;
  number: string | null;
  date: string;
  vendorId: number;
  paymentAccountId: number;
  voided: boolean;
  entries: BillShare[];
}

export interface VendorCreditSource {
  id: number;
  number: string | null;
  date: string;
  vendorId: number;
  voided: boolean;
  applications: BillShare[];
}

export interface ReportInput {
  year: number;
  /** Vendors flagged for 1099 tracking only. */
  vendors: Map<number, VendorInfo>;
  accountBoxes: Map<number, BoxCode>;
  accounts: Map<number, AccountInfo1099>;
  expenses: ExpenseSource[];
  billPayments: BillPaymentSource[];
  vendorCredits: VendorCreditSource[];
}

export type DocumentType1099 = 'expense' | 'bill_payment' | 'vendor_credit';
export type ExclusionReason =
  | 'credit_card'
  | 'voided'
  | 'draft'
  | 'vendor_credit';

interface Piece {
  date: string;
  vendorId: number;
  documentType: DocumentType1099;
  documentId: number;
  documentNumber: string | null;
  billId: number | null;
  billNumber: string | null;
  lineIndex: number;
  accountId: number;
  box: BoxCode;
  cents: bigint;
  exclusion: ExclusionReason | null;
}

export const centsToNumber = (cents: bigint): number => {
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  const n = Number(`${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`);
  return negative && n !== 0 ? -n : n;
};

const sortPieces = (a: Piece, b: Piece) =>
  a.date.localeCompare(b.date) ||
  a.documentType.localeCompare(b.documentType) ||
  a.documentId - b.documentId ||
  (a.billId ?? 0) - (b.billId ?? 0) ||
  a.lineIndex - b.lineIndex;

interface AllocationCheck {
  bill_payment_id: number;
  bill_id: number;
  payment_amount: number;
  allocated_total: number;
}

function collect(input: ReportInput) {
  const pieces: Piece[] = [];
  const checks: AllocationCheck[] = [];
  const isCard = (accountId: number) =>
    input.accounts.get(accountId)?.type === 'credit-card';

  for (const e of input.expenses) {
    if (!input.vendors.has(e.vendorId)) continue;
    const exclusion: ExclusionReason | null = e.voided
      ? 'voided'
      : !e.published
        ? 'draft'
        : isCard(e.paymentAccountId)
          ? 'credit_card'
          : null;
    for (const line of e.lines) {
      const box = input.accountBoxes.get(line.accountId);
      if (!box) continue;
      pieces.push({
        date: e.date,
        vendorId: e.vendorId,
        documentType: 'expense',
        documentId: e.id,
        documentNumber: e.number,
        billId: null,
        billNumber: null,
        lineIndex: line.index,
        accountId: line.accountId,
        box,
        cents: line.amountCents,
        exclusion,
      });
    }
  }

  const spread = (
    share: BillShare,
    base: Omit<
      Piece,
      'billId' | 'billNumber' | 'lineIndex' | 'accountId' | 'box' | 'cents'
    >,
    onChecked?: (allocated: bigint) => void,
  ) => {
    const parts = allocateCents(share.amountCents, [
      ...share.lines.map((l) => l.weight),
      share.otherWeight,
    ]);
    onChecked?.(parts.reduce((s, p) => s + p, 0n));
    share.lines.forEach((line, i) => {
      const box =
        line.accountId === null
          ? undefined
          : input.accountBoxes.get(line.accountId);
      if (!box || line.accountId === null) return;
      pieces.push({
        ...base,
        billId: share.billId,
        billNumber: share.billNumber,
        lineIndex: line.index,
        accountId: line.accountId,
        box,
        cents: parts[i],
      });
    });
  };

  for (const p of input.billPayments) {
    if (!input.vendors.has(p.vendorId)) continue;
    for (const entry of p.entries) {
      const exclusion: ExclusionReason | null =
        p.voided || entry.billVoided
          ? 'voided'
          : isCard(p.paymentAccountId)
            ? 'credit_card'
            : null;
      spread(
        entry,
        {
          date: p.date,
          vendorId: p.vendorId,
          documentType: 'bill_payment',
          documentId: p.id,
          documentNumber: p.number,
          exclusion,
        },
        exclusion
          ? undefined
          : (allocated) =>
              checks.push({
                bill_payment_id: p.id,
                bill_id: entry.billId,
                payment_amount: centsToNumber(entry.amountCents),
                allocated_total: centsToNumber(allocated),
              }),
      );
    }
  }

  for (const c of input.vendorCredits) {
    if (!input.vendors.has(c.vendorId) || c.voided) continue;
    for (const app of c.applications) {
      if (app.billVoided) continue;
      spread(app, {
        date: c.date,
        vendorId: c.vendorId,
        documentType: 'vendor_credit',
        documentId: c.id,
        documentNumber: c.number,
        exclusion: 'vendor_credit',
      });
    }
  }

  pieces.sort(sortPieces);
  return { pieces, checks };
}

const pieceJson = (p: Piece, input: ReportInput) => ({
  date: p.date,
  vendor_id: p.vendorId,
  vendor_name: input.vendors.get(p.vendorId)?.name ?? '',
  document_type: p.documentType,
  document_id: p.documentId,
  document_number: p.documentNumber,
  bill_id: p.billId,
  bill_number: p.billNumber,
  line_index: p.lineIndex,
  account_id: p.accountId,
  account_name: input.accounts.get(p.accountId)?.name ?? '',
  box: p.box,
  amount: centsToNumber(p.cents),
});

export function build1099Detail(input: ReportInput, vendorId?: number) {
  const { pieces, checks } = collect(input);
  const keep = (p: Piece) => vendorId === undefined || p.vendorId === vendorId;
  return {
    year: input.year,
    from_date: `${input.year}-01-01`,
    to_date: `${input.year}-12-31`,
    rows: pieces
      .filter((p) => !p.exclusion && keep(p))
      .map((p) => pieceJson(p, input)),
    excluded: pieces
      .filter((p) => p.exclusion && keep(p))
      .map((p) => ({ ...pieceJson(p, input), reason: p.exclusion! })),
    allocation_checks: checks,
  };
}

export type Include1099 = 'above_threshold' | 'all';

export function build1099Summary(input: ReportInput, include: Include1099) {
  const { pieces } = collect(input);
  const totals = new Map<number, Map<BoxCode, bigint>>();
  for (const id of input.vendors.keys()) totals.set(id, new Map());
  for (const p of pieces) {
    if (p.exclusion) continue;
    const boxes = totals.get(p.vendorId)!;
    boxes.set(p.box, (boxes.get(p.box) ?? 0n) + p.cents);
  }

  const vendors = [...totals.entries()]
    .map(([id, boxes]) => {
      const vendor = input.vendors.get(id)!;
      const above = BOX_CODES.some(
        (b) =>
          (boxes.get(b) ?? 0n) > 0n &&
          (boxes.get(b) ?? 0n) * 10n >= thresholdMilli(input.year, b),
      );
      const total = [...boxes.values()].reduce((s, c) => s + c, 0n);
      return {
        vendor_id: id,
        vendor_name: vendor.name,
        tax_id_type: vendor.taxIdType,
        tax_id_masked: maskTaxId(vendor.taxIdType, vendor.taxIdLast4),
        missing_tax_id: !vendor.taxIdLast4,
        boxes: Object.fromEntries(
          BOX_CODES.map((b) => [b, centsToNumber(boxes.get(b) ?? 0n)]),
        ) as Record<BoxCode, number>,
        total: centsToNumber(total),
        above_threshold: above,
      };
    })
    .filter((v) => include === 'all' || v.above_threshold)
    .sort(
      (a, b) =>
        a.vendor_name.localeCompare(b.vendor_name) || a.vendor_id - b.vendor_id,
    );

  const t = thresholdsForYear(input.year);
  return {
    year: input.year,
    from_date: `${input.year}-01-01`,
    to_date: `${input.year}-12-31`,
    include,
    thresholds: t.thresholds,
    thresholds_source_year: t.source_year,
    thresholds_provisional: t.provisional,
    vendors,
    totals: {
      boxes: Object.fromEntries(
        BOX_CODES.map((b) => [
          b,
          centsToNumber(
            vendors.reduce(
              (s, v) => s + BigInt(Math.round(v.boxes[b] * 100)),
              0n,
            ),
          ),
        ]),
      ) as Record<BoxCode, number>,
      total: centsToNumber(
        vendors.reduce((s, v) => s + BigInt(Math.round(v.total * 100)), 0n),
      ),
    },
  };
}

export type Summary1099 = ReturnType<typeof build1099Summary>;

const amountCell = (n: number) => n.toFixed(2);

/**
 * CSV for a filing service. `fullTaxIds` (vendor id -> 9 digits) is only
 * passed in when the caller may export full IDs; otherwise IDs stay masked.
 */
export function summaryToCsv(
  summary: Summary1099,
  fullTaxIds: Map<number, string>,
): string {
  const header = [
    'Vendor',
    'Tax ID type',
    'Tax ID',
    ...BOX_CODES,
    'Total',
    'Reaches threshold',
  ];
  const rows = summary.vendors.map((v) => {
    const full = fullTaxIds.get(v.vendor_id);
    return [
      csvText(v.vendor_name),
      csvText(v.tax_id_type ? v.tax_id_type.toUpperCase() : ''),
      csvText(
        full ? formatTaxId(v.tax_id_type, full) : (v.tax_id_masked ?? ''),
      ),
      ...BOX_CODES.map((b) => amountCell(v.boxes[b])),
      amountCell(v.total),
      v.above_threshold ? 'Yes' : 'No',
    ];
  });
  return (
    [header.map(csvText), ...rows].map((r) => r.join(',')).join('\r\n') + '\r\n'
  );
}
