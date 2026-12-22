import { Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import * as moment from 'moment';
import { ClsService } from 'nestjs-cls';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { UnitOfWork } from '@/modules/Tenancy/TenancyDB/UnitOfWork.service';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { Account } from '@/modules/Accounts/models/Account.model';
import { ACCOUNT_TYPE } from '@/constants/accounts';
import { PaymentReceived } from '@/modules/PaymentReceived/models/PaymentReceived';
import { SaleReceipt } from '@/modules/SaleReceipts/models/SaleReceipt';
import { LedgerStorageService } from '@/modules/Ledger/LedgerStorage.service';
import { Ledger } from '@/modules/Ledger/Ledger';
import { Contact } from '@/modules/Contacts/models/Contact';
import { AccountTransaction } from '@/modules/Accounts/models/AccountTransaction.model';
import { TransactionsLockingGuard } from '@/modules/TransactionsLocking/guards/TransactionsLockingGuard';
import { TransactionsLockingGroup } from '@/modules/TransactionsLocking/types/TransactionsLocking.types';
import { ObBankDeposit } from './models/ObBankDeposit.model';
import {
  DepositLineType,
  ObBankDepositLine,
} from './models/ObBankDepositLine.model';
import { UndepositedFundsService } from './UndepositedFunds.service';
import { getUndepositedSource } from './UndepositedSources';
import { refundDocumentTotals } from './RefundedPayments';
import {
  BANK_DEPOSIT_REFERENCE,
  BANK_DEPOSIT_GUARD_CODES,
  BankDepositError,
  buildBankDepositEntries,
  computeDepositTotals,
  depositError,
  fromMilli,
  reverseStoredRows,
  isAfterDay,
  isBalanced,
  sourceKey,
  toMilli,
  validateLineContacts,
  ymd,
} from './BankDeposits.utils';
import {
  CreateBankDepositDto,
  GetBankDepositsQueryDto,
  VoidBankDepositDto,
} from './dtos/BankDeposit.dto';
import { ExchangeRateResolver } from '@/modules/ob/Fx/ExchangeRateResolver.service';
import { fxError } from '@/modules/ob/Fx/fx.errors';
import { normalizeRateInput } from '@/modules/ob/Fx/fx-money';
import {
  assertDepositAccountCurrencies,
  assertDepositItemCurrency,
  ITEM_REFERENCE_TYPE,
  itemHomeMilli,
  postedAccountHome,
} from './BankDeposits.fx';
import { assertLedgerRowsUnlocked } from '@/modules/ob/Void/ledgerGuards';
import { ReconciliationLinksService } from '@/modules/ob/BankFeed/ReconciliationLinks.service';

const isDuplicateKey = (e: any) =>
  (e?.nativeError?.code || e?.code) === 'ER_DUP_ENTRY';

/** Evenbooks A5: bank deposits (create, read, void, delete). */
@Injectable()
export class BankDepositsService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly cls: ClsService,
    private readonly tenancyContext: TenancyContext,
    private readonly ledgerStorage: LedgerStorageService,
    private readonly lockingGuard: TransactionsLockingGuard,
    private readonly undepositedFunds: UndepositedFundsService,
    private readonly rates: ExchangeRateResolver,

    @Inject(ObBankDeposit.name)
    private readonly depositModel: TenantModelProxy<typeof ObBankDeposit>,

    @Inject(ObBankDepositLine.name)
    private readonly lineModel: TenantModelProxy<typeof ObBankDepositLine>,

    @Inject(Account.name)
    private readonly accountModel: TenantModelProxy<typeof Account>,

    @Inject(PaymentReceived.name)
    private readonly paymentModel: TenantModelProxy<typeof PaymentReceived>,

    @Inject(SaleReceipt.name)
    private readonly receiptModel: TenantModelProxy<typeof SaleReceipt>,

    @Inject(Contact.name)
    private readonly contactModel: TenantModelProxy<typeof Contact>,

    @Inject(AccountTransaction.name)
    private readonly transactionModel: TenantModelProxy<
      typeof AccountTransaction
    >,
    private readonly reconciliationLinks: ReconciliationLinksService,
  ) {}

  public async getDeposits(query: GetBankDepositsQueryDto = {}) {
    const page = query.page || 1;
    const pageSize = query.pageSize || 50;
    const { results, total } = await this.depositModel()
      .query()
      .whereNull('deleted_at')
      .onBuild((q) => {
        if (query.includeVoided === false) q.whereNull('voided_at');
      })
      .withGraphFetched('lines(orderByIndex)')
      .modifiers({ orderByIndex: (q) => q.orderBy('index') })
      .orderBy([
        { column: 'deposit_date', order: 'desc' },
        { column: 'id', order: 'desc' },
      ])
      .page(page - 1, pageSize);
    return { deposits: results, pagination: { page, pageSize, total } };
  }

  public async getDeposit(id: number, trx?: Knex.Transaction) {
    const deposit = await this.depositModel()
      .query(trx)
      .findById(id)
      .whereNull('deleted_at')
      .withGraphFetched('lines(orderByIndex)')
      .modifiers({ orderByIndex: (q) => q.orderBy('index') });
    if (!deposit) throw depositError(BankDepositError.BANK_DEPOSIT_NOT_FOUND);
    return deposit;
  }

  public async createDeposit(dto: CreateBankDepositDto) {
    try {
      return await this.uow.withTransaction((trx) =>
        this.createInTransaction(dto, trx),
      );
    } catch (e) {
      // Two requests raced for the same payment: the unique active_source_key wins.
      if (isDuplicateKey(e)) {
        throw depositError(BankDepositError.UNDEPOSITED_ITEM_ALREADY_DEPOSITED);
      }
      throw e;
    }
  }

  private async createInTransaction(
    dto: CreateBankDepositDto,
    trx: Knex.Transaction,
  ) {
    const depositDate = moment(dto.depositDate).format('YYYY-MM-DD');
    await this.lockingGuard.transactionsLockingGuard(
      depositDate,
      TransactionsLockingGroup.Financial,
    );
    const meta = await this.tenancyContext.getTenantMetadata();
    const baseCurrency = meta?.baseCurrency;
    const uf = await this.undepositedFunds.ensureAccount(trx);

    // Deposit to: a bank/cash account in the base currency, not Undeposited Funds.
    const depositAccount = await this.accountModel()
      .query(trx)
      .findById(dto.depositAccountId);
    if (
      !depositAccount ||
      !depositAccount.active ||
      depositAccount.id === uf.id ||
      ![ACCOUNT_TYPE.BANK, ACCOUNT_TYPE.CASH].includes(
        depositAccount.accountType,
      )
    ) {
      throw depositError(BankDepositError.DEPOSIT_ACCOUNT_INVALID);
    }
    // M8-FX slice 3: a foreign deposit account sets the deposit currency and rate.
    const home = baseCurrency || depositAccount.currencyCode;
    const depositCurrency = depositAccount.currencyCode || home;
    const foreign = !!home && depositCurrency !== home;
    let rate: string | null = null;
    if (foreign) {
      const given = dto.exchangeRate;
      if (given !== undefined && given !== null && given !== '') {
        rate = normalizeRateInput(given);
        if (!rate) {
          throw fxError(
            'INVALID_EXCHANGE_RATE',
            'The exchange rate must be greater than 0 with at most 9 decimals.',
          );
        }
      } else {
        rate = await this.rates.resolve(depositCurrency, depositDate, trx);
      }
    }

    const items = await this.loadItems(dto.items || [], uf.id, trx, {
      depositCurrency,
      home,
    });
    const early = items.find((i) => isAfterDay(i.date, depositDate));
    if (early) {
      throw depositError(BankDepositError.DEPOSIT_DATE_BEFORE_ITEM, {
        type: early.type,
        id: early.id,
        date: early.date,
      });
    }

    // Extra lines and cash back: any active account except UF, the deposit account, A/R, A/P.
    const lines = dto.lines || [];
    const cashBackAmount = toMilli(dto.cashBackAmount);
    const accountIds = [
      ...lines.map((l) => l.accountId),
      ...(cashBackAmount > 0 || dto.cashBackAccountId
        ? [dto.cashBackAccountId]
        : []),
    ];
    const accounts = await this.loadOtherAccounts(
      accountIds,
      [uf.id, depositAccount.id],
      trx,
    );
    if (cashBackAmount > 0 && !dto.cashBackAccountId) {
      throw depositError(BankDepositError.CASH_BACK_INVALID);
    }
    if (home) {
      assertDepositAccountCurrencies(
        accounts,
        lines.map((l) => l.accountId),
        cashBackAmount > 0 || dto.cashBackAccountId
          ? [dto.cashBackAccountId]
          : [],
        depositCurrency,
        home,
      );
    }
    await this.validateLineContacts(lines, trx);
    const totals = computeDepositTotals({
      items,
      lines,
      cashBackAmount: dto.cashBackAmount,
    });

    const lineRows = [
      ...items.map((item) => ({
        type: item.type,
        sourceId: item.id,
        activeSourceKey: sourceKey(item.type, item.id),
        accountId: uf.id,
        receivedFromId: item.customerId,
        description: item.description,
        referenceNo: item.referenceNo,
        amount: item.amount,
      })),
      ...lines.map((l) => ({
        type: 'other' as DepositLineType,
        sourceId: null,
        activeSourceKey: null,
        accountId: l.accountId,
        receivedFromId: l.receivedFromId ?? null,
        description: l.description ?? null,
        paymentMethod: l.paymentMethod ?? null,
        referenceNo: l.referenceNo ?? null,
        amount: fromMilli(toMilli(l.amount)),
      })),
    ].map((row, i) => ({ ...row, index: i + 1 }));

    const deposit = await this.depositModel()
      .query(trx)
      .insertGraphAndFetch({
        depositAccountId: depositAccount.id,
        depositDate,
        referenceNo: dto.referenceNo ?? null,
        memo: dto.memo ?? null,
        cashBackAccountId: cashBackAmount > 0 ? dto.cashBackAccountId : null,
        cashBackAmount: fromMilli(cashBackAmount),
        cashBackMemo: dto.cashBackMemo ?? null,
        total: totals.total,
        currencyCode: depositCurrency,
        branchId: dto.branchId ?? null,
        userId: this.cls.get('userId') ?? null,
        lines: lineRows,
      } as any);

    const normals = Object.fromEntries(
      [depositAccount, uf, ...accounts].map((a) => [a.id, a.accountNormal]),
    );
    // Items keep their own home value in a foreign deposit (lines 1..n are items).
    const ledgerLines = lineRows.map((row, i) => ({
      ...row,
      homeAmount: foreign && i < items.length ? items[i].homeAmount : null,
    }));
    const entries = buildBankDepositEntries(
      { ...(deposit as any), exchangeRate: rate ?? 1, foreign },
      ledgerLines as any,
      normals,
    );
    await this.ledgerStorage.commit(new Ledger(entries), trx);

    return this.getDeposit(deposit.id, trx);
  }

  /** Locks and validates the selected payments/receipts; amounts are base currency. */
  private async loadItems(
    selected: Array<{ type: DepositLineType; id: number }>,
    ufAccountId: number,
    trx: Knex.Transaction,
    fx: { depositCurrency: string | null; home: string | null } = {
      depositCurrency: null,
      home: null,
    },
  ) {
    // M8-FX: in a foreign deposit an item counts at its foreign amount and
    // leaves Undeposited Funds at its home value (homeAmount).
    const foreignDeposit =
      !!fx.home && !!fx.depositCurrency && fx.depositCurrency !== fx.home;
    const fit = (
      s: { type: DepositLineType; id: number },
      currency: string | null | undefined,
    ) => {
      if (fx.home && fx.depositCurrency) {
        assertDepositItemCurrency(currency, fx.depositCurrency, fx.home, s);
      }
    };
    const keys = selected.map((s) => sourceKey(s.type, s.id));
    if (new Set(keys).size !== keys.length) {
      throw depositError(BankDepositError.UNDEPOSITED_ITEM_DUPLICATE);
    }
    if (keys.length) {
      const live = await this.lineModel()
        .query(trx)
        .whereIn('active_source_key', keys)
        .first();
      if (live) {
        throw depositError(
          BankDepositError.UNDEPOSITED_ITEM_ALREADY_DEPOSITED,
          {
            type: live.type,
            id: live.sourceId,
          },
        );
      }
    }
    const items = [];
    for (const s of selected) {
      if (s.type === 'payment_received') {
        const p = await this.paymentModel()
          .query(trx)
          .findById(s.id)
          .forUpdate();
        if (!p)
          throw depositError(BankDepositError.UNDEPOSITED_ITEM_NOT_FOUND, s);
        if (p.depositAccountId !== ufAccountId) {
          throw depositError(
            BankDepositError.UNDEPOSITED_ITEM_NOT_IN_UNDEPOSITED_FUNDS,
            s,
          );
        }
        // M7d: net of online refunds taken out of Undeposited Funds (what the provider pays out).
        const refunded =
          (await refundDocumentTotals(trx, [p.id], ufAccountId)).get(p.id)
            ?.amount ?? 0;
        // M8-FX: the home amount the payment itself posted to Undeposited Funds.
        const posted = itemHomeMilli(
          await this.postedToAccount(
            'payment_received',
            p.id,
            ufAccountId,
            trx,
          ),
          {
            amount: p.amount,
            exchangeRate: p.exchangeRate,
            localAmount: p.localAmount,
          },
        );
        const net = posted - refunded;
        if (net <= 0) {
          throw depositError(BankDepositError.UNDEPOSITED_ITEM_NOT_FOUND, s);
        }
        fit(s, p.currencyCode);
        if (foreignDeposit && refunded > 0) {
          throw fxError(
            'FOREIGN_CURRENCY_NOT_SUPPORTED',
            'A foreign-currency payment with an online refund cannot be deposited into a foreign-currency account yet.',
            s,
          );
        }
        items.push({
          ...s,
          date: ymd(p.paymentDate),
          customerId: p.customerId,
          referenceNo: p.referenceNo || p.paymentReceiveNo || null,
          description: `Payment ${p.paymentReceiveNo || p.id}`,
          amount: foreignDeposit
            ? fromMilli(toMilli(p.amount))
            : fromMilli(net),
          homeAmount: fromMilli(net),
        });
      } else if (s.type === 'sale_receipt') {
        const r = await this.receiptModel()
          .query(trx)
          .findById(s.id)
          .forUpdate()
          .withGraphFetched('entries');
        if (!r || !r.closedAt) {
          throw depositError(BankDepositError.UNDEPOSITED_ITEM_NOT_FOUND, s);
        }
        if (r.depositAccountId !== ufAccountId) {
          throw depositError(
            BankDepositError.UNDEPOSITED_ITEM_NOT_IN_UNDEPOSITED_FUNDS,
            s,
          );
        }
        fit(s, r.currencyCode);
        const receiptHome = itemHomeMilli(
          await this.postedToAccount('sale_receipt', r.id, ufAccountId, trx),
          {
            amount: r.total,
            exchangeRate: r.exchangeRate,
            localAmount: r.totalLocal,
          },
        );
        items.push({
          ...s,
          date: ymd(r.receiptDate),
          customerId: r.customerId,
          referenceNo: r.referenceNo || r.receiptNumber || null,
          description: `Sales receipt ${r.receiptNumber || r.id}`,
          amount: foreignDeposit
            ? fromMilli(toMilli(r.total))
            : fromMilli(receiptHome),
          homeAmount: fromMilli(receiptHome),
        });
      } else {
        // Registered sources (B1 customer deposits).
        const source = getUndepositedSource(s.type);
        const doc = source ? await source.lock(s.id, trx) : null;
        if (!doc) {
          throw depositError(BankDepositError.UNDEPOSITED_ITEM_NOT_FOUND, s);
        }
        if (doc.depositAccountId !== ufAccountId) {
          throw depositError(
            BankDepositError.UNDEPOSITED_ITEM_NOT_IN_UNDEPOSITED_FUNDS,
            s,
          );
        }
        fit(s, doc.currencyCode);
        if (foreignDeposit) {
          // Registered sources report home amounts only (customer deposits are home-only).
          throw fxError(
            'FOREIGN_CURRENCY_NOT_SUPPORTED',
            `A ${s.type} cannot be deposited into a foreign-currency account yet.`,
            s,
          );
        }
        items.push({
          ...s,
          date: doc.date,
          customerId: doc.customerId,
          referenceNo: doc.referenceNo || doc.number || null,
          description: doc.description || `${s.type} ${doc.number || doc.id}`,
          amount: fromMilli(toMilli(doc.amount)),
          homeAmount: fromMilli(toMilli(doc.amount)),
        });
      }
    }
    if (items.some((i) => toMilli(i.amount) <= 0)) {
      throw depositError(BankDepositError.DEPOSIT_LINE_AMOUNT_INVALID);
    }
    return items;
  }

  /** M8-FX: home milli-units a payment/receipt posted to `accountId` (accrual view), or null if none. */
  private async postedToAccount(
    type: keyof typeof ITEM_REFERENCE_TYPE,
    id: number,
    accountId: number,
    trx: Knex.Transaction,
  ): Promise<number | null> {
    const rows = await this.transactionModel()
      .query(trx)
      .where('reference_type', ITEM_REFERENCE_TYPE[type])
      .where('reference_id', id)
      .where('account_id', accountId)
      .where((q) => q.whereNull('basis').orWhere('basis', 'accrual'))
      .select('debit', 'credit');
    return postedAccountHome(rows);
  }

  private async loadOtherAccounts(
    ids: number[],
    excluded: number[],
    trx: Knex.Transaction,
  ) {
    const unique = [...new Set(ids)];
    if (unique.some((id) => !id)) {
      throw depositError(BankDepositError.DEPOSIT_LINE_ACCOUNT_INVALID);
    }
    const accounts = unique.length
      ? await this.accountModel().query(trx).whereIn('id', unique)
      : [];
    const bad =
      accounts.length !== unique.length ||
      accounts.some(
        (a) =>
          !a.active ||
          excluded.includes(a.id) ||
          [
            ACCOUNT_TYPE.ACCOUNTS_RECEIVABLE,
            ACCOUNT_TYPE.ACCOUNTS_PAYABLE,
          ].includes(a.accountType),
      );
    if (bad) throw depositError(BankDepositError.DEPOSIT_LINE_ACCOUNT_INVALID);
    return accounts;
  }

  /** Received-from ids reach the ledger (contact balance), so each must be a real contact. */
  private async validateLineContacts(
    lines: Array<{ receivedFromId?: number | null }>,
    trx: Knex.Transaction,
  ) {
    const ids = [
      ...new Set(lines.map((l) => l.receivedFromId).filter((id) => id != null)),
    ] as number[];
    const found = ids.length
      ? await this.contactModel().query(trx).whereIn('id', ids).select('id')
      : [];
    validateLineContacts(
      lines.map((l) => l.receivedFromId),
      found.map((c) => c.id),
    );
  }

  public voidDeposit(id: number, dto: VoidBankDepositDto = {}) {
    return this.uow.withTransaction(async (trx) => {
      await this.voidInTransaction(id, dto.reason, trx);
      return this.getDeposit(id, trx);
    });
  }

  /**
   * Void: reversing GL rows on the deposit date (originals kept), payments released back
   * to Undeposited Funds, document kept with status `voided`. Refused while reconciled or
   * matched to a bank transaction; ticks in a reconciliation in progress are removed.
   */
  private async voidInTransaction(
    id: number,
    reason: string | undefined,
    trx: Knex.Transaction,
  ) {
    const deposit = await this.depositModel()
      .query(trx)
      .findById(id)
      .whereNull('deleted_at')
      .forUpdate()
      .withGraphFetched('lines');
    if (!deposit) throw depositError(BankDepositError.BANK_DEPOSIT_NOT_FOUND);
    if (deposit.voidedAt) {
      throw depositError(BankDepositError.BANK_DEPOSIT_ALREADY_VOIDED);
    }
    await this.lockingGuard.transactionsLockingGuard(
      deposit.depositDate as any,
      TransactionsLockingGroup.Financial,
    );
    const reconciliationId =
      await this.reconciliationLinks.findReconciliationId(
        BANK_DEPOSIT_REFERENCE,
        id,
        trx,
      );
    if (reconciliationId) {
      throw depositError(BankDepositError.BANK_DEPOSIT_RECONCILED, {
        reconciliationId,
      });
    }
    // Reverse the rows actually stored (contact included), not a rebuild from the lines:
    // deposits posted before the lines carried a contact have contact-less rows.
    const stored = await this.transactionModel()
      .query(trx)
      .where('referenceType', BANK_DEPOSIT_REFERENCE)
      .where('referenceId', id)
      .forUpdate()
      .withGraphFetched('account');
    // Refuse before anything is released: voiding without reversing would overstate
    // Undeposited Funds.
    if (!stored.length) {
      throw depositError(BankDepositError.DEPOSIT_LEDGER_ROWS_MISSING);
    }
    const reversal = reverseStoredRows(stored as any);
    if (!isBalanced(reversal)) {
      throw depositError(BankDepositError.DEPOSIT_LEDGER_UNBALANCED);
    }
    await assertLedgerRowsUnlocked(
      trx,
      {
        glTypes: [BANK_DEPOSIT_REFERENCE],
        referenceId: id,
        glIds: stored.map((r) => r.id),
      },
      BANK_DEPOSIT_GUARD_CODES,
    );
    await this.reconciliationLinks.untick(
      [BANK_DEPOSIT_REFERENCE],
      id,
      stored,
      trx,
    );
    await this.ledgerStorage.commit(new Ledger(reversal), trx);

    await this.lineModel()
      .query(trx)
      .where('deposit_id', id)
      .patch({ activeSourceKey: null } as any);
    await this.depositModel()
      .query(trx)
      .findById(id)
      .patch({
        voidedAt: moment().format('YYYY-MM-DD HH:mm:ss'),
        voidedBy: this.cls.get('userId') ?? null,
        voidReason: reason ?? null,
      } as any);
  }

  /** Delete = void (if needed) + hide. The ledger keeps the original rows and their reversal. */
  public deleteDeposit(id: number) {
    return this.uow.withTransaction(async (trx) => {
      const deposit = await this.getDeposit(id, trx);
      if (!deposit.voidedAt) {
        await this.voidInTransaction(id, 'Deleted', trx);
      }
      await this.depositModel()
        .query(trx)
        .findById(id)
        .patch({ deletedAt: moment().format('YYYY-MM-DD HH:mm:ss') } as any);
      return { id };
    });
  }
}
