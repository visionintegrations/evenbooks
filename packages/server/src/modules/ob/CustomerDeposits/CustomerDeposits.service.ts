import { Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import * as moment from 'moment';
import { ClsService } from 'nestjs-cls';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { UnitOfWork } from '@/modules/Tenancy/TenancyDB/UnitOfWork.service';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import { Account } from '@/modules/Accounts/models/Account.model';
import { AccountTransaction } from '@/modules/Accounts/models/AccountTransaction.model';
import { ACCOUNT_TYPE } from '@/constants/accounts';
import { Customer } from '@/modules/Customers/models/Customer';
import { SaleInvoice } from '@/modules/SaleInvoices/models/SaleInvoice';
import { LedgerStorageService } from '@/modules/Ledger/LedgerStorage.service';
import { Ledger } from '@/modules/Ledger/Ledger';
import { TransactionsLockingGuard } from '@/modules/TransactionsLocking/guards/TransactionsLockingGuard';
import { TransactionsLockingGroup } from '@/modules/TransactionsLocking/types/TransactionsLocking.types';
import { commitTransaction } from '@/modules/Tenancy/TenancyDB/TransactionsHooks';
import { UndepositedFundsService } from '../BankDeposits/UndepositedFunds.service';
import { DepositedTransactionGuardSubscriber } from '../BankDeposits/DepositedTransactionGuard.subscriber';
import {
  BankDepositError,
  depositError,
  fromMilli,
  reverseEntries,
  toMilli,
  ymd,
} from '../BankDeposits/BankDeposits.utils';
import { ObCustomerDeposit } from './models/ObCustomerDeposit.model';
import { ObCustomerDepositAllocation } from './models/ObCustomerDepositAllocation.model';
import {
  CUSTOMER_DEPOSITS_SLUG,
  CUSTOMER_DEPOSIT_REFERENCE,
  CUSTOMER_DEPOSIT_REFUND_REFERENCE,
  CUSTOMER_DEPOSIT_APPLICATION_REFERENCE,
  CUSTOMER_DEPOSIT_ITEM_TYPE,
  CustomerDepositError,
  DepositLike,
  buildAllocationEntries,
  buildReceiptEntries,
  customerDepositError,
  summarizeDeposit,
  validateApplications,
  validateDepositAmount,
  isUsableLiabilityAccount,
  pickInvoiceArAccounts,
  withNamedLock,
  withLockConflictRetry,
  validateRefund,
} from './CustomerDeposits.utils';
import {
  ApplyCustomerDepositDto,
  CreateCustomerDepositDto,
  GetCustomerDepositsQueryDto,
  RefundCustomerDepositDto,
} from './dtos/CustomerDeposit.dto';
import { ReconciliationLinksService } from '@/modules/ob/BankFeed/ReconciliationLinks.service';

const CUSTOMER_DEPOSITS_NAME = 'Customer Deposits';
const now = () => moment().format('YYYY-MM-DD HH:mm:ss');

/**
 * Evenbooks B1: customer deposits (retainers) held as a liability, applied to invoices
 * or refunded. See docs/evenbooks/design/b1-deposits-retainers.md.
 */
@Injectable()
export class CustomerDepositsService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly cls: ClsService,
    private readonly tenancyContext: TenancyContext,
    private readonly ledgerStorage: LedgerStorageService,
    private readonly lockingGuard: TransactionsLockingGuard,
    private readonly undepositedFunds: UndepositedFundsService,
    private readonly depositGuard: DepositedTransactionGuardSubscriber,

    @Inject(ObCustomerDeposit.name)
    private readonly depositModel: TenantModelProxy<typeof ObCustomerDeposit>,

    @Inject(ObCustomerDepositAllocation.name)
    private readonly allocationModel: TenantModelProxy<
      typeof ObCustomerDepositAllocation
    >,

    @Inject(Account.name)
    private readonly accountModel: TenantModelProxy<typeof Account>,

    @Inject(AccountTransaction.name)
    private readonly accountTransactionModel: TenantModelProxy<
      typeof AccountTransaction
    >,

    @Inject(Customer.name)
    private readonly customerModel: TenantModelProxy<typeof Customer>,

    @Inject(SaleInvoice.name)
    private readonly invoiceModel: TenantModelProxy<typeof SaleInvoice>,

    @Inject(TENANCY_DB_CONNECTION)
    private readonly tenantKnex: () => Knex,
    private readonly reconciliationLinks: ReconciliationLinksService,
  ) {}

  // ---------------------------------------------------------------- reads

  /** The default liability account (read-only: never created here). */
  public async getSettings() {
    return { liabilityAccount: await this.findLiabilityAccount() };
  }

  /** The default account: an active Other Current Liability by slug, else by name. */
  private findLiabilityAccount(trx?: Knex.Transaction) {
    return this.accountModel()
      .query(trx)
      .where('active', true)
      .where('account_type', ACCOUNT_TYPE.OTHER_CURRENT_LIABILITY)
      .where((q) =>
        q
          .where('slug', CUSTOMER_DEPOSITS_SLUG)
          .orWhere('name', CUSTOMER_DEPOSITS_NAME),
      )
      .orderByRaw('CASE WHEN slug = ? THEN 0 ELSE 1 END', [
        CUSTOMER_DEPOSITS_SLUG,
      ])
      .orderBy('id')
      .first()
      .then((a) => (isUsableLiabilityAccount(a) ? a : null));
  }

  public async getDeposits(query: GetCustomerDepositsQueryDto = {}) {
    const page = query.page || 1;
    const pageSize = query.pageSize || 50;
    const base = this.depositModel()
      .query()
      .whereNull('deleted_at')
      .onBuild((q) => {
        if (query.customerId) q.where('customer_id', query.customerId);
        if (query.includeVoided === false || query.onlyOpen) {
          q.whereNull('voided_at');
        }
      })
      .withGraphFetched('[allocations, customer]')
      .orderBy([
        { column: 'deposit_date', order: 'desc' },
        { column: 'id', order: 'desc' },
      ]);
    if (query.onlyOpen) {
      // The unused amount is derived from allocations; filter after fetching.
      const all = (await base).filter((d) => toMilli(d.remaining) > 0);
      const results = all.slice((page - 1) * pageSize, page * pageSize);
      return {
        deposits: results.map(present),
        pagination: { page, pageSize, total: all.length },
      };
    }
    const { results, total } = await base.page(page - 1, pageSize);
    return {
      deposits: results.map(present),
      pagination: { page, pageSize, total },
    };
  }

  public async getDeposit(id: number, trx?: Knex.Transaction) {
    const deposit = await this.depositModel()
      .query(trx)
      .findById(id)
      .whereNull('deleted_at')
      .withGraphFetched('[allocations, customer]');
    if (!deposit) {
      throw customerDepositError(
        CustomerDepositError.CUSTOMER_DEPOSIT_NOT_FOUND,
      );
    }
    return present(deposit);
  }

  /** Live applications of deposits to one invoice. */
  public async getInvoiceAllocations(invoiceId: number) {
    const rows = await this.allocationModel()
      .query()
      .where('invoice_id', invoiceId)
      .where('type', 'invoice')
      .whereNull('voided_at')
      .orderBy([
        { column: 'date', order: 'asc' },
        { column: 'id', order: 'asc' },
      ]);
    const deposits = rows.length
      ? await this.depositModel()
          .query()
          .whereIn('id', [...new Set(rows.map((r) => r.depositId))])
      : [];
    const byId = new Map(deposits.map((d) => [d.id, d]));
    const allocations = rows.map((r) => ({
      ...r.toJSON(),
      date: ymd(r.date),
      depositReferenceNo: byId.get(r.depositId)?.referenceNo || null,
      depositDate: byId.has(r.depositId)
        ? ymd(byId.get(r.depositId)!.depositDate)
        : null,
    }));
    return {
      invoiceId,
      allocations,
      total: fromMilli(allocations.reduce((a, r) => a + toMilli(r.amount), 0)),
    };
  }

  // ---------------------------------------------------------------- create

  public async createDeposit(dto: CreateCustomerDepositDto) {
    const depositDate = moment(dto.depositDate).format('YYYY-MM-DD');
    await this.lockingGuard.transactionsLockingGuard(
      depositDate,
      TransactionsLockingGroup.Financial,
    );
    const amount = validateDepositAmount(dto.amount);
    const baseCurrency = await this.baseCurrency();
    // The default account is found or created, and committed, BEFORE the deposit transaction
    // opens. Creating it inside that transaction deadlocked concurrent first deposits.
    const liabilityAccountId =
      dto.liabilityAccountId ??
      (await this.ensureLiabilityAccount(baseCurrency)).id;
    // Concurrent deposits on the same accounts can still deadlock in InnoDB (FK share locks,
    // then the GL's account writes). MySQL rolls the loser back, so the whole unit is re-run.
    return withLockConflictRetry(() =>
      this.createDepositInTransaction(
        dto,
        depositDate,
        amount,
        baseCurrency,
        liabilityAccountId,
      ),
    );
  }

  private createDepositInTransaction(
    dto: CreateCustomerDepositDto,
    depositDate: string,
    amount: number,
    baseCurrency: string | null,
    liabilityAccountId: number,
  ) {
    return this.uow.withTransaction(async (trx) => {
      // Lock the rows the GL balance update writes, accounts by id then the customer, before
      // anything else. Without this, concurrent deposits took FK share locks and then
      // deadlocked on the account and contact balance updates.
      await this.accountModel()
        .query(trx)
        .whereIn(
          'id',
          [...new Set([dto.depositAccountId, liabilityAccountId])].sort(
            (a, b) => a - b,
          ),
        )
        .orderBy('id')
        .forUpdate();
      await this.customerModel()
        .query(trx)
        .where('id', dto.customerId)
        .forUpdate();
      const customer = await this.customerModel()
        .query(trx)
        .findById(dto.customerId)
        .where('contact_service', 'customer');
      if (!customer) {
        throw customerDepositError(
          CustomerDepositError.CUSTOMER_DEPOSIT_CUSTOMER_INVALID,
        );
      }
      if (
        baseCurrency &&
        customer.currencyCode &&
        customer.currencyCode !== baseCurrency
      ) {
        throw customerDepositError(
          CustomerDepositError.CUSTOMER_DEPOSIT_CURRENCY_UNSUPPORTED,
        );
      }

      // Deposit to: bank or cash (Undeposited Funds is a cash account).
      const depositAccount = await this.accountModel()
        .query(trx)
        .findById(dto.depositAccountId);
      if (
        !depositAccount ||
        !depositAccount.active ||
        ![ACCOUNT_TYPE.BANK, ACCOUNT_TYPE.CASH].includes(
          depositAccount.accountType,
        )
      ) {
        throw customerDepositError(
          CustomerDepositError.CUSTOMER_DEPOSIT_ACCOUNT_INVALID,
        );
      }
      this.assertBaseCurrency(depositAccount, baseCurrency);

      const liability = await this.accountModel()
        .query(trx)
        .findById(liabilityAccountId);
      if (
        !liability ||
        !liability.active ||
        liability.accountType !== ACCOUNT_TYPE.OTHER_CURRENT_LIABILITY
      ) {
        throw customerDepositError(
          CustomerDepositError.CUSTOMER_DEPOSIT_LIABILITY_ACCOUNT_INVALID,
        );
      }
      this.assertBaseCurrency(liability, baseCurrency);

      const deposit = await this.depositModel()
        .query(trx)
        .insertAndFetch({
          customerId: customer.id,
          depositDate,
          referenceNo: dto.referenceNo ?? null,
          paymentMethod: dto.paymentMethod ?? null,
          memo: dto.memo ?? null,
          depositAccountId: depositAccount.id,
          liabilityAccountId: liability.id,
          amount: fromMilli(amount),
          currencyCode: baseCurrency || depositAccount.currencyCode,
          branchId: dto.branchId ?? null,
          userId: this.cls.get('userId') ?? null,
        } as any);
      const entries = buildReceiptEntries(
        asDepositLike(deposit),
        normalsOf([depositAccount, liability]),
      );
      await this.ledgerStorage.commit(new Ledger(entries), trx);
      return this.getDeposit(deposit.id, trx);
    });
  }

  /**
   * Finds the default liability account, creating it on first use (write paths only). Runs
   * outside any deposit transaction. Creation takes a per-tenant MySQL named lock on ONE
   * pinned pool connection, and the re-read and insert run on that same connection: GET_LOCK,
   * find/insert, COMMIT, then RELEASE_LOCK. The holder never needs a second connection, so
   * waiters parked on GET_LOCK (each pinning a connection) can't starve it out of the tenant
   * pool (max 7). The account is committed before the lock is released, so the next holder's
   * re-read sees it and two concurrent first deposits can't create two accounts.
   */
  private async ensureLiabilityAccount(baseCurrency: string | null) {
    const found = await this.findLiabilityAccount();
    if (found) return found;
    const knex = this.tenantKnex();
    const connection = await knex.client.acquireConnection();
    // A transaction on an external connection leaves it pinned after commit/rollback.
    const onPinned = async <T>(work: (trx: Knex.Transaction) => Promise<T>) => {
      const trx = await knex.transaction({ connection } as any);
      try {
        const result = await work(trx);
        await commitTransaction(trx);
        return result;
      } catch (error) {
        await trx.rollback();
        throw error;
      }
    };
    try {
      return await withNamedLock(
        { raw: (sql, bindings) => onPinned((trx) => trx.raw(sql, bindings)) },
        'ob_customer_deposits_account',
        () =>
          onPinned(async (trx) => {
            const again = await this.findLiabilityAccount(trx);
            if (again) return again;
            const codeTaken = await this.accountModel()
              .query(trx)
              .findOne('code', '20007');
            // An inactive or other-type account may hold the slug: then the new one goes without it.
            const slugTaken = await this.accountModel()
              .query(trx)
              .findOne('slug', CUSTOMER_DEPOSITS_SLUG);
            return this.accountModel()
              .query(trx)
              .insertAndFetch({
                name: CUSTOMER_DEPOSITS_NAME,
                slug: slugTaken ? null : CUSTOMER_DEPOSITS_SLUG,
                accountType: ACCOUNT_TYPE.OTHER_CURRENT_LIABILITY,
                code: codeTaken ? null : '20007',
                description:
                  'Retainers and deposits received before work is invoiced.',
                active: true,
                index: 1,
                predefined: false,
                currencyCode: baseCurrency,
              } as any);
          }),
      );
    } finally {
      await knex.client.releaseConnection(connection);
    }
  }

  // ---------------------------------------------------------------- allocations

  public applyDeposit(id: number, dto: ApplyCustomerDepositDto) {
    return this.uow.withTransaction(async (trx) => {
      const date = moment(dto.date).format('YYYY-MM-DD');
      const deposit = await this.lockLiveDeposit(id, trx);
      await this.lockingGuard.transactionsLockingGuard(
        date,
        TransactionsLockingGroup.Financial,
      );
      const invoiceIds = [...new Set(dto.entries.map((e) => e.invoiceId))];
      const invoices = await this.invoiceModel()
        .query(trx)
        .whereIn('id', invoiceIds)
        .forUpdate();
      const baseCurrency = await this.baseCurrency();
      validateApplications({
        deposit: asDepositLike(deposit),
        remaining: deposit.remaining,
        date,
        baseCurrency,
        entries: dto.entries,
        invoices: Object.fromEntries(
          invoices.map((inv) => [
            inv.id,
            {
              id: inv.id,
              customerId: inv.customerId,
              currencyCode: inv.currencyCode,
              invoiceDate: inv.invoiceDate,
              dueAmount: inv.dueAmount,
              isDelivered: inv.isDelivered,
            },
          ]),
        ),
      });
      // Credit the A/R account each invoice actually posted to; the base-currency A/R
      // account is only a fallback for an invoice with no A/R row.
      const fallbackAr = await this.accountModel()
        .query(trx)
        .where('account_type', ACCOUNT_TYPE.ACCOUNTS_RECEIVABLE)
        .onBuild((q) => {
          if (deposit.currencyCode)
            q.where('currency_code', deposit.currencyCode);
        })
        .orderBy('id')
        .first();
      const arRows = await this.accountTransactionModel()
        .query(trx)
        .join('accounts', 'accounts.id', 'accounts_transactions.account_id')
        .where('accounts_transactions.reference_type', 'SaleInvoice')
        .whereIn('accounts_transactions.reference_id', invoiceIds)
        .where('accounts.account_type', ACCOUNT_TYPE.ACCOUNTS_RECEIVABLE)
        .where('accounts_transactions.debit', '>', 0)
        .orderBy('accounts_transactions.id')
        .select(
          'accounts_transactions.reference_id as referenceId',
          'accounts_transactions.account_id as accountId',
        );
      const arByInvoice = pickInvoiceArAccounts(
        arRows.map((r: any) => ({
          referenceId: Number(r.referenceId),
          accountId: Number(r.accountId),
        })),
        invoiceIds,
        fallbackAr?.id ?? null,
      );
      if (invoiceIds.some((invId) => !arByInvoice[invId])) {
        throw customerDepositError(
          CustomerDepositError.CUSTOMER_DEPOSIT_INVOICE_INVALID,
        );
      }
      const liability = await this.accountModel()
        .query(trx)
        .findById(deposit.liabilityAccountId);
      const arAccounts = await this.accountModel()
        .query(trx)
        .whereIn('id', [...new Set(Object.values(arByInvoice))] as number[]);
      const normals = normalsOf([...arAccounts, liability]);

      // One allocation per invoice.
      const perInvoice = new Map<number, number>();
      dto.entries.forEach((e) =>
        perInvoice.set(
          e.invoiceId,
          (perInvoice.get(e.invoiceId) || 0) + toMilli(e.amount),
        ),
      );
      for (const [invoiceId, milli] of perInvoice) {
        const allocation = await this.allocationModel()
          .query(trx)
          .insertAndFetch({
            depositId: deposit.id,
            type: 'invoice',
            invoiceId,
            accountId: null,
            date,
            amount: fromMilli(milli),
            userId: this.cls.get('userId') ?? null,
          } as any);
        await this.invoiceModel().changePaymentAmount(
          invoiceId,
          fromMilli(milli),
          trx,
        );
        const entries = buildAllocationEntries(
          { ...allocation, date },
          asDepositLike(deposit),
          arByInvoice[invoiceId],
          normals,
        );
        await this.ledgerStorage.commit(new Ledger(entries), trx);
      }
      return this.getDeposit(deposit.id, trx);
    });
  }

  public refundDeposit(id: number, dto: RefundCustomerDepositDto) {
    return this.uow.withTransaction(async (trx) => {
      const date = moment(dto.date).format('YYYY-MM-DD');
      const deposit = await this.lockLiveDeposit(id, trx);
      await this.lockingGuard.transactionsLockingGuard(
        date,
        TransactionsLockingGroup.Financial,
      );
      const amount = validateRefund({
        deposit: asDepositLike(deposit),
        remaining: deposit.remaining,
        amount: dto.amount,
        date,
      });
      const uf = await this.undepositedFunds.findAccount(trx);
      const account = await this.accountModel()
        .query(trx)
        .findById(dto.accountId);
      if (
        !account ||
        !account.active ||
        account.id === uf?.id ||
        ![ACCOUNT_TYPE.BANK, ACCOUNT_TYPE.CASH].includes(account.accountType)
      ) {
        throw customerDepositError(
          CustomerDepositError.CUSTOMER_DEPOSIT_REFUND_ACCOUNT_INVALID,
        );
      }
      this.assertBaseCurrency(account, await this.baseCurrency());
      const liability = await this.accountModel()
        .query(trx)
        .findById(deposit.liabilityAccountId);
      const allocation = await this.allocationModel()
        .query(trx)
        .insertAndFetch({
          depositId: deposit.id,
          type: 'refund',
          invoiceId: null,
          accountId: account.id,
          date,
          amount,
          referenceNo: dto.referenceNo ?? null,
          memo: dto.memo ?? null,
          userId: this.cls.get('userId') ?? null,
        } as any);
      const entries = buildAllocationEntries(
        { ...allocation, date },
        asDepositLike(deposit),
        null,
        normalsOf([account, liability]),
      );
      await this.ledgerStorage.commit(new Ledger(entries), trx);
      return this.getDeposit(deposit.id, trx);
    });
  }

  /** Void an application (gives the amount back to the invoice) or a refund. */
  public voidAllocation(allocationId: number, reason?: string) {
    return this.uow.withTransaction(async (trx) => {
      const allocation = await this.allocationModel()
        .query(trx)
        .findById(allocationId)
        .forUpdate();
      if (!allocation) {
        throw customerDepositError(
          CustomerDepositError.CUSTOMER_DEPOSIT_ALLOCATION_NOT_FOUND,
        );
      }
      const deposit = await this.depositModel()
        .query(trx)
        .findById(allocation.depositId)
        .forUpdate();
      if (allocation.voidedAt) {
        throw customerDepositError(
          CustomerDepositError.CUSTOMER_DEPOSIT_ALLOCATION_ALREADY_VOIDED,
        );
      }
      await this.lockingGuard.transactionsLockingGuard(
        ymd(allocation.date),
        TransactionsLockingGroup.Financial,
      );
      let arId: number | null = null;
      if (allocation.type === 'invoice') {
        await this.invoiceModel()
          .query(trx)
          .findById(allocation.invoiceId!)
          .forUpdate();
        arId = await this.postedAccount(
          CUSTOMER_DEPOSIT_APPLICATION_REFERENCE,
          allocation.id,
          deposit.liabilityAccountId,
          trx,
        );
      }
      const accounts = await this.accountModel()
        .query(trx)
        .whereIn(
          'id',
          [deposit.liabilityAccountId, allocation.accountId, arId].filter(
            Boolean,
          ) as number[],
        );
      const entries = buildAllocationEntries(
        { ...allocation, date: ymd(allocation.date) },
        asDepositLike(deposit),
        arId,
        normalsOf(accounts),
      );
      await this.releaseFromReconciliations(
        allocation.type === 'invoice'
          ? CUSTOMER_DEPOSIT_APPLICATION_REFERENCE
          : CUSTOMER_DEPOSIT_REFUND_REFERENCE,
        allocation.id,
        entries,
        trx,
      );
      await this.ledgerStorage.commit(new Ledger(reverseEntries(entries)), trx);
      if (allocation.type === 'invoice') {
        await this.invoiceModel().changePaymentAmount(
          allocation.invoiceId,
          -fromMilli(toMilli(allocation.amount)),
          trx,
        );
      }
      await this.allocationModel()
        .query(trx)
        .findById(allocation.id)
        .patch({
          voidedAt: now(),
          voidedBy: this.cls.get('userId') ?? null,
          voidReason: reason ?? null,
        } as any);
      return this.getDeposit(deposit.id, trx);
    });
  }

  /**
   * The A/R account an application was posted to (the other side of its liability row),
   * so the reversal hits exactly the same account.
   */
  private async postedAccount(
    referenceType: string,
    referenceId: number,
    excludeAccountId: number,
    trx: Knex.Transaction,
  ): Promise<number> {
    const row = await this.accountTransactionModel()
      .query(trx)
      .where('reference_type', referenceType)
      .where('reference_id', referenceId)
      .whereNot('account_id', excludeAccountId)
      .where('credit', '>', 0)
      .orderBy('id')
      .first();
    if (!row) {
      throw customerDepositError(
        CustomerDepositError.CUSTOMER_DEPOSIT_LEDGER_UNBALANCED,
      );
    }
    return row.accountId;
  }

  // ---------------------------------------------------------------- void / delete

  public voidDeposit(id: number, reason?: string) {
    return this.uow.withTransaction(async (trx) => {
      await this.voidInTransaction(id, reason, trx);
      return this.getDeposit(id, trx);
    });
  }

  private async voidInTransaction(
    id: number,
    reason: string | undefined,
    trx: Knex.Transaction,
  ) {
    const deposit = await this.lockLiveDeposit(id, trx);
    if ((deposit.allocations || []).some((a) => !a.voidedAt)) {
      throw customerDepositError(
        CustomerDepositError.CUSTOMER_DEPOSIT_HAS_ALLOCATIONS,
      );
    }
    const line = await this.depositGuard.findLiveLine(
      CUSTOMER_DEPOSIT_ITEM_TYPE,
      deposit.id,
      trx,
    );
    if (line) {
      throw depositError(BankDepositError.TRANSACTION_DEPOSITED, {
        depositId: line.depositId,
      });
    }
    await this.lockingGuard.transactionsLockingGuard(
      ymd(deposit.depositDate),
      TransactionsLockingGroup.Financial,
    );
    const accounts = await this.accountModel()
      .query(trx)
      .whereIn('id', [deposit.depositAccountId, deposit.liabilityAccountId]);
    const entries = buildReceiptEntries(
      asDepositLike(deposit),
      normalsOf(accounts),
    );
    await this.releaseFromReconciliations(
      CUSTOMER_DEPOSIT_REFERENCE,
      deposit.id,
      entries,
      trx,
    );
    await this.ledgerStorage.commit(new Ledger(reverseEntries(entries)), trx);
    await this.depositModel()
      .query(trx)
      .findById(id)
      .patch({
        voidedAt: now(),
        voidedBy: this.cls.get('userId') ?? null,
        voidReason: reason ?? null,
      } as any);
  }

  /** Delete = void (if needed) + hide. The ledger keeps the original rows and the reversal. */
  public deleteDeposit(id: number) {
    return this.uow.withTransaction(async (trx) => {
      const deposit = await this.getDeposit(id, trx);
      if (!deposit.voidedAt) {
        await this.voidInTransaction(id, 'Deleted', trx);
      }
      await this.depositModel()
        .query(trx)
        .findById(id)
        .patch({ deletedAt: now() } as any);
      return { id };
    });
  }

  // ---------------------------------------------------------------- helpers

  /** Refuses a reconciled entry; removes its ticks from reconciliations in progress. */
  private async releaseFromReconciliations(
    referenceType: string,
    referenceId: number,
    rows: { accountId?: number }[],
    trx: Knex.Transaction,
  ) {
    const reconciliationId =
      await this.reconciliationLinks.findReconciliationId(
        referenceType,
        referenceId,
        trx,
      );
    if (reconciliationId) {
      throw customerDepositError(
        CustomerDepositError.CUSTOMER_DEPOSIT_RECONCILED,
        { reconciliationId },
      );
    }
    await this.reconciliationLinks.untick(
      [referenceType],
      referenceId,
      rows,
      trx,
    );
  }

  /** Locks a live (not voided, not deleted) deposit with its allocations. */
  private async lockLiveDeposit(id: number, trx: Knex.Transaction) {
    const deposit = await this.depositModel()
      .query(trx)
      .findById(id)
      .whereNull('deleted_at')
      .forUpdate()
      .withGraphFetched('allocations');
    if (!deposit) {
      throw customerDepositError(
        CustomerDepositError.CUSTOMER_DEPOSIT_NOT_FOUND,
      );
    }
    if (deposit.voidedAt) {
      throw customerDepositError(
        CustomerDepositError.CUSTOMER_DEPOSIT_ALREADY_VOIDED,
      );
    }
    return deposit;
  }

  private async baseCurrency(): Promise<string | null> {
    const meta = await this.tenancyContext.getTenantMetadata();
    return meta?.baseCurrency || null;
  }

  private assertBaseCurrency(account: Account, baseCurrency: string | null) {
    if (
      account.currencyCode &&
      baseCurrency &&
      account.currencyCode !== baseCurrency
    ) {
      throw customerDepositError(
        CustomerDepositError.CUSTOMER_DEPOSIT_CURRENCY_UNSUPPORTED,
      );
    }
  }
}

function normalsOf(accounts: Array<Account | null | undefined>) {
  return Object.fromEntries(
    accounts.filter(Boolean).map((a) => [a!.id, a!.accountNormal]),
  ) as Record<number, string>;
}

function asDepositLike(d: ObCustomerDeposit): DepositLike {
  return { ...d, depositDate: ymd(d.depositDate) } as DepositLike;
}

/** API shape: dates as YYYY-MM-DD, allocations sorted, summary fields. */
function present(d: ObCustomerDeposit) {
  const summary = summarizeDeposit(d, d.allocations || []);
  const customer = (d as any).customer;
  return {
    ...d.toJSON(),
    depositDate: ymd(d.depositDate),
    customerName: customer?.displayName ?? null,
    customer: undefined,
    allocations: [...(d.allocations || [])]
      .sort((a, b) => ymd(a.date).localeCompare(ymd(b.date)) || a.id - b.id)
      .map((a) => ({ ...a.toJSON(), date: ymd(a.date) })),
    ...summary,
  };
}
