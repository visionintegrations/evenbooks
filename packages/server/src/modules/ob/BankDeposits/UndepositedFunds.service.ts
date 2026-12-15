import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';
import { Knex } from 'knex';
import * as moment from 'moment';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { Account } from '@/modules/Accounts/models/Account.model';
import { AccountTransaction } from '@/modules/Accounts/models/AccountTransaction.model';
import { PaymentReceived } from '@/modules/PaymentReceived/models/PaymentReceived';
import { SaleReceipt } from '@/modules/SaleReceipts/models/SaleReceipt';
import { ObBankDepositLine } from './models/ObBankDepositLine.model';
import { fromMilli, toMilli } from './BankDeposits.utils';
import { listUndepositedSources } from './UndepositedSources';
import { refundDocumentTotals } from './RefundedPayments';
import { ITEM_REFERENCE_TYPE, itemHomeMilli } from './BankDeposits.fx';

export const UNDEPOSITED_FUNDS_SLUG = 'undeposited-funds';

export interface UndepositedItem {
  /** `payment_received`, `sale_receipt`, or a registered source type (B1 `customer_deposit`). */
  type: string;
  id: number;
  date: string;
  number: string | null;
  referenceNo: string | null;
  customerId: number;
  customerName: string | null;
  currencyCode: string;
  /** Base-currency amount held in Undeposited Funds. */
  amount: number;
}

/** Evenbooks A5: the Undeposited Funds account and the payments waiting in it. */
@Injectable()
export class UndepositedFundsService {
  constructor(
    private readonly tenancyContext: TenancyContext,

    @Inject(Account.name)
    private readonly accountModel: TenantModelProxy<typeof Account>,

    @Inject(AccountTransaction.name)
    private readonly accountTransactionModel: TenantModelProxy<
      typeof AccountTransaction
    >,

    @Inject(PaymentReceived.name)
    private readonly paymentModel: TenantModelProxy<typeof PaymentReceived>,

    @Inject(SaleReceipt.name)
    private readonly receiptModel: TenantModelProxy<typeof SaleReceipt>,

    @Inject(ObBankDepositLine.name)
    private readonly lineModel: TenantModelProxy<typeof ObBankDepositLine>,
  ) {}

  /** The Undeposited Funds account, or null. Read-only. */
  public async findAccount(trx?: Knex.Transaction): Promise<Account | null> {
    const found = await this.accountModel()
      .query(trx)
      .findOne('slug', UNDEPOSITED_FUNDS_SLUG);
    return found || null;
  }

  /** The account or 404 (read path). */
  public async getAccount(): Promise<Account> {
    const found = await this.findAccount();
    if (!found) {
      throw new ServiceError(
        'UNDEPOSITED_FUNDS_ACCOUNT_NOT_FOUND',
        'The Undeposited Funds account was not found.',
        null,
        HttpStatus.NOT_FOUND,
      );
    }
    return found;
  }

  /**
   * Write paths only: finds the account or creates it as the seed does. The seed (new orgs)
   * and the A5 migration (existing orgs) normally guarantee it exists; this is a fallback.
   */
  public async ensureAccount(trx: Knex.Transaction): Promise<Account> {
    const found = await this.findAccount(trx);
    if (found) return found;

    const meta = await this.tenancyContext.getTenantMetadata();
    const codeTaken = await this.accountModel()
      .query(trx)
      .findOne('code', '10003');
    return this.accountModel()
      .query(trx)
      .insertAndFetch({
        name: 'Undeposited Funds',
        slug: UNDEPOSITED_FUNDS_SLUG,
        accountType: 'cash',
        code: codeTaken ? null : '10003',
        description: '',
        active: true,
        index: 1,
        predefined: true,
        currencyCode: meta?.baseCurrency,
      } as any);
  }

  /** Source ids already held by a live deposit, per type. */
  private async depositedIds(trx?: Knex.Transaction) {
    const rows = await this.lineModel()
      .query(trx)
      .whereNotNull('active_source_key')
      .select('type', 'source_id');
    const ids: Record<string, Set<number>> = {
      payment_received: new Set<number>(),
      sale_receipt: new Set<number>(),
    };
    rows.forEach((r) => {
      if (!ids[r.type]) ids[r.type] = new Set<number>();
      ids[r.type].add(r.sourceId);
    });
    return ids;
  }

  /** Payments received and closed sales receipts in Undeposited Funds and not in a live deposit. */
  public async getItems(trx?: Knex.Transaction): Promise<UndepositedItem[]> {
    const account = await this.findAccount(trx);
    if (!account) return [];
    const deposited = await this.depositedIds(trx);

    const payments = await this.paymentModel()
      .query(trx)
      .where('deposit_account_id', account.id)
      .withGraphFetched('customer');
    const receipts = await this.receiptModel()
      .query(trx)
      .where('deposit_account_id', account.id)
      .whereNotNull('closed_at')
      .withGraphFetched('[customer, entries]');
    // M7d: an online payment partly refunded out of Undeposited Funds waits there net of the refunds.
    const refunded = payments.length
      ? await refundDocumentTotals(
          trx ?? this.paymentModel().knex(),
          payments.map((p) => p.id),
          account.id,
        )
      : new Map<number, { amount: number; credit: number }>();

    // M8-FX: each item at the home amount its own posting put in the account.
    const posted = await this.postedHome(
      account.id,
      [
        ...payments.map((p) => [ITEM_REFERENCE_TYPE.payment_received, p.id]),
        ...receipts.map((r) => [ITEM_REFERENCE_TYPE.sale_receipt, r.id]),
      ] as Array<[string, number]>,
      trx,
    );
    const home = (
      type: string,
      doc: { id: number; amount: unknown; exchangeRate?: unknown },
      localAmount: unknown,
    ) =>
      itemHomeMilli(posted.get(`${type}:${doc.id}`) ?? null, {
        amount: doc.amount,
        exchangeRate: doc.exchangeRate,
        localAmount,
      });

    const items: UndepositedItem[] = [
      ...payments
        .filter((p) => !deposited.payment_received.has(p.id))
        .map((p) => ({
          type: 'payment_received' as const,
          id: p.id,
          date: moment(p.paymentDate).format('YYYY-MM-DD'),
          number: p.paymentReceiveNo || null,
          referenceNo: p.referenceNo || null,
          customerId: p.customerId,
          customerName: (p as any).customer?.displayName || null,
          currencyCode: p.currencyCode,
          amount: fromMilli(
            home(ITEM_REFERENCE_TYPE.payment_received, p, p.localAmount) -
              (refunded.get(p.id)?.amount ?? 0),
          ),
        })),
      ...receipts
        .filter((r) => !deposited.sale_receipt.has(r.id))
        .map((r) => ({
          type: 'sale_receipt' as const,
          id: r.id,
          date: moment(r.receiptDate).format('YYYY-MM-DD'),
          number: r.receiptNumber || null,
          referenceNo: r.referenceNo || null,
          customerId: r.customerId,
          customerName: (r as any).customer?.displayName || null,
          currencyCode: r.currencyCode,
          amount: fromMilli(
            home(
              ITEM_REFERENCE_TYPE.sale_receipt,
              { id: r.id, amount: r.total, exchangeRate: r.exchangeRate },
              r.totalLocal,
            ),
          ),
        })),
    ];
    for (const source of listUndepositedSources()) {
      const held = deposited[source.type] || new Set<number>();
      const rows = await source.list(account.id, trx);
      rows
        .filter((row) => !held.has(row.id))
        .forEach(({ description: _d, ...row }) =>
          items.push({ ...row, type: source.type }),
        );
    }
    return items
      .filter((i) => toMilli(i.amount) !== 0)
      .sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  }

  /** Home milli-units each payment/receipt posted to the account (accrual view), keyed `type:id`. */
  private async postedHome(
    accountId: number,
    docs: Array<[string, number]>,
    trx?: Knex.Transaction,
  ): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (!docs.length) return out;
    const rows = await this.accountTransactionModel()
      .query(trx)
      .where('account_id', accountId)
      .whereIn('reference_type', [...new Set(docs.map(([t]) => t))])
      .whereIn('reference_id', [...new Set(docs.map(([, id]) => id))])
      .where((q) => q.whereNull('basis').orWhere('basis', 'accrual'))
      .select('reference_type', 'reference_id', 'debit', 'credit');
    for (const r of rows as any[]) {
      const key = `${r.referenceType}:${r.referenceId}`;
      out.set(key, (out.get(key) ?? 0) + toMilli(r.debit) - toMilli(r.credit));
    }
    return out;
  }

  /** Undeposited Funds ledger balance (accrual basis) vs. the sum of undeposited items. */
  public async getReconciliation() {
    const account = await this.findAccount();
    if (!account) {
      return {
        accountId: null,
        ledgerBalance: 0,
        itemsTotal: 0,
        itemsCount: 0,
        difference: 0,
      };
    }
    const rows = await this.accountTransactionModel()
      .query()
      .where('account_id', account.id)
      .where((q) => q.whereNull('basis').orWhere('basis', 'accrual'))
      .select('debit', 'credit');
    const ledger = rows.reduce(
      (a, r: any) => a + toMilli(r.debit) - toMilli(r.credit),
      0,
    );
    const items = await this.getItems();
    const itemsTotal = items.reduce((a, i) => a + toMilli(i.amount), 0);
    return {
      accountId: account.id,
      ledgerBalance: fromMilli(ledger),
      itemsTotal: fromMilli(itemsTotal),
      itemsCount: items.length,
      difference: fromMilli(ledger - itemsTotal),
    };
  }
}
