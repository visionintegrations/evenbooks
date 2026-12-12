import * as moment from 'moment';
import { MomentInput } from 'moment';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { TransactionsLockingGroup } from '../types/TransactionsLocking.types';
import { TransactionsLockingRepository } from '../TransactionsLockingRepository';
import { ERRORS } from '../constants';
import { ServiceError } from '@/modules/Items/ServiceError';
// Evenbooks (A1): closing-date password override hook.
import {
  CLOSING_DATE_OVERRIDE,
  ClosingDateOverrideHook,
} from '@/modules/ob/BooksClosing/ClosingDateOverride';

@Injectable()
export class TransactionsLockingGuard {
  constructor(
    private readonly transactionsLockingRepo: TransactionsLockingRepository,
    @Optional()
    @Inject(CLOSING_DATE_OVERRIDE)
    private readonly closingDateOverride?: ClosingDateOverrideHook,
  ) {}

  /**
   * Detarmines whether the transaction date between the locking date period.
   * @param {Date} transactionDate - The transaction date.
   * @param {TransactionsLockingGroup} lockingGroup - The transaction group.
   * @returns {boolean}
   */
  public isTransactionsLocking = async (
    transactionDate: MomentInput,
    lockingGroup: string = TransactionsLockingGroup.All,
  ): Promise<boolean> => {
    const { isEnabled, unlockFromDate, unlockToDate, lockToDate } =
      await this.transactionsLockingRepo.getTransactionsLocking(lockingGroup);
    // Returns false anyway in case if the transaction locking is disabled.
    if (!isEnabled) return false;

    const inLockingDate = moment(transactionDate).isSameOrBefore(lockToDate);
    const inUnlockDate =
      unlockFromDate && unlockToDate
        ? moment(transactionDate).isSameOrAfter(unlockFromDate) &&
          moment(transactionDate).isSameOrBefore(unlockToDate)
        : false;

    // Retruns true in case the transaction date between locking date
    // and not between unlocking date.
    return !!(isEnabled && inLockingDate && !inUnlockDate);
  };

  /**
   * Validates the transaction date between the locking date period
   * or throw service error.
   * @param {Date} transactionDate - The transaction date.
   * @param {TransactionsLockingGroup} lockingGroup - The transaction group.
   *
   * @throws {ServiceError}
   */
  public validateTransactionsLocking = async (
    transactionDate: MomentInput,
    lockingGroup: TransactionsLockingGroup,
  ) => {
    const isLocked = await this.isTransactionsLocking(
      transactionDate,
      lockingGroup,
    );

    if (isLocked) {
      // Evenbooks (A1): the override hook may accept (and audit) or reject the write.
      if (
        await this.closingDateOverride?.tryOverride({
          transactionDate,
          lockingGroup,
        })
      ) {
        return;
      }
      await this.throwTransactionsLockError(lockingGroup);
    }
  };

  /**
   * Throws transactions locking error.
   * @param {TransactionsLockingGroup} lockingGroup - The transaction group.
   */
  public throwTransactionsLockError = async (
    lockingGroup: TransactionsLockingGroup,
  ) => {
    const { lockToDate } =
      await this.transactionsLockingRepo.getTransactionsLocking(lockingGroup);

    throw new ServiceError(
      ERRORS.TRANSACTIONS_DATE_LOCKED,
      'Transactions locked',
      {
        lockedToDate: lockToDate,
        formattedLockedToDate: moment(lockToDate).format('YYYY/MM/DD'),
      },
    );
  };

  /**
   * Validate the transaction locking of the given locking group and transaction date.
   * @param {TransactionsLockingGroup} lockingGroup - The transaction group.
   * @param {Date} transactionDate - The transaction date.
   */
  public transactionsLockingGuard = async (
    transactionDate: MomentInput,
    moduleType: TransactionsLockingGroup,
  ) => {
    const lockingType =
      await this.transactionsLockingRepo.getTransactionsLockingType();

    if (lockingType === TransactionsLockingGroup.All) {
      await this.validateTransactionsLocking(
        transactionDate,
        TransactionsLockingGroup.All,
      );
      return;
    }
    await this.validateTransactionsLocking(transactionDate, moduleType);
  };
}
