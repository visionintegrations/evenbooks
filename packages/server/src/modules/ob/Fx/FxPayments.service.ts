import { Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { SaleInvoice } from '@/modules/SaleInvoices/models/SaleInvoice';
import { Bill } from '@/modules/Bills/models/Bill';
import { Contact } from '@/modules/Contacts/models/Contact';
import { ExchangeRateResolver } from './ExchangeRateResolver.service';
import { FxRequestCheckService } from './FxRequestCheck.service';
import { findGainLossAccount } from './fx-gain-loss-account';
import {
  attachOtherDocPayments,
  FX_SETTLEMENT_SOURCES,
} from './fx-other-payments';
import { DOCUMENT_ROUTES, readField } from './fx-routes';
import {
  FxPaymentKind,
  gainLossObject,
  GainLossObject,
  openDocumentRow,
  postedGainLoss,
  previewGainLoss,
} from './fx-payment-gain-loss';
import { fxError } from './fx.errors';
import { toIsoDate } from './fx-dates';

const REFERENCE_TYPE: Record<FxPaymentKind, string> = {
  receive: 'PaymentReceive',
  pay: 'BillPayment',
};
const ROUTE: Record<FxPaymentKind, string> = {
  receive: 'payments-received',
  pay: 'bill-payments',
};

/**
 * Evenbooks M8-FX slice 3: what receive payment / pay bills need for foreign
 * currencies: open documents of a contact in one currency, a gain/loss
 * preview (no writes) and the posted gain/loss of a saved payment.
 */
@Injectable()
export class FxPaymentsService {
  constructor(
    private readonly resolver: ExchangeRateResolver,
    private readonly requestCheck: FxRequestCheckService,
    @Inject(SaleInvoice.name)
    private readonly invoiceModel: TenantModelProxy<typeof SaleInvoice>,
    @Inject(Bill.name)
    private readonly billModel: TenantModelProxy<typeof Bill>,
    @Inject(Contact.name)
    private readonly contactModel: TenantModelProxy<typeof Contact>,
    @Inject(TENANCY_DB_CONNECTION)
    private readonly tenantKnex: () => Knex,
  ) {}

  /** Posted realized gain/loss of a saved payment (accrual view), null when none. */
  async postedFor(
    kind: FxPaymentKind,
    paymentId: number,
  ): Promise<GainLossObject | null> {
    const knex = this.tenantKnex();
    const account = await findGainLossAccount(knex);
    if (!account?.id) return null;
    const rows = await knex('accounts_transactions')
      .where('account_id', account.id)
      .where('reference_type', REFERENCE_TYPE[kind])
      .where('reference_id', paymentId)
      .where((q) => q.whereNull('basis').orWhereNot('basis', 'cash'))
      .select('debit', 'credit');
    return postedGainLoss(rows, await this.resolver.baseCurrency());
  }

  /**
   * Gain/loss the payment would post, without writing. Takes the create
   * body (same checks and rate default as the save); `paymentId` excludes the
   * payment being edited from the other payments on its documents.
   */
  async preview(
    kind: FxPaymentKind,
    body: any,
    paymentId?: number | null,
  ): Promise<{
    exchange_rate: number;
    currency_code: string | null;
    realized_gain_loss: GainLossObject | null;
  }> {
    const input = { ...(body ?? {}) };
    if (Array.isArray(input.entries)) {
      input.entries = input.entries.map((e: any) => ({ ...e }));
    }
    const rule = DOCUMENT_ROUTES[ROUTE[kind]];
    // Same rate resolution as the save: an edit (PUT .../:id) without a rate
    // keeps the payment's stored rate.
    const editing = paymentId && paymentId > 0 ? paymentId : null;
    await this.requestCheck.apply(
      { kind: 'document', ...rule },
      input,
      editing ? { id: String(editing) } : undefined,
    );
    const source = FX_SETTLEMENT_SOURCES[kind];
    const contactId = Number(readField(input, rule.contactKey));
    const contact = Number.isInteger(contactId)
      ? await this.contactModel()
          .query()
          .findById(contactId)
          .select('id', 'currencyCode')
      : null;
    if (!contact) {
      throw fxError(
        'CURRENCY_MISMATCH',
        'Choose the customer or vendor of the payment.',
        { field: kind === 'receive' ? 'customer_id' : 'vendor_id' },
      );
    }
    const base = await this.resolver.baseCurrency();
    const rate = Number(readField(input, 'exchangeRate')) || 1;
    const rawEntries: any[] = Array.isArray(readField(input, 'entries'))
      ? (readField(input, 'entries') as any[])
      : [];
    const entries = rawEntries
      .map((e) => ({
        [source.docId]: Number(readField(e, source.docId)),
        paymentAmount: Number(readField(e, 'paymentAmount')) || 0,
      }))
      .filter((e) => Number.isInteger(e[source.docId]) && e[source.docId] > 0);
    const docIds = [...new Set(entries.map((e) => e[source.docId]))];
    const docs: any[] = docIds.length
      ? kind === 'receive'
        ? await this.invoiceModel().query().whereIn('id', docIds)
        : await this.billModel().query().whereIn('id', docIds)
      : [];
    const byId = new Map<number, any>(
      docs.map((d: any) => [d.id, d] as [number, any]),
    );
    const withDocs = entries.map((e) => ({
      ...e,
      [source.doc]: {
        total: byId.get(e[source.docId])?.total ?? 0,
        exchangeRate: Number(byId.get(e[source.docId])?.exchangeRate) || 1,
      },
    }));
    const payment = {
      id: paymentId && paymentId > 0 ? paymentId : 0,
      exchangeRate: rate,
      paymentDate: readField(input, 'paymentDate'),
      entries: withDocs as any[],
    };
    await attachOtherDocPayments(this.tenantKnex(), kind, payment);
    const cents = previewGainLoss(kind, {
      amount: readField(input, 'amount') as any,
      exchangeRate: rate,
      entries: payment.entries.map((e: any) => ({
        paymentAmount: e.paymentAmount,
        doc: { total: e[source.doc].total, rate: e[source.doc].exchangeRate },
        otherPaidAmounts: e.obOtherPaidAmounts,
        otherCredits: e.obOtherCredits,
      })),
    });
    return {
      exchange_rate: rate,
      currency_code: contact.currencyCode || base,
      realized_gain_loss: gainLossObject(cents, base),
    };
  }

  /** Open (due) invoices of a customer / bills of a vendor, optionally one currency. */
  async openDocuments(
    kind: FxPaymentKind,
    contactId?: number | null,
    currencyCode?: string | null,
  ) {
    const ccy = currencyCode ? String(currencyCode).toUpperCase() : null;
    const base = await this.resolver.baseCurrency();
    const docs: any[] =
      kind === 'receive'
        ? await this.invoiceModel()
            .query()
            .onBuild((q) => {
              q.modify('dueInvoices');
              q.modify('delivered');
              if (contactId) q.where('customer_id', contactId);
              if (ccy) currencyFilter(q, ccy, base);
              q.orderBy('invoice_date', 'asc').orderBy('id', 'asc');
            })
        : await this.billModel()
            .query()
            .onBuild((q) => {
              q.modify('dueBills');
              q.modify('published');
              if (contactId) q.where('vendor_id', contactId);
              if (ccy) currencyFilter(q, ccy, base);
              q.orderBy('bill_date', 'asc').orderBy('id', 'asc');
            });
    return docs.map((d) =>
      openDocumentRow({
        id: d.id,
        number: kind === 'receive' ? d.invoiceNo : d.billNumber,
        date: toIsoDate(kind === 'receive' ? d.invoiceDate : d.billDate),
        due_date: toIsoDate(d.dueDate),
        total: d.total,
        due_amount: d.dueAmount,
        currency_code: d.currencyCode || base,
        exchange_rate: d.exchangeRate ?? 1,
      }),
    );
  }
}

/** Rows in `ccy`; rows without a currency count as home. */
const currencyFilter = (q: any, ccy: string, base: string | null) => {
  if (ccy === base) {
    q.where((b: any) =>
      b.where('currency_code', ccy).orWhereNull('currency_code'),
    );
  } else {
    q.where('currency_code', ccy);
  }
};
