import { HttpStatus, Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import * as moment from 'moment';
import { ServiceError } from '@/modules/Items/ServiceError';
import { formatDateFields } from '@/utils/format-date-fields';
import { events } from '@/common/events/events';
import { TransactionsLockingGuard } from '@/modules/TransactionsLocking/guards/TransactionsLockingGuard';
import { TransactionsLockingGroup } from '@/modules/TransactionsLocking/types/TransactionsLocking.types';
import {
  IInventoryAdjustmentCreatingPayload,
  IInventoryAdjustmentPublishingPayload,
} from '@/modules/InventoryAdjutments/types/InventoryAdjustments.types';

/** Quick-adjustment DTOs whose closing date the ob multi-line create already checked (once per form). */
const CHECKED = new WeakSet<object>();

/** Marks a quick-adjustment DTO as already checked against the closing date; returns it. */
export function markClosingDateChecked<T extends object>(dto: T): T {
  CHECKED.add(dto);
  return dto;
}

/**
 * The adjustment's day exactly as upstream stores it (CreateQuickInventoryAdjustmentService runs
 * `formatDateFields(dto, ['date'])`), so the guarded day and the stored day are always the same.
 * Fails closed: a missing or unparseable date (moment's 'Invalid date') is refused (400) rather than letting
 * the closing-date guard run on a day that is not a day.
 */
export function adjustmentDay(date: unknown): string {
  const day = formatDateFields({ date }, ['date']).date;
  if (typeof day !== 'string' || !moment(day, 'YYYY-MM-DD', true).isValid()) {
    throw new ServiceError(
      'INVENTORY_ADJUSTMENT_DATE_INVALID',
      'Enter the date as YYYY-MM-DD.',
      undefined,
      HttpStatus.BAD_REQUEST,
    );
  }
  return day;
}

/**
 * Evenbooks A1 + M8 P8: the upstream adjustment guards (FinancialsTransactionLockingGuardSubscriber) are
 * commented out, so the upstream quick create (`POST /inventory-adjustments/quick`, draft or published) and
 * the publish of a draft (`PUT /inventory-adjustments/:id/publish`, which now posts GL through the P8 cost job)
 * could write into a closed period. These run the same closing-date guard as ObInventoryAdjustmentsService
 * (financial group, same override-password path), inside the transaction and before any row changes.
 */
@Injectable()
export class InventoryAdjustmentClosingDateSubscriber {
  constructor(private readonly lockingGuard: TransactionsLockingGuard) {}

  @OnEvent(events.inventoryAdjustment.onQuickCreating, {
    suppressErrors: false,
  })
  async onQuickCreating({
    quickAdjustmentDTO,
  }: IInventoryAdjustmentCreatingPayload) {
    if (quickAdjustmentDTO && CHECKED.has(quickAdjustmentDTO)) return;
    await this.lockingGuard.transactionsLockingGuard(
      adjustmentDay(quickAdjustmentDTO?.date),
      TransactionsLockingGroup.Financial,
    );
  }

  @OnEvent(events.inventoryAdjustment.onPublishing, { suppressErrors: false })
  async onPublishing({
    oldInventoryAdjustment,
  }: IInventoryAdjustmentPublishingPayload) {
    await this.lockingGuard.transactionsLockingGuard(
      adjustmentDay(oldInventoryAdjustment?.date),
      TransactionsLockingGroup.Financial,
    );
  }
}
