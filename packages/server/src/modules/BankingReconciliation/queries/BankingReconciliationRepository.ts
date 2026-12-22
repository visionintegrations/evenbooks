import * as moment from 'moment';
import { Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import { AccountTransaction } from '@/modules/Accounts/models/AccountTransaction.model';
import { Account } from '@/modules/Accounts/models/Account.model';
import { Contact } from '@/modules/Contacts/models/Contact';
import {
  buildPayeeByReference,
  payeeContactIds,
  type DocumentContacts,
} from './reconciliationPayee';
import { PaymentReceived } from '@/modules/PaymentReceived/models/PaymentReceived';
import { BillPayment } from '@/modules/BillPayments/models/BillPayment';
import { Expense } from '@/modules/Expenses/models/Expense.model';
import { SaleReceipt } from '@/modules/SaleReceipts/models/SaleReceipt';
import { RefundCreditNote } from '@/modules/CreditNoteRefunds/models/RefundCreditNote';
import { RefundVendorCredit } from '@/modules/VendorCreditsRefund/models/RefundVendorCredit';
import { ObBankDepositLine } from '@/modules/ob/BankDeposits/models/ObBankDepositLine.model';
import { UncategorizedBankTransaction } from '@/modules/BankingTransactions/models/UncategorizedBankTransaction';
import { MatchedBankTransaction } from '@/modules/BankingMatching/models/MatchedBankTransaction';
import { BankReconciliation } from '../models/BankReconciliation';
import { BankReconciliationTransaction } from '../models/BankReconciliationTransaction';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { getReconciliationSupport } from '../getReconciliationSupport';
import { reconciliationMovement } from '../reconciliationSign';
import { ledgerRowKeyOf, resolveTicks } from '../reconciliationTicks';
import { ERRORS } from '../constants';
import { ServiceError } from '@/modules/Items/ServiceError';
import {
  BankReconciliationStatus,
  IBankReconciliationTransactionKey,
  IBankReconciliationTransactionRow,
  IBankReconciliationTransactionsResult,
} from '../types/BankingReconciliation.types';
import { isEmpty } from 'lodash';

const DATE_FORMAT = 'YYYY-MM-DD';

const isCashBasis = (builder) => {
  builder.whereNull('basis').orWhere('basis', '!=', 'cash');
};

@Injectable()
export class BankingReconciliationRepository {
  constructor(
    @Inject(Account.name)
    private readonly accountModel: TenantModelProxy<typeof Account>,

    @Inject(Contact.name)
    private readonly contactModel: TenantModelProxy<typeof Contact>,

    @Inject(PaymentReceived.name)
    private readonly paymentReceivedModel: TenantModelProxy<
      typeof PaymentReceived
    >,

    @Inject(BillPayment.name)
    private readonly billPaymentModel: TenantModelProxy<typeof BillPayment>,

    @Inject(Expense.name)
    private readonly expenseModel: TenantModelProxy<typeof Expense>,

    @Inject(SaleReceipt.name)
    private readonly saleReceiptModel: TenantModelProxy<typeof SaleReceipt>,

    @Inject(RefundCreditNote.name)
    private readonly refundCreditNoteModel: TenantModelProxy<
      typeof RefundCreditNote
    >,

    @Inject(RefundVendorCredit.name)
    private readonly refundVendorCreditModel: TenantModelProxy<
      typeof RefundVendorCredit
    >,

    @Inject(ObBankDepositLine.name)
    private readonly bankDepositLineModel: TenantModelProxy<
      typeof ObBankDepositLine
    >,

    @Inject(AccountTransaction.name)
    private readonly accountTransactionModel: TenantModelProxy<
      typeof AccountTransaction
    >,

    @Inject(UncategorizedBankTransaction.name)
    private readonly uncategorizedModel: TenantModelProxy<
      typeof UncategorizedBankTransaction
    >,

    @Inject(MatchedBankTransaction.name)
    private readonly matchedModel: TenantModelProxy<
      typeof MatchedBankTransaction
    >,

    @Inject(BankReconciliation.name)
    private readonly reconciliationModel: TenantModelProxy<
      typeof BankReconciliation
    >,

    @Inject(BankReconciliationTransaction.name)
    private readonly reconciliationTransactionModel: TenantModelProxy<
      typeof BankReconciliationTransaction
    >,

    private readonly tenancyContext: TenancyContext,
  ) {}

  /**
   * Retrieves the given account or throws.
   */
  public getAccount = async (accountId: number): Promise<Account> => {
    return this.accountModel().query().findById(accountId).throwIfNotFound();
  };

  /**
   * Retrieves the given account and validates it supports reconciliation.
   */
  public getAccountOrThrow = async (accountId: number): Promise<Account> => {
    const account = await this.getAccount(accountId);
    await this.validateAccountSupportsReconciliation(account);
    return account;
  };

  public getAccountSupport = async (account: Account) => {
    const tenant = await this.tenancyContext.getTenant(true);
    return getReconciliationSupport(account, tenant?.metadata?.baseCurrency);
  };

  public validateAccountSupportsReconciliation = async (
    account: Account,
  ): Promise<void> => {
    const support = await this.getAccountSupport(account);
    if (!support.isSupported) {
      throw new ServiceError(support.errorCode, support.unsupportedReason);
    }
  };

  /**
   * Locks the reconciliation row until the transaction ends.
   */
  public lockReconciliation = async (
    reconciliationId: number,
    trx: Knex.Transaction,
  ): Promise<void> => {
    await this.reconciliationModel()
      .query(trx)
      .findById(reconciliationId)
      .forUpdate();
  };

  /**
   * Locks every reconciliation of the same account, in id order, until the
   * transaction ends.
   */
  public lockAccountReconciliations = async (
    reconciliationId: number,
    trx: Knex.Transaction,
  ): Promise<void> => {
    const reconciliation = await this.reconciliationModel()
      .query(trx)
      .findById(reconciliationId);
    if (!reconciliation) return;
    await this.reconciliationModel()
      .query(trx)
      .where('accountId', reconciliation.accountId)
      .orderBy('id')
      .forUpdate();
  };

  /**
   * Retrieves the reconciliation or throws.
   */
  public getReconciliationOrThrow = async (
    reconciliationId: number,
    trx?: Knex.Transaction,
  ): Promise<BankReconciliation> => {
    const reconciliation = await this.reconciliationModel()
      .query(trx)
      .findById(reconciliationId)
      .withGraphFetched('account')
      .withGraphFetched('transactions.accountTransaction');

    if (!reconciliation) {
      throw new ServiceError(
        ERRORS.BANK_RECONCILIATION_NOT_FOUND,
        'Reconciliation not found.',
      );
    }
    return reconciliation;
  };

  /**
   * Retrieves the current in-progress reconciliation of the account.
   */
  public getInProgressReconciliation = async (
    accountId: number,
  ): Promise<BankReconciliation | undefined> => {
    return this.reconciliationModel()
      .query()
      .where('accountId', accountId)
      .where('status', BankReconciliationStatus.InProgress)
      .first();
  };

  /**
   * Retrieves the latest reconciled reconciliation of the account.
   */
  public getLatestReconciled = async (
    accountId: number,
  ): Promise<BankReconciliation | undefined> => {
    return this.reconciliationModel()
      .query()
      .where('accountId', accountId)
      .where('status', BankReconciliationStatus.Reconciled)
      .orderBy('endDate', 'desc')
      .orderBy('id', 'desc')
      .first();
  };

  /**
   * Retrieves the earliest start date of all non-voided reconciliations.
   */
  public getFirstStartDate = async (
    accountId: number,
    fallbackStartDate: Date | string,
  ): Promise<Date | string> => {
    const reconciliation = await this.reconciliationModel()
      .query()
      .where('accountId', accountId)
      .whereNot('status', BankReconciliationStatus.Voided)
      .orderBy('startDate', 'asc')
      .first();

    return reconciliation?.startDate ?? fallbackStartDate;
  };

  /**
   * Retrieves the date of the first account transaction.
   */
  public getFirstTransactionDate = async (
    accountId: number,
  ): Promise<Date | string | null> => {
    const transaction = await this.accountTransactionModel()
      .query()
      .where('accountId', accountId)
      .where(isCashBasis)
      .orderBy('date', 'asc')
      .first();

    return transaction?.date ?? null;
  };

  /**
   * Retrieves the account balance before the given date, as its statement shows
   * it: money held on a bank account, the amount owed on a credit card.
   */
  public getLedgerBalanceBefore = async (
    accountId: number,
    date: Date | string,
  ): Promise<number> => {
    const account = await this.getAccount(accountId);
    const result = await this.accountTransactionModel()
      .query()
      .where('accountId', accountId)
      .where('date', '<', moment(date).format(DATE_FORMAT))
      .where(isCashBasis)
      .sum('debit as debit')
      .sum('credit as credit')
      .first();

    return reconciliationMovement(account.accountType, {
      debit: result?.debit,
      credit: result?.credit,
    });
  };

  /**
   * Retrieves the ids of the ledger rows held by finished reconciliations.
   */
  private getCompletedTransactionIds = async (
    accountId: number,
    trx?: Knex.Transaction,
  ): Promise<Set<number>> => {
    const rows = await this.reconciliationTransactionModel()
      .query(trx)
      .where('accountId', accountId)
      .select('accountTransactionId');

    return new Set(rows.map((row) => Number(row.accountTransactionId)));
  };

  /**
   * Matches the selected keys to the account's ledger rows, listed or not.
   */
  private resolveSelectedKeys = async (
    accountId: number,
    selectedKeys: IBankReconciliationTransactionKey[],
  ) => {
    if (!selectedKeys.length) return [];

    const ledgerRows = await this.accountTransactionModel()
      .query()
      .where('accountId', accountId)
      .whereIn(
        ['referenceType', 'referenceId'],
        selectedKeys.map((key) => [key.referenceType, key.referenceId]) as any,
      )
      .where(isCashBasis);

    return resolveTicks(ledgerRows, selectedKeys);
  };

  /**
   * Transforms a raw account transaction to a reconciliation row.
   */
  private transformRow = (
    transaction: AccountTransaction,
    status: IBankReconciliationTransactionRow['status'],
    isBankFeed: boolean,
    uncategorizedTransactionIds: number[],
    selectedIds: Set<number>,
    startDate: Date | string,
    payeeByRef: Map<string, string | null> = new Map(),
  ): IBankReconciliationTransactionRow => {
    const index = Number(transaction.index ?? 0);

    return {
      key: ledgerRowKeyOf(transaction),
      accountTransactionId: transaction.id,
      referenceType: transaction.referenceType,
      referenceId: transaction.referenceId,
      index,
      date: transaction.date,
      transactionType: transaction.transactionType ?? null,
      transactionNumber: transaction.transactionNumber ?? null,
      referenceNumber: transaction.referenceNumber ?? null,
      note: transaction.note ?? null,
      payeeName:
        payeeByRef.get(
          `${transaction.referenceType}:${transaction.referenceId}`,
        ) ?? null,
      credit: Number(transaction.credit ?? 0),
      debit: Number(transaction.debit ?? 0),
      currencyCode: transaction.currencyCode ?? null,
      exchangeRate: transaction.exchangeRate ?? null,
      status,
      isBankFeed,
      isPreviousOutstanding:
        moment(transaction.date).format(DATE_FORMAT) <
        moment(startDate).format(DATE_FORMAT),
      isChecked: selectedIds.has(Number(transaction.id)),
      isReconciled: false,
      uncategorizedTransactionIds,
    };
  };

  /**
   * The contacts named by the source documents of the ledger rows, keyed by `referenceType:referenceId`.
   * One query per document kind present. The ledger's bank-side line has no contact for most kinds, so the
   * document (payment, bill payment, expense, receipt, refund, bank deposit) is the source of truth.
   */
  private getDocumentContacts = async (
    transactions: AccountTransaction[],
  ): Promise<DocumentContacts> => {
    const idsOf = (type: string) =>
      Array.from(
        new Set(
          transactions
            .filter((t) => t.referenceType === type && t.referenceId)
            .map((t) => t.referenceId),
        ),
      );
    const out: DocumentContacts = new Map();
    const add = (type: string, id: number, contactId?: number | null) => {
      const key = `${type}:${id}`;
      const set = out.get(key) ?? new Set<number>();
      if (contactId) set.add(contactId);
      out.set(key, set);
    };
    const run = async (
      type: string,
      load: (ids: number[]) => Promise<void>,
    ) => {
      const ids = idsOf(type);
      if (ids.length) await load(ids);
    };

    await Promise.all([
      run('PaymentReceive', async (ids) => {
        const rows = await this.paymentReceivedModel()
          .query()
          .whereIn('id', ids);
        rows.forEach((r) => add('PaymentReceive', r.id, r.customerId));
      }),
      run('BillPayment', async (ids) => {
        const rows = await this.billPaymentModel().query().whereIn('id', ids);
        rows.forEach((r) => add('BillPayment', r.id, r.vendorId));
      }),
      run('Expense', async (ids) => {
        const rows = await this.expenseModel().query().whereIn('id', ids);
        rows.forEach((r) => add('Expense', r.id, r.payeeId));
      }),
      run('SaleReceipt', async (ids) => {
        const rows = await this.saleReceiptModel().query().whereIn('id', ids);
        rows.forEach((r) => add('SaleReceipt', r.id, r.customerId));
      }),
      run('RefundCreditNote', async (ids) => {
        const rows = await this.refundCreditNoteModel()
          .query()
          .whereIn('id', ids)
          .withGraphFetched('creditNote');
        rows.forEach((r: any) =>
          add('RefundCreditNote', r.id, r.creditNote?.customerId),
        );
      }),
      run('RefundVendorCredit', async (ids) => {
        const rows = await this.refundVendorCreditModel()
          .query()
          .whereIn('id', ids)
          .withGraphFetched('vendorCredit');
        rows.forEach((r: any) =>
          add('RefundVendorCredit', r.id, r.vendorCredit?.vendorId),
        );
      }),
      // A bank deposit's lines name who each amount was received from; several customers give null.
      run('BankDeposit', async (ids) => {
        const rows = await this.bankDepositLineModel()
          .query()
          .whereIn('depositId', ids);
        ids.forEach((id) => add('BankDeposit', id));
        rows.forEach((r) => add('BankDeposit', r.depositId, r.receivedFromId));
      }),
    ]);
    return out;
  };

  /**
   * Payee names for the given ledger rows: the document queries above plus one batched contact query.
   */
  private getPayeeMap = async (
    transactions: AccountTransaction[],
  ): Promise<Map<string, string | null>> => {
    const docs = await this.getDocumentContacts(transactions);
    const ids = payeeContactIds(transactions, docs);
    if (isEmpty(ids)) {
      return new Map();
    }
    const contacts = await this.contactModel().query().whereIn('id', ids);
    return buildPayeeByReference(
      transactions,
      new Map(contacts.map((c) => [c.id, c.displayName])),
      docs,
    );
  };

  /**
   * Retrieves the bank-feed status maps for the given ledger rows.
   */
  private getBankFeedMaps = async (
    transactions: AccountTransaction[],
  ): Promise<{
    categorized: Map<string, UncategorizedBankTransaction[]>;
    matched: Map<string, MatchedBankTransaction[]>;
  }> => {
    const refs = transactions
      .filter(
        (transaction) => transaction.referenceType && transaction.referenceId,
      )
      .map((transaction) => [
        transaction.referenceType,
        transaction.referenceId,
      ]);

    if (isEmpty(refs)) {
      return { categorized: new Map(), matched: new Map() };
    }

    const [categorizedRows, matchedRows] = await Promise.all([
      this.uncategorizedModel()
        .query()
        .whereIn(['categorizeRefType', 'categorizeRefId'], refs as any),
      this.matchedModel()
        .query()
        .whereIn(['referenceType', 'referenceId'], refs as any),
    ]);

    const categorized = new Map<string, UncategorizedBankTransaction[]>();
    const matched = new Map<string, MatchedBankTransaction[]>();

    categorizedRows.forEach((row) => {
      const ref = `${row.categorizeRefType}:${row.categorizeRefId}`;
      const list = categorized.get(ref) ?? [];
      list.push(row);
      categorized.set(ref, list);
    });
    matchedRows.forEach((row) => {
      const ref = `${row.referenceType}:${row.referenceId}`;
      const list = matched.get(ref) ?? [];
      list.push(row);
      matched.set(ref, list);
    });

    return { categorized, matched };
  };

  /**
   * Retrieves the unreconciled transactions of the account within the period.
   *
   * For the first reconciliation, transactions before the start date are part
   * of the beginning balance and are not listed. For later reconciliations,
   * all still-unreconciled transactions through the end date are listed so that
   * prior-period outstanding items can be cleared.
   */
  public getUnreconciledTransactions = async (params: {
    accountId: number;
    startDate: Date | string;
    endDate: Date | string;
    firstStartDate?: Date | string;
    selectedKeys?: IBankReconciliationTransactionKey[];
  }): Promise<IBankReconciliationTransactionsResult> => {
    const {
      accountId,
      startDate,
      endDate,
      firstStartDate,
      selectedKeys = [],
    } = params;

    const lowerBound = firstStartDate ?? startDate;

    const [transactions, completedIds, resolvedKeys] = await Promise.all([
      this.accountTransactionModel()
        .query()
        .where('accountId', accountId)
        .where('date', '>=', moment(lowerBound).format(DATE_FORMAT))
        .where('date', '<=', moment(endDate).format(DATE_FORMAT))
        .where(isCashBasis)
        .orderBy([
          { column: 'date', order: 'asc' },
          { column: 'id', order: 'asc' },
        ]),
      this.getCompletedTransactionIds(accountId),
      this.resolveSelectedKeys(accountId, selectedKeys),
    ]);

    const filteredTransactions = transactions.filter(
      (transaction) => !completedIds.has(Number(transaction.id)),
    );
    const listedIds = new Set(filteredTransactions.map((t) => Number(t.id)));
    const selectedIds = new Set(resolvedKeys.flatMap(({ ids }) => ids));
    const missingKeys = resolvedKeys
      .filter(({ ids }) => !ids.some((id) => listedIds.has(id)))
      .map(({ tick }) => tick);

    const bankFeedMaps = await this.getBankFeedMaps(filteredTransactions);
    const payeeByRef = await this.getPayeeMap(filteredTransactions);

    const rows = filteredTransactions.map((transaction) => {
      const ref = `${transaction.referenceType}:${transaction.referenceId}`;
      const categorized = bankFeedMaps.categorized.get(ref) ?? [];
      const matched = bankFeedMaps.matched.get(ref) ?? [];
      const isBankFeed = categorized.length > 0 || matched.length > 0;

      const status: IBankReconciliationTransactionRow['status'] =
        categorized.length > 0
          ? 'categorized'
          : matched.length > 0
            ? 'matched'
            : 'manual';

      const uncategorizedTransactionIds = [
        ...categorized.map((row) => row.id),
        ...matched.map((row) => row.uncategorizedTransactionId),
      ].filter((id): id is number => Boolean(id));

      return this.transformRow(
        transaction,
        status,
        isBankFeed,
        Array.from(new Set(uncategorizedTransactionIds)),
        selectedIds,
        startDate,
        payeeByRef,
      );
    });

    return { rows, missingKeys };
  };

  /**
   * Builds the display rows of a reconciled reconciliation from the current
   * journal entries linked to it. The journal entry is always the source of
   * truth; nothing is read from a reconciliation snapshot.
   */
  public getReconciledRows = async (
    reconciliation: BankReconciliation,
  ): Promise<IBankReconciliationTransactionRow[]> => {
    const links = reconciliation.transactions ?? [];
    const transactions = links
      .map((link) => link.accountTransaction)
      .filter(Boolean) as AccountTransaction[];

    const bankFeedMaps = await this.getBankFeedMaps(transactions);
    const payeeByRef = await this.getPayeeMap(transactions);
    const noSelectedIds = new Set<number>();

    const rows = links
      .map((link) => {
        const transaction = link.accountTransaction;

        if (!transaction) {
          return null;
        }
        const ref = `${transaction.referenceType}:${transaction.referenceId}`;
        const categorized = bankFeedMaps.categorized.get(ref) ?? [];
        const matched = bankFeedMaps.matched.get(ref) ?? [];
        const status: IBankReconciliationTransactionRow['status'] =
          categorized.length > 0
            ? 'categorized'
            : matched.length > 0
              ? 'matched'
              : 'manual';

        const uncategorizedTransactionIds = [
          ...categorized.map((row) => row.id),
          ...matched.map((row) => row.uncategorizedTransactionId),
        ].filter((id): id is number => Boolean(id));

        const row = this.transformRow(
          transaction,
          status,
          categorized.length > 0 || matched.length > 0,
          Array.from(new Set(uncategorizedTransactionIds)),
          noSelectedIds,
          reconciliation.startDate,
          payeeByRef,
        );

        return {
          ...row,
          isChecked: true,
          isReconciled: true,
        };
      })
      .filter(Boolean) as IBankReconciliationTransactionRow[];

    return rows.sort((a, b) => {
      const dateDifference =
        moment(a.date).valueOf() - moment(b.date).valueOf();
      if (dateDifference !== 0) return dateDifference;
      return (
        a.index - b.index ||
        Number(a.accountTransactionId) - Number(b.accountTransactionId)
      );
    });
  };

  /**
   * Retrieves the number of uncategorized bank-feed transactions.
   */
  public getUncategorizedTransactionsCount = async (
    accountId: number,
  ): Promise<number> => {
    const result = await this.uncategorizedModel()
      .query()
      .where('accountId', accountId)
      .modify('notExcluded')
      .modify('notPending')
      .modify('notCategorized')
      .withGraphJoined('matchedBankTransactions')
      .whereNull('matchedBankTransactions.id')
      .countDistinct('uncategorized_cashflow_transactions.id as total')
      .first();

    return Number((result as any)?.total ?? 0);
  };
}
