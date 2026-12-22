import { Inject, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Knex } from 'knex';
import { BankReconciliation } from '../models/BankReconciliation';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { UnitOfWork } from '@/modules/Tenancy/TenancyDB/UnitOfWork.service';
import { ServiceError } from '@/modules/Items/ServiceError';
import { ERRORS } from '../constants';
import { assertTickedDocumentsWereShown, toTick } from '../reconciliationTicks';
import { UpdateBankReconciliationDto } from '../dtos/UpdateBankReconciliation.dto';
import { BankingReconciliationRepository } from '../queries/BankingReconciliationRepository';
import { BankReconciliationBeginningBalanceService } from './BankReconciliationBeginningBalance.service';
import { BankReconciliationValidator } from './BankReconciliationValidator.service';
import { events } from '@/common/events/events';
import { reconciliationMovement } from '../reconciliationSign';

@Injectable()
export class UpdateBankReconciliationService {
  constructor(
    @Inject(BankReconciliation.name)
    private readonly reconciliationModel: TenantModelProxy<
      typeof BankReconciliation
    >,

    private readonly repository: BankingReconciliationRepository,
    private readonly validator: BankReconciliationValidator,
    private readonly beginningBalanceService: BankReconciliationBeginningBalanceService,
    private readonly uow: UnitOfWork,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  /**
   * Updates the given reconciliation draft.
   */
  public async updateBankReconciliation(
    reconciliationId: number,
    reconciliationDTO: UpdateBankReconciliationDto,
  ): Promise<BankReconciliation> {
    return this.uow.withTransaction(async (trx: Knex.Transaction) => {
      // Before any read: a void of a ticked document changes the same draft.
      await this.repository.lockReconciliation(reconciliationId, trx);
      const oldReconciliation = await this.repository.getReconciliationOrThrow(
        reconciliationId,
        trx,
      );

      if (!oldReconciliation.isInProgress) {
        throw new ServiceError(
          ERRORS.BANK_RECONCILIATION_NOT_IN_PROGRESS,
          'Only in-progress reconciliations can be updated.',
        );
      }

      const startDate =
        reconciliationDTO.startDate ?? oldReconciliation.startDate;
      const endDate = reconciliationDTO.endDate ?? oldReconciliation.endDate;

      await this.validator.validatePeriod({
        accountId: oldReconciliation.accountId,
        startDate,
        endDate,
        reconciliationId,
        trx,
      });

      const beginningBalance = await this.beginningBalanceService.resolve({
        accountId: oldReconciliation.accountId,
        startDate,
        trx,
        current: {
          startDate: oldReconciliation.startDate,
          beginningBalance: oldReconciliation.beginningBalance,
        },
      });

      const draftTransactions =
        reconciliationDTO.transactions !== undefined
          ? reconciliationDTO.transactions.map(toTick)
          : (oldReconciliation.draftTransactions ?? []);

      const firstStartDate = await this.repository.getFirstStartDate(
        oldReconciliation.accountId,
        startDate,
      );

      const { rows } = await this.repository.getUnreconciledTransactions({
        accountId: oldReconciliation.accountId,
        startDate,
        endDate,
        firstStartDate,
        selectedKeys: draftTransactions,
      });
      if (reconciliationDTO.transactions !== undefined) {
        assertTickedDocumentsWereShown(
          rows,
          draftTransactions,
          reconciliationDTO.displayedTransactionIds,
        );
      }

      const clearedBalance =
        beginningBalance +
        rows
          .filter((row) => row.isChecked)
          .reduce(
            (total, row) =>
              total +
              reconciliationMovement(
                oldReconciliation.account.accountType,
                row,
              ),
            0,
          );

      const endingBalance =
        reconciliationDTO.endingBalance ?? oldReconciliation.endingBalance;

      const reconciliation = await this.reconciliationModel()
        .query(trx)
        .patchAndFetchById(reconciliationId, {
          startDate,
          endDate,
          beginningBalance,
          endingBalance,
          clearedBalance,
          difference: Number(endingBalance ?? 0) - clearedBalance,
          draftTransactions,
          notes:
            reconciliationDTO.notes !== undefined
              ? reconciliationDTO.notes
              : oldReconciliation.notes,
        });

      await this.eventEmitter.emitAsync(events.bankReconciliation.onUpdated, {
        reconciliation,
        oldReconciliation,
        trx,
      });

      return reconciliation;
    });
  }
}
