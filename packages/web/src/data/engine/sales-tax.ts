/** C2 sales tax (`/api/ob/sales-tax`, design/c2-sales-tax-web.md). Wire is snake_case; `request` camelises it. */
import { bool, centsToNumber, str, toCents } from '@/lib/api/normalize';
import type {
  AdjustmentReason,
  AgencyLiability,
  CombinedRateInput,
  FilingFrequency,
  LiabilityQuery,
  LiabilityRateLine,
  LiabilityReport,
  ReportingMethod,
  SalesTaxAbilities,
  SalesTaxRate,
  TaxAdjustmentInput,
  TaxAgency,
  TaxAgencyInput,
  TaxAmounts,
  TaxDocType,
  TaxPaymentDoc,
  TaxPaymentInput,
  TaxPeriods,
} from '../types';
import { request } from './http';

type Num = number | string;
type Id = number | string | null | undefined;

const id = (v: Id) => (v === null || v === undefined ? null : String(v));
const ymd = (v: unknown) => String(v ?? '').slice(0, 10);

interface RawAgency {
  id: number;
  name: string;
  filingFrequency: FilingFrequency;
  startDate: string;
  reportingMethod: ReportingMethod;
  registrationNumber?: string | null;
  active: boolean | number;
  rateIds?: number[];
}

interface RawAmounts {
  collected: Num;
  adjusted: Num;
  paid: Num;
  owed: Num;
}

interface RawPeriod extends RawAmounts {
  periodStart: string;
  periodEnd: string;
  status: 'filed' | 'open';
  filedAt?: string | null;
  filedAmounts?: RawAmounts | null;
}

interface RawRate {
  taxRateId: number;
  name: string;
  code: string;
  rate: Num;
  active: boolean | number;
  isCombined: boolean;
  agencyId: Id;
  agencyName?: string | null;
  components?: {
    taxRateId: number;
    name: string | null;
    rate: Num;
    agencyId: Id;
    agencyName?: string | null;
  }[];
}

interface RawRateLine {
  taxRateId: number;
  name: string;
  rate: Num;
  collected: Num;
}

interface RawPayment {
  id: number;
  type: TaxDocType;
  agencyId: number;
  periodStart: string;
  periodEnd: string;
  date: string;
  amount: Num;
  bankAccountId?: Id;
  accountId?: Id;
  reason?: AdjustmentReason | null;
  referenceNo?: string | null;
  memo?: string | null;
  voidedAt?: string | null;
  voidReason?: string | null;
}

export const mapAgency = (a: RawAgency): TaxAgency => ({
  id: String(a.id),
  name: a.name,
  filingFrequency: a.filingFrequency,
  startDate: ymd(a.startDate),
  reportingMethod: a.reportingMethod === 'cash' ? 'cash' : 'accrual',
  registrationNumber: str(a.registrationNumber) ?? '',
  active: bool(a.active),
  rateIds: (a.rateIds ?? []).map(String),
});

const amounts = (r: RawAmounts): TaxAmounts => ({
  collected: toCents(r.collected),
  adjusted: toCents(r.adjusted),
  paid: toCents(r.paid),
  owed: toCents(r.owed),
});

const rateLine = (r: RawRateLine): LiabilityRateLine => ({
  taxRateId: String(r.taxRateId),
  name: r.name,
  rate: Number(r.rate),
  collected: toCents(r.collected),
});

export const mapRate = (r: RawRate): SalesTaxRate => ({
  id: String(r.taxRateId),
  name: r.name,
  code: r.code ?? '',
  rate: Number(r.rate),
  active: bool(r.active),
  isCombined: Boolean(r.isCombined),
  agencyId: id(r.agencyId),
  agencyName: r.agencyName ?? null,
  components: (r.components ?? []).map((c) => ({
    id: String(c.taxRateId),
    name: c.name ?? '',
    rate: Number(c.rate),
    agencyId: id(c.agencyId),
    agencyName: c.agencyName ?? null,
  })),
});

export const mapPayment = (p: RawPayment): TaxPaymentDoc => ({
  id: String(p.id),
  type: p.type === 'adjustment' ? 'adjustment' : 'payment',
  agencyId: String(p.agencyId),
  periodStart: ymd(p.periodStart),
  periodEnd: ymd(p.periodEnd),
  date: ymd(p.date),
  amount: toCents(p.amount),
  bankAccountId: id(p.bankAccountId),
  accountId: id(p.accountId),
  reason: p.reason ?? null,
  referenceNo: str(p.referenceNo) ?? '',
  memo: str(p.memo) ?? '',
  voided: Boolean(p.voidedAt),
  voidReason: str(p.voidReason) ?? '',
});

// ------------------------------------------------------------------ agencies and periods

export async function listTaxAgencies(): Promise<TaxAgency[]> {
  const r = await request<{ agencies: RawAgency[] }>('GET', '/api/ob/sales-tax/agencies');
  return (r.agencies ?? []).map(mapAgency);
}

export function agencyBody(input: TaxAgencyInput): Record<string, unknown> {
  return {
    name: input.name.trim(),
    filingFrequency: input.filingFrequency,
    startDate: input.startDate,
    reportingMethod: input.reportingMethod,
    registrationNumber: input.registrationNumber.trim(),
    ...(input.active === undefined ? {} : { active: input.active }),
  };
}

export async function saveTaxAgency(agencyId: string | null, input: TaxAgencyInput): Promise<{ id: string }> {
  const r = agencyId
    ? await request<{ id: number }>('PUT', '/api/ob/sales-tax/agencies/{id}', {
        path: { id: agencyId },
        body: agencyBody(input),
      })
    : await request<{ id: number }>('POST', '/api/ob/sales-tax/agencies', { body: agencyBody(input) });
  return { id: String(r?.id ?? agencyId ?? '') };
}

export async function getTaxPeriods(agencyId: string): Promise<TaxPeriods> {
  const r = await request<{
    agencyId: number;
    agencyName: string;
    filingFrequency: FilingFrequency;
    basis: ReportingMethod;
    periods: RawPeriod[];
    truncated?: boolean;
  }>('GET', '/api/ob/sales-tax/agencies/{id}/periods', { path: { id: agencyId } });
  return {
    agencyId: String(r.agencyId),
    agencyName: r.agencyName,
    filingFrequency: r.filingFrequency,
    basis: r.basis === 'cash' ? 'cash' : 'accrual',
    truncated: Boolean(r.truncated),
    periods: (r.periods ?? []).map((p) => ({
      periodStart: ymd(p.periodStart),
      periodEnd: ymd(p.periodEnd),
      filed: p.status === 'filed',
      filedAt: p.filedAt ?? null,
      ...amounts(p),
      filedAmounts: p.filedAmounts ? amounts(p.filedAmounts) : null,
    })),
  };
}

export async function fileTaxReturn(agencyId: string, periodStart: string): Promise<void> {
  await request('POST', '/api/ob/sales-tax/agencies/{id}/periods/file', {
    path: { id: agencyId },
    body: { periodStart },
  });
}

export async function unfileTaxReturn(agencyId: string, periodStart: string): Promise<void> {
  await request('POST', '/api/ob/sales-tax/agencies/{id}/periods/unfile', {
    path: { id: agencyId },
    body: { periodStart },
  });
}

// ------------------------------------------------------------------ rates

export async function listSalesTaxRates(): Promise<SalesTaxRate[]> {
  const r = await request<{ rates: RawRate[] }>('GET', '/api/ob/sales-tax/rates');
  return (r.rates ?? []).map(mapRate);
}

export async function assignRateAgency(taxRateId: string, agencyId: string | null): Promise<void> {
  await request('PUT', '/api/ob/sales-tax/rates/{taxRateId}/agency', {
    path: { taxRateId },
    body: { agencyId: agencyId === null ? null : Number(agencyId) },
  });
}

export async function saveCombinedRate(rateId: string | null, input: CombinedRateInput): Promise<void> {
  const body = {
    name: input.name.trim(),
    code: input.code.trim(),
    description: input.description.trim() || undefined,
    componentIds: input.componentIds.map(Number),
  };
  if (rateId) {
    await request('PUT', '/api/ob/sales-tax/combined-rates/{id}', { path: { id: rateId }, body });
  } else {
    await request('POST', '/api/ob/sales-tax/combined-rates', { body });
  }
}

// ------------------------------------------------------------------ liability

export async function getSalesTaxLiability(query: LiabilityQuery = {}): Promise<LiabilityReport> {
  const r = await request<{
    fromDate: string | null;
    toDate: string | null;
    basis: ReportingMethod;
    agencies: (RawAmounts & { agencyId: number; agencyName: string; rates: RawRateLine[] })[];
    unassigned: { collected: Num; other: Num; owed: Num; rates: RawRateLine[] };
    totals: RawAmounts;
    purchaseTax: Num | null;
    ledgerBalance: Num | null;
  }>('GET', '/api/ob/sales-tax/liability', {
    query: {
      from_date: query.fromDate || undefined,
      to_date: query.toDate || undefined,
      basis: query.basis,
      agency_id: query.agencyId,
    },
  });
  const agencies: AgencyLiability[] = (r.agencies ?? []).map((a) => ({
    agencyId: String(a.agencyId),
    agencyName: a.agencyName,
    ...amounts(a),
    rates: (a.rates ?? []).map(rateLine),
  }));
  return {
    fromDate: r.fromDate ?? null,
    toDate: r.toDate ?? null,
    basis: r.basis === 'cash' ? 'cash' : 'accrual',
    agencies,
    unassigned: {
      collected: toCents(r.unassigned?.collected),
      other: toCents(r.unassigned?.other),
      owed: toCents(r.unassigned?.owed),
      rates: (r.unassigned?.rates ?? []).map(rateLine),
    },
    totals: amounts(r.totals ?? { collected: 0, adjusted: 0, paid: 0, owed: 0 }),
    purchaseTax: r.purchaseTax === null || r.purchaseTax === undefined ? null : toCents(r.purchaseTax),
    ledgerBalance:
      r.ledgerBalance === null || r.ledgerBalance === undefined ? null : toCents(r.ledgerBalance),
  };
}

// ------------------------------------------------------------------ payments and adjustments

export async function listTaxPayments(opts: { agencyId?: string } = {}): Promise<TaxPaymentDoc[]> {
  const r = await request<{ payments: RawPayment[] }>('GET', '/api/ob/sales-tax/payments', {
    query: { agency_id: opts.agencyId },
  });
  return (r.payments ?? []).map(mapPayment);
}

export function paymentBody(input: TaxPaymentInput): Record<string, unknown> {
  return {
    agencyId: Number(input.agencyId),
    periodStart: input.periodStart,
    paymentDate: input.paymentDate,
    amount: centsToNumber(input.amount),
    bankAccountId: Number(input.bankAccountId),
    referenceNo: input.referenceNo.trim() || undefined,
    memo: input.memo.trim() || undefined,
    fileReturn: input.fileReturn,
  };
}

export function adjustmentBody(input: TaxAdjustmentInput): Record<string, unknown> {
  return {
    agencyId: Number(input.agencyId),
    periodStart: input.periodStart,
    adjustmentDate: input.adjustmentDate,
    amount: centsToNumber(input.amount),
    accountId: Number(input.accountId),
    reason: input.reason,
    memo: input.memo.trim() || undefined,
  };
}

export async function recordTaxPayment(input: TaxPaymentInput): Promise<{ id: string }> {
  const r = await request<{ id: number }>('POST', '/api/ob/sales-tax/payments', { body: paymentBody(input) });
  return { id: String(r?.id ?? '') };
}

export async function recordTaxAdjustment(input: TaxAdjustmentInput): Promise<{ id: string }> {
  const r = await request<{ id: number }>('POST', '/api/ob/sales-tax/adjustments', {
    body: adjustmentBody(input),
  });
  return { id: String(r?.id ?? '') };
}

export async function voidTaxPayment(paymentId: string, reason: string): Promise<void> {
  await request('POST', '/api/ob/sales-tax/payments/{id}/void', {
    path: { id: paymentId },
    body: reason.trim() ? { reason: reason.trim() } : {},
  });
}

// ------------------------------------------------------------------ abilities

const ALL: SalesTaxAbilities = {
  manage: true,
  file: true,
  pay: true,
  adjust: true,
  voidPayment: true,
  voidAdjustment: true,
};

/**
 * The same pairs the engine's controller checks (SalesTax.controller.ts): a payment also needs Cashflow Create,
 * an adjustment ManualJournal Create, and voiding needs the matching Delete.
 */
export function abilitiesFrom(list: { subject: string; action: string }[]): SalesTaxAbilities {
  if (list.some((a) => a.subject === 'all' && a.action === 'manage')) return { ...ALL };
  const can = (subject: string, action: string) =>
    list.some((a) => a.subject === subject && (a.action === action || a.action === 'manage'));
  const tax = (action: string) => can('TaxRate', action);
  return {
    manage: tax('Create') && tax('Edit'),
    file: tax('Edit'),
    pay: tax('Create') && can('Cashflow', 'Create'),
    adjust: tax('Create') && can('ManualJournal', 'Create'),
    voidPayment: tax('Delete') && can('Cashflow', 'Delete'),
    voidAdjustment: tax('Delete') && can('ManualJournal', 'Delete'),
  };
}

let abilitiesPromise: Promise<SalesTaxAbilities> | null = null;

/** Cached per session. If the abilities can't be read, every action shows and the engine's own check decides. */
export function salesTaxAbilities(): Promise<SalesTaxAbilities> {
  abilitiesPromise ??= request<{ abilities?: { subject: string; action: string }[] }>(
    'GET',
    '/api/dashboard/boot',
  )
    .then((r) => (Array.isArray(r.abilities) ? abilitiesFrom(r.abilities) : { ...ALL }))
    .catch(() => {
      abilitiesPromise = null;
      return { ...ALL };
    });
  return abilitiesPromise;
}

export function resetSalesTaxAbilities(): void {
  abilitiesPromise = null;
}
