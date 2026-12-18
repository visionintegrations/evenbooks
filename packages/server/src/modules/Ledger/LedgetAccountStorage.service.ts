import { Knex } from 'knex';
import { uniq } from 'lodash';
import {
  ILedger,
  ISaveAccountsBalanceQueuePayload,
} from './types/Ledger.types';
import { Inject, Injectable } from '@nestjs/common';
import { Account } from '../Accounts/models/Account.model';
import { AccountRepository } from '../Accounts/repositories/Account.repository';
import { TenancyContext } from '../Tenancy/TenancyContext.service';
import { TenantModelProxy } from '../System/models/TenantBaseModel';
import { isEntryAffectingBalance, Ledger } from './Ledger';
import { unitsToNumber } from '../ob/Fx/fx-money';
import {
  ACCOUNT_BALANCE_SCALE,
  cachedBalanceChange,
} from '../ob/CachedBalances/cachedBalance';

@Injectable()
export class LedegrAccountsStorage {
  /**
   * @param {typeof Account} accountModel
   * @param {AccountRepository} accountRepository -
   */
  constructor(
    private tenancyContext: TenancyContext,
    private accountRepository: AccountRepository,

    @Inject(Account.name)
    private accountModel: TenantModelProxy<typeof Account>,
  ) {}

  /**
   * Retrieve depepants ids of the give accounts ids.
   * @param {number[]} accountsIds
   * @param depGraph
   * @returns {number[]}
   */
  private getDependantsAccountsIds = (
    accountsIds: number[],
    depGraph,
  ): number[] => {
    const depAccountsIds = [];

    accountsIds.forEach((accountId: number) => {
      const depAccountIds = depGraph.dependantsOf(accountId);
      depAccountsIds.push(accountId, ...depAccountIds);
    });
    return uniq(depAccountsIds);
  };

  /**
   * Finds the dependant accounts ids.
   * @param {number[]} accountsIds
   * @returns {number[]}
   */
  private findDependantsAccountsIds = async (
    accountsIds: number[],
    trx?: Knex.Transaction,
  ): Promise<number[]> => {
    const accountsGraph = await this.accountRepository.getDependencyGraph(
      null,
      trx,
    );
    return this.getDependantsAccountsIds(accountsIds, accountsGraph);
  };

  /**
   * Atomic mutation for accounts balances.
   * @param {number} tenantId
   * @param {ILedger} ledger
   * @param {Knex.Transaction} trx -
   * @returns {Promise<void>}
   */
  public saveAccountsBalance = async (
    ledger: ILedger,
    trx?: Knex.Transaction,
  ): Promise<void> => {
    // The cash basis entries are stored in the ledger but excluded from
    // the stored balances mutation since the balances are accrual based.
    const balanceLedger = ledger.filter(isEntryAffectingBalance);

    const effectedAccountsIds = balanceLedger.getAccountsIds();
    const dependAccountsIds = await this.findDependantsAccountsIds(
      effectedAccountsIds,
      trx,
    );
    // Evenbooks: sequential, so a failed update (e.g. an InnoDB deadlock, which rolls the
    // whole transaction back) rejects the commit. The upstream async.queue swallowed task
    // errors, and the caller carried on in a rolled-back transaction.
    for (const accountId of dependAccountsIds) {
      await this.saveAccountBalanceFromLedger(balanceLedger, accountId, trx);
    }
  };

  /**
   * Async task mutates the given account balance.
   * @param   {ISaveAccountsBalanceQueuePayload} task
   * @returns {Promise<void>}
   */
  private saveAccountBalanceTask = async (
    task: ISaveAccountsBalanceQueuePayload,
  ): Promise<void> => {
    const { ledger, accountId, trx } = task;

    await this.saveAccountBalanceFromLedger(ledger, accountId, trx);
  };

  /**
   * Saves specific account balance from the given ledger.
   * @param   {number} tenantId
   * @param   {ILedger} ledger
   * @param   {number} accountId
   * @param   {Knex.Transaction} trx -
   * @returns {Promise<void>}
   */
  private saveAccountBalanceFromLedger = async (
    ledger: ILedger,
    accountId: number,
    trx?: Knex.Transaction,
  ): Promise<void> => {
    const account = await this.accountModel().query(trx).findById(accountId);

    // Filters the ledger entries by the current account.
    // Evenbooks: sign by the account's own normal side, as the revert does. The
    // GL builders hard-code it per line (bill lines 'debit', invoice lines
    // 'credit'), which drifted the balance of accounts of the other side.
    const accountLedger = new Ledger(
      ledger
        .whereAccountId(accountId)
        .getEntries()
        .map((entry) => ({
          ...entry,
          accountNormal: account.accountNormal ?? entry.accountNormal,
        })),
    );

    // Retrieves the given tenant metadata.
    const tenant = await this.tenancyContext.getTenant(true);

    // Detarmines whether the account has foreign currency.
    const isAccountForeign =
      account.currencyCode !== tenant.metadata?.baseCurrency;

    // Calculates the closing foreign balance by the given currency if account was has
    // foreign currency otherwise get closing balance.
    // Evenbooks: from the amounts as the ledger stores them, in fixed decimals.
    const closingBalance = unitsToNumber(
      cachedBalanceChange(
        accountLedger.getEntries(),
        ACCOUNT_BALANCE_SCALE,
        isAccountForeign ? (account.currencyCode ?? null) : undefined,
      ),
      ACCOUNT_BALANCE_SCALE,
    );

    await this.saveAccountBalance(accountId, closingBalance, trx);
  };

  /**
   * Saves the account balance.
   * @param {number} accountId
   * @param {number} change
   * @param {Knex.Transaction} trx -
   * @returns {Promise<void>}
   */
  private saveAccountBalance = async (
    accountId: number,
    change: number,
    trx?: Knex.Transaction,
  ) => {
    // Ensure the account has atleast zero in amount.
    await this.accountModel()
      .query(trx)
      .findById(accountId)
      .whereNull('amount')
      .patch({ amount: 0 });

    await this.accountModel()
      .query(trx)
      .changeAmount({ id: accountId }, 'amount', change);
  };
}
