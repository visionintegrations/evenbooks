import { Inject, Injectable } from '@nestjs/common';
import { RefundCreditNote } from '@/modules/CreditNoteRefunds/models/RefundCreditNote';
import { Knex } from 'knex';
import * as moment from 'moment';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { Account } from '@/modules/Accounts/models/Account.model';
import { AccountTransaction } from '@/modules/Accounts/models/AccountTransaction.model';
import { ItemEntry } from '@/modules/TransactionItemEntry/models/ItemEntry';
import { PaymentReceivedEntry } from '@/modules/PaymentReceived/models/PaymentReceivedEntry';
import { PaymentReceived } from '@/modules/PaymentReceived/models/PaymentReceived';
import { TaxRateModel } from '@/modules/TaxRates/models/TaxRate.model';
import { ACCOUNT_TYPE } from '@/constants/accounts';
import {
  ObTaxAgency,
  ObTaxFiling,
  ObTaxRateAgency,
  ObTaxRateComponent,
} from './models/ObSalesTax.models';
import { RateComponent, SalesTaxError, taxError, ymd } from './SalesTax.utils';

export const SALE_INVOICE_REFERENCE = 'SaleInvoice';
export const PAYMENT_RECEIVED_REFERENCE = 'PaymentReceive';
// Evenbooks P4a: sales receipts and credit memos post sales tax too.
export const SALE_RECEIPT_REFERENCE = 'SaleReceipt';
export const CREDIT_NOTE_REFERENCE = 'CreditNote';
export const REFUND_CREDIT_NOTE_REFERENCE = 'RefundCreditNote';

/** Where a transaction's sales tax lands: a rate, a date and the basis it counts in. */
export interface TaxHit {
  taxRateId: number;
  date: string;
  /** null counts in both bases (like the GL's null basis). */
  basis: 'accrual' | 'cash' | null;
}

export interface PeriodLockContext {
  rateAgency: Record<number, number>;
  components: Record<number, RateComponent[]>;
  agencyBasis: Record<number, 'accrual' | 'cash'>;
  filings: Array<{
    agencyId: number;
    periodStart: string;
    periodEnd: string;
  }>;
}

export interface FiledPeriodHit {
  agencyId: number;
  periodStart: string;
  periodEnd: string;
  date: string;
  taxRateId: number;
}

/** The agencies a rate's tax is owed to (a combined rate's tax goes to its components' agencies). */
export function agenciesOfRate(
  taxRateId: number,
  ctx: Pick<PeriodLockContext, 'rateAgency' | 'components'>,
): number[] {
  const comps = ctx.components[taxRateId];
  const ids = comps?.length
    ? comps.map((c) => ctx.rateAgency[c.taxRateId])
    : [ctx.rateAgency[taxRateId]];
  return [...new Set(ids.filter((id) => id !== undefined && id !== null))];
}

/**
 * The first filed period that one of the hits falls in, or null. A hit counts for an agency
 * only in the agency's reporting basis (accrual invoice tax does not touch a cash-basis
 * agency's period, and the reverse).
 */
export function findFiledPeriod(
  hits: TaxHit[],
  ctx: PeriodLockContext,
): FiledPeriodHit | null {
  for (const hit of hits) {
    const date = ymd(hit.date);
    for (const agencyId of agenciesOfRate(hit.taxRateId, ctx)) {
      const basis = ctx.agencyBasis[agencyId] || 'accrual';
      if (hit.basis && hit.basis !== basis) continue;
      const filing = ctx.filings.find(
        (f) =>
          f.agencyId === agencyId &&
          ymd(f.periodStart) <= date &&
          date <= ymd(f.periodEnd),
      );
      if (filing) {
        return {
          agencyId,
          periodStart: ymd(filing.periodStart),
          periodEnd: ymd(filing.periodEnd),
          date,
          taxRateId: hit.taxRateId,
        };
      }
    }
  }
  return null;
}

/**
 * A DTO date as the engine stores it: `formatDateFields` turns the invoice/payment date
 * into `moment(value).format('YYYY-MM-DD')`, and the GL rows take that stored date. Using
 * the same parse here means a non-padded date or an ISO datetime with an offset resolves to
 * the same day the GL row will carry. Unparseable input is a 400.
 */
export function engineDate(value: unknown): string {
  const m = moment(value as any);
  if (value === null || value === undefined || value === '' || !m.isValid()) {
    throw taxError(SalesTaxError.SALES_TAX_DATE_INVALID, { date: value });
  }
  return m.format('YYYY-MM-DD');
}

/** Rates on a DTO's entries, as hits on one date and basis. */
export function dtoHits(
  entries: Array<{ taxRateId?: number | null }> | undefined,
  date: unknown,
  basis: TaxHit['basis'],
): TaxHit[] {
  if (!date) return [];
  const ids = new Set<number>();
  for (const e of entries || []) {
    if (e?.taxRateId) ids.add(Number(e.taxRateId));
  }
  if (!ids.size) return [];
  const day = engineDate(date);
  return [...ids].map((taxRateId) => ({ taxRateId, date: day, basis }));
}

/** A DTO line's tax fields: a rate id or a tax code (`tax_code`). */
export interface DtoTaxEntry {
  taxRateId?: number | null;
  taxCode?: string | null;
}

/**
 * Resolves `taxCode` to `taxRateId` the way the engine's DTO transformer does
 * (`assocTaxRateIdFromCodeToEntries` runs after the rate-id step, so a code wins).
 * An unknown code resolves to no rate; the engine's validator rejects it anyway.
 */
export function withCodeRates<T extends DtoTaxEntry>(
  entries: T[] | undefined,
  codeRates: Record<string, number>,
): T[] {
  return (entries || []).map((e) =>
    e?.taxCode ? { ...e, taxRateId: codeRates[e.taxCode] ?? null } : e,
  );
}

/**
 * Evenbooks C2: blocks changes to sales transactions whose tax falls in a filed sales tax
 * period ("tax return lock"). The subscriber collects where the tax was (the GL rows already
 * posted) and where it will be (the DTO), and this service rejects either if a filed period
 * of the affected agency covers it.
 */
@Injectable()
export class SalesTaxPeriodLock {
  constructor(
    @Inject(ObTaxAgency.name)
    private readonly agencyModel: TenantModelProxy<typeof ObTaxAgency>,
    @Inject(ObTaxRateAgency.name)
    private readonly rateAgencyModel: TenantModelProxy<typeof ObTaxRateAgency>,
    @Inject(ObTaxRateComponent.name)
    private readonly componentModel: TenantModelProxy<
      typeof ObTaxRateComponent
    >,
    @Inject(ObTaxFiling.name)
    private readonly filingModel: TenantModelProxy<typeof ObTaxFiling>,
    @Inject(Account.name)
    private readonly accountModel: TenantModelProxy<typeof Account>,
    @Inject(AccountTransaction.name)
    private readonly transactionModel: TenantModelProxy<
      typeof AccountTransaction
    >,
    @Inject(ItemEntry.name)
    private readonly itemEntryModel: TenantModelProxy<typeof ItemEntry>,
    @Inject(PaymentReceivedEntry.name)
    private readonly paymentEntryModel: TenantModelProxy<
      typeof PaymentReceivedEntry
    >,
    @Inject(PaymentReceived.name)
    private readonly paymentModel: TenantModelProxy<typeof PaymentReceived>,
    @Inject(TaxRateModel.name)
    private readonly taxRateModel: TenantModelProxy<typeof TaxRateModel>,
    @Inject(RefundCreditNote.name)
    private readonly refundModel: TenantModelProxy<typeof RefundCreditNote>,
  ) {}

  /**
   * Throws SALES_TAX_PERIOD_FILED when any hit falls in a filed period.
   *
   * Serializes with filing: it takes FOR SHARE on the affected agency rows (filing holds
   * FOR UPDATE on its agency row for its whole transaction), then reads the filings with a
   * locking read too, so it sees a filing committed while it waited rather than this
   * transaction's older snapshot.
   */
  public async assertOpen(hits: TaxHit[], trx?: Knex.Transaction) {
    if (!hits.length) return;
    const [maps, comps] = await Promise.all([
      this.rateAgencyModel().query(trx),
      this.componentModel().query(trx),
    ]);
    const components: Record<number, RateComponent[]> = {};
    for (const c of comps) {
      (components[c.combinedTaxRateId] ||= []).push({
        taxRateId: c.componentTaxRateId,
        rate: Number(c.rate),
      });
    }
    const rateAgency: Record<number, number> = Object.fromEntries(
      maps.map((m) => [m.taxRateId, m.agencyId]),
    );
    const agencyIds = [
      ...new Set(
        hits.flatMap((h) =>
          agenciesOfRate(h.taxRateId, { rateAgency, components }),
        ),
      ),
    ].sort((a, b) => a - b);
    if (!agencyIds.length) return;
    const agencies = await this.agencyModel()
      .query(trx)
      .whereIn('id', agencyIds)
      .select('id', 'reporting_method')
      .forShare();
    const filings = await this.filingModel()
      .query(trx)
      .modify('active')
      .whereIn('agency_id', agencyIds)
      .select('agency_id', 'period_start', 'period_end')
      .forShare();
    if (!filings.length) return;
    const hit = findFiledPeriod(hits, {
      rateAgency,
      components,
      agencyBasis: Object.fromEntries(
        agencies.map((a) => [a.id, a.reportingMethod]),
      ),
      filings: filings.map((f) => ({
        agencyId: f.agencyId,
        periodStart: ymd(f.periodStart),
        periodEnd: ymd(f.periodEnd),
      })),
    });
    if (hit) {
      throw taxError(SalesTaxError.SALES_TAX_PERIOD_FILED, {
        agency_id: hit.agencyId,
        period_start: hit.periodStart,
        period_end: hit.periodEnd,
        date: hit.date,
        tax_rate_id: hit.taxRateId,
      });
    }
  }

  /** Tax rows already posted to Sales Tax Payable by the given documents. */
  public async postedHits(
    referenceType: string,
    referenceIds: number[],
    trx?: Knex.Transaction,
  ): Promise<TaxHit[]> {
    if (!referenceIds.length) return [];
    const taxAccounts = this.accountModel()
      .query(trx)
      .where('account_type', ACCOUNT_TYPE.TAX_PAYABLE)
      .select('id');
    const rows = await this.transactionModel()
      .query(trx)
      .where('reference_type', referenceType)
      .whereIn('reference_id', referenceIds)
      .whereNotNull('tax_rate_id')
      .whereIn('account_id', taxAccounts)
      .distinct('tax_rate_id', 'date', 'basis');
    return (rows as any[]).map((r) => ({
      taxRateId: Number(r.taxRateId),
      date: ymd(r.date),
      basis: r.basis ?? null,
    }));
  }

  /** An invoice's posted tax: its accrual rows plus the cash rows of payments against it. */
  public async invoicePostedHits(invoiceId: number, trx?: Knex.Transaction) {
    const paymentIds = await this.paymentIdsOfInvoice(invoiceId, trx);
    return [
      ...(await this.postedHits(SALE_INVOICE_REFERENCE, [invoiceId], trx)),
      ...(await this.postedHits(PAYMENT_RECEIVED_REFERENCE, paymentIds, trx)),
    ];
  }

  public async paymentIdsOfInvoice(invoiceId: number, trx?: Knex.Transaction) {
    const rows = await this.paymentEntryModel()
      .query(trx)
      .where('invoice_id', invoiceId)
      .distinct('payment_receive_id');
    return (rows as any[]).map((r) => Number(r.paymentReceiveId));
  }

  /** DTO lines with `taxCode` resolved to `taxRateId`, as the engine will save them. */
  public async resolveEntryRates<T extends DtoTaxEntry>(
    entries: T[] | undefined,
    trx?: Knex.Transaction,
  ): Promise<T[]> {
    const codes = [
      ...new Set(
        (entries || []).map((e) => e?.taxCode).filter((c): c is string => !!c),
      ),
    ];
    if (!codes.length) return entries || [];
    const rows = await this.taxRateModel()
      .query(trx)
      .whereIn('code', codes)
      .select('id', 'code');
    return withCodeRates(
      entries,
      Object.fromEntries((rows as any[]).map((r) => [r.code, Number(r.id)])),
    );
  }

  /** The dates of the payments received applied to an invoice (its cash-basis tax dates). */
  public async invoicePaymentDates(invoiceId: number, trx?: Knex.Transaction) {
    const ids = await this.paymentIdsOfInvoice(invoiceId, trx);
    if (!ids.length) return [];
    const rows = await this.paymentModel()
      .query(trx)
      .whereIn('id', ids)
      .select('payment_date');
    return [...new Set((rows as any[]).map((r) => ymd(r.paymentDate)))];
  }

  /** The live refunds of a credit note: their cash rows mirror its lines. */
  public async creditNoteRefunds(creditNoteId: number, trx?: Knex.Transaction) {
    const rows = await this.refundModel()
      .query(trx)
      .where('credit_note_id', creditNoteId)
      .where('amount', '>', 0)
      .select('id', 'date');
    return (rows as any[]).map((r) => ({
      id: Number(r.id),
      date: ymd(r.date),
    }));
  }

  /** The tax rates on the given invoices' lines. */
  public async invoiceRateIds(invoiceIds: number[], trx?: Knex.Transaction) {
    return this.entryRateIds(SALE_INVOICE_REFERENCE, invoiceIds, trx);
  }

  /** The tax rates on the saved lines of the given documents (Evenbooks P4a). */
  public async entryRateIds(
    referenceType: string,
    referenceIds: number[],
    trx?: Knex.Transaction,
  ) {
    if (!referenceIds.length) return [];
    const rows = await this.itemEntryModel()
      .query(trx)
      .where('reference_type', referenceType)
      .whereIn('reference_id', referenceIds)
      .whereNotNull('tax_rate_id')
      .distinct('tax_rate_id');
    return (rows as any[]).map((r) => Number(r.taxRateId));
  }
}
