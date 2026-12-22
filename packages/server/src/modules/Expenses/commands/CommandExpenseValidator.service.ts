import { sumBy, difference, keyBy, round } from 'lodash';
import { Knex } from 'knex';
import { ERRORS, SUPPORTED_EXPENSE_PAYMENT_ACCOUNT_TYPES } from '../constants';
import { ACCOUNT_ROOT_TYPE, ACCOUNT_TYPE } from '@/constants/accounts';
import { Account } from '@/modules/Accounts/models/Account.model';
import { Injectable } from '@nestjs/common';
import { Expense } from '../models/Expense.model';
import { ServiceError } from '@/modules/Items/ServiceError';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { hasAccountInOtherCurrency } from '@/modules/ob/Fx/line-account-currency';
import { CreateExpenseDto, EditExpenseDto } from '../dtos/Expense.dto';

@Injectable()
export class CommandExpenseValidator {
  constructor(private readonly tenancyContext: TenancyContext) {}

  /**
   * Validates expense categories not equals zero.
   * @param  {IExpenseCreateDTO | IExpenseEditDTO} expenseDTO
   * @throws {ServiceError}
   */
  public validateCategoriesNotEqualZero = (
    expenseDTO: CreateExpenseDto | EditExpenseDto,
  ) => {
    // Rounded to the stored precision: with negative lines, float noise could
    // otherwise pass a zero total (0.1 + 0.2 - 0.3 > 0).
    const totalAmount = round(sumBy(expenseDTO.categories, 'amount') || 0, 3);

    if (totalAmount <= 0) {
      throw new ServiceError(ERRORS.TOTAL_AMOUNT_EQUALS_ZERO);
    }
  };

  /**
   * Retrieve expense accounts or throw error in case one of the given accounts
   * not found not the storage.
   * @param {number} expenseAccountsIds
   * @throws {ServiceError}
   * @returns {Promise<IAccount[]>}
   */
  public validateExpensesAccountsExistance(
    expenseAccounts: Account[],
    DTOAccountsIds: number[],
  ) {
    const storedExpenseAccountsIds = expenseAccounts.map((a: Account) => a.id);
    const notStoredAccountsIds = difference(
      DTOAccountsIds,
      storedExpenseAccountsIds,
    );
    if (notStoredAccountsIds.length > 0) {
      throw new ServiceError(ERRORS.SOME_ACCOUNTS_NOT_FOUND);
    }
  }

  /**
   * Validate the accounts of the expense lines. A check or expense can also pay
   * down a loan or payroll liability, buy an asset, etc. Receivable and payable
   * accounts need a contact's document, and the paying account cannot pay itself.
   * @param {Account[]} expensesAccounts
   * @param {number} paymentAccountId
   * @throws {ServiceError}
   */
  public validateExpensesAccountsType = (
    expensesAccounts: Account[],
    paymentAccountId: number,
  ) => {
    const hasInvalidAccount = expensesAccounts.some(
      (account) =>
        account.id === paymentAccountId ||
        account.slug === 'opening-balance-equity' ||
        account.isAccountType([
          ACCOUNT_TYPE.ACCOUNTS_RECEIVABLE,
          ACCOUNT_TYPE.ACCOUNTS_PAYABLE,
        ]),
    );
    if (hasInvalidAccount) {
      throw new ServiceError(ERRORS.EXPENSES_ACCOUNT_HAS_INVALID_TYPE);
    }
  };

  /**
   * Evenbooks: the account of a line is in the expense's currency or in the
   * home currency. An expense without a currency is in the home currency.
   * @param {Account[]} expensesAccounts
   * @param {string} currencyCode - The expense's currency.
   * @throws {ServiceError}
   */
  public validateExpensesAccountsCurrency = async (
    expensesAccounts: Account[],
    currencyCode?: string,
  ) => {
    const hasOtherCurrency = await hasAccountInOtherCurrency(
      expensesAccounts,
      currencyCode,
      this.tenancyContext,
    );
    if (hasOtherCurrency) {
      throw new ServiceError(
        ERRORS.EXPENSE_ACCOUNT_CURRENCY_INVALID,
        'A line account must be in the currency of the expense or in the home currency.',
      );
    }
  };

  /**
   * Validates the landed cost lines. Allocating a landed cost credits the
   * line's account, so only a positive line on an expense account can carry it.
   * @param {CreateExpenseDto | EditExpenseDto} expenseDTO
   * @param {Account[]} expensesAccounts
   * @throws {ServiceError}
   */
  public validateLandedCostCategories = (
    expenseDTO: CreateExpenseDto | EditExpenseDto,
    expensesAccounts: Account[],
  ) => {
    const accountsById = keyBy(expensesAccounts, 'id');
    const hasInvalidLine = expenseDTO.categories.some(
      (category) =>
        category.landedCost &&
        (category.amount < 0 ||
          !accountsById[category.expenseAccountId]?.isRootType(
            ACCOUNT_ROOT_TYPE.EXPENSE,
          )),
    );
    if (hasInvalidLine) {
      throw new ServiceError(
        ERRORS.EXPENSE_LANDED_COST_LINE_INVALID,
        'A landed cost line needs an expense account and a positive amount.',
      );
    }
  };

  /**
   * Validates payment account type in case has invalid type throws errors.
   * @param {Account} paymentAccount
   * @throws {ServiceError}
   */
  public validatePaymentAccountType = (paymentAccount: Account) => {
    if (
      !paymentAccount.isAccountType(SUPPORTED_EXPENSE_PAYMENT_ACCOUNT_TYPES)
    ) {
      throw new ServiceError(ERRORS.PAYMENT_ACCOUNT_HAS_INVALID_TYPE);
    }
  };

  /**
   * Validates the expense has not associated landed cost
   * references to the given expense.
   * @param {number} expenseId
   * @param {Knex.Transaction} trx
   */
  public async validateNoAssociatedLandedCost(
    _expenseId: number,
    _trx?: Knex.Transaction,
  ) {
    // const { BillLandedCost } = this.tenancy.models(tenantId);
    // const associatedLandedCosts = await BillLandedCost.query()
    //   .where('fromTransactionType', 'Expense')
    //   .where('fromTransactionId', expenseId);
    // if (associatedLandedCosts.length > 0) {
    //   throw new ServiceError(ERRORS.EXPENSE_HAS_ASSOCIATED_LANDED_COST);
    // }
  }

  /**
   * Validates expenses is not already published before.
   * @param {IExpense} expense
   */
  public validateExpenseIsNotPublished(expense: Expense) {
    if (expense.publishedAt) {
      throw new ServiceError(ERRORS.EXPENSE_ALREADY_PUBLISHED);
    }
  }
}
