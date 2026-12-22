import { Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import { IAllocatedLandedCostCreatedPayload } from '../types/BillLandedCosts.types';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { UnitOfWork } from '@/modules/Tenancy/TenancyDB/UnitOfWork.service';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { Bill } from '@/modules/Bills/models/Bill';
import { BillLandedCost } from '../models/BillLandedCost';
import { BaseLandedCostService } from '../BaseLandedCost.service';
import { billLandedCostEvents } from '../BillLandedCosts.events';
import { AllocateBillLandedCostDto } from '../dtos/AllocateBillLandedCost.dto';
import { Account } from '@/modules/Accounts/models/Account.model';
import { ServiceError } from '@/modules/Items/ServiceError';
import { ACCOUNT_ROOT_TYPE, ACCOUNT_TYPE } from '@/constants/accounts';
import { ILandedCostTransactionEntry } from '../types/BillLandedCosts.types';
import { ERRORS } from '../utils';
import { LandedCostSourceStock } from '@/modules/ob/LandedCosts/LandedCostSourceStock.service';

@Injectable()
export class AllocateLandedCostService extends BaseLandedCostService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly eventPublisher: EventEmitter2,

    @Inject(Bill.name)
    private readonly billModel: TenantModelProxy<typeof Bill>,

    @Inject(BillLandedCost.name)
    protected readonly billLandedCostModel: TenantModelProxy<
      typeof BillLandedCost
    >,

    @Inject(Account.name)
    private readonly accountModel: TenantModelProxy<typeof Account>,
    private readonly sourceStock: LandedCostSourceStock,
  ) {
    super();
  }

  /**
   * =================================
   * - Allocate landed cost.
   * =================================
   * - Validates the allocate cost not the same purchase invoice id.
   * - Get the given bill (purchase invoice) or throw not found error.
   * - Get the given landed cost transaction or throw not found error.
   * - Validate landed cost transaction has enough unallocated cost amount.
   * - Validate landed cost transaction entry has enough unallocated cost amount.
   * - Validate allocate entries existance and associated with cost bill transaction.
   * - Writes inventory landed cost transaction.
   * - Increment the allocated landed cost transaction.
   * - Increment the allocated landed cost transaction entry.
   * --------------------------------
   * @param {ILandedCostDTO} landedCostDTO - Landed cost DTO.
   * @param {number} tenantId - Tenant id.
   * @param {number} billId - Purchase invoice id.
   */
  public async allocateLandedCost(
    allocateCostDTO: AllocateBillLandedCostDto,
    billId: number,
  ): Promise<BillLandedCost> {
    // Retrieve total cost of allocated items.
    const amount = this.getAllocateItemsCostTotal(allocateCostDTO);

    // Retrieve the purchase invoice or throw not found error.
    const bill = await this.billModel()
      .query()
      .findById(billId)
      .withGraphFetched('entries.item')
      .throwIfNotFound();

    // Retrieve landed cost transaction or throw not found service error.
    const costTransaction = await this.getLandedCostOrThrowError(
      allocateCostDTO.transactionType,
      allocateCostDTO.transactionId,
    );
    // Retrieve landed cost transaction entries.
    const costTransactionEntry = await this.getLandedCostEntry(
      allocateCostDTO.transactionType,
      allocateCostDTO.transactionId,
      allocateCostDTO.transactionEntryId,
    );
    // Validates allocate cost items association with the purchase invoice entries.
    this.validateAllocateCostItems(bill.entries, allocateCostDTO.items);

    // Validate the lines the cost moves from and to.
    await this.validateLandedCostLines(
      costTransactionEntry,
      bill,
      allocateCostDTO,
    );

    // Validate the amount of cost with unallocated landed cost.
    this.validateLandedCostEntryAmount(
      costTransactionEntry.unallocatedCostAmount,
      amount,
    );
    // Transformes DTO to bill landed cost model object.
    const billLandedCostObj = this.transformToBillLandedCost(
      allocateCostDTO,
      bill,
      costTransaction,
      costTransactionEntry,
    );
    // Saves landed cost transactions with associated tranasctions under
    // unit-of-work eniverment.
    return this.uow.withTransaction(async (trx: Knex.Transaction) => {
      const sourceItemId = costTransactionEntry.inventoryItemId;

      if (sourceItemId) {
        await this.sourceStock.lockItem(sourceItemId, trx);
      }
      // Save the bill landed cost model.
      const billLandedCost = await this.billLandedCostModel()
        .query(trx)
        .insertGraph(billLandedCostObj);
      // Triggers `onBillLandedCostCreated` event.
      await this.eventPublisher.emitAsync(billLandedCostEvents.onCreated, {
        bill,
        billLandedCostId: billLandedCost.id,
        billLandedCost,
        costTransaction,
        costTransactionEntry,
        trx,
      } as IAllocatedLandedCostCreatedPayload);

      // Evenbooks: the stock left of the source item must carry the amount.
      if (sourceItemId) {
        await this.sourceStock.validate(sourceItemId, billLandedCost.id, trx);
      }

      return billLandedCost;
    });
  }

  /**
   * Evenbooks: a landed cost moves a cost into the cost of goods. It is credited
   * to the account the source line debited and debited to the receiving lines. So
   * the source must be a positive line on an expense account, or of an inventory
   * item on its inventory account (the only bill lines that can carry a landed
   * cost, see LandedCostsBridgeProvider.validateBillEntries). Each receiving line
   * must be a positive line of an inventory item or on an expense account. Loan,
   * tax and other asset lines cannot take part.
   * @param {ILandedCostTransactionEntry} costEntry - Source line.
   * @param {Bill} bill - Receiving bill, with its entries and their items.
   * @param {AllocateBillLandedCostDto} allocateCostDTO
   * @throws {ServiceError}
   */
  private async validateLandedCostLines(
    costEntry: ILandedCostTransactionEntry,
    bill: Bill,
    allocateCostDTO: AllocateBillLandedCostDto,
  ): Promise<void> {
    const entriesById = new Map(bill.entries.map((entry) => [entry.id, entry]));
    const costs = allocateCostDTO.items.filter((item) => item.cost !== 0);
    const receivers = costs.map((item) => entriesById.get(item.entryId));

    if (receivers.some((entry) => !entry)) {
      throw new ServiceError(ERRORS.LANDED_COST_ITEMS_IDS_NOT_FOUND);
    }
    const receiverAccountIds = receivers
      .filter((entry) => entry.item?.type !== 'inventory')
      .map((entry) => entry.costAccountId);
    const accounts = await this.accountModel()
      .query()
      .whereIn(
        'id',
        [costEntry.costAccountId, ...receiverAccountIds].filter(Boolean),
      );
    const expenseIds = new Set(
      accounts
        .filter((account) => account.isRootType(ACCOUNT_ROOT_TYPE.EXPENSE))
        .map((account) => account.id),
    );
    const isSourceValid = costEntry.inventoryItemId
      ? accounts.some(
          (account) =>
            account.id === costEntry.costAccountId &&
            account.isAccountType(ACCOUNT_TYPE.INVENTORY),
        )
      : expenseIds.has(costEntry.costAccountId);
    const isValid =
      isSourceValid &&
      costEntry.amount > 0 &&
      costs.length > 0 &&
      costs.every((item) => item.cost > 0) &&
      receivers.every((entry) => entry.amount > 0) &&
      receiverAccountIds.every((accountId) => expenseIds.has(accountId));

    if (!isValid) {
      throw new ServiceError(
        ERRORS.LANDED_COST_LINE_INVALID,
        'A landed cost needs positive amounts, an expense account or inventory item on the cost line, and inventory items or expense accounts on the receiving lines.',
      );
    }
  }
}
