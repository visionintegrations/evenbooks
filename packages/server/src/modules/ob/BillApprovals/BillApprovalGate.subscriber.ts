import { Inject, Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Knex } from 'knex';
import * as moment from 'moment';
import { ClsService } from 'nestjs-cls';
import { events } from '@/common/events/events';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { Bill } from '@/modules/Bills/models/Bill';
import { Vendor } from '@/modules/Vendors/models/Vendor';
import { BillDTOTransformer } from '@/modules/Bills/commands/BillDTOTransformer.service';
import {
  BillAction,
  IBillCreatedPayload,
  IBillCreatingPayload,
  IBillEditingPayload,
  IBillOpeningPayload,
} from '@/modules/Bills/Bills.types';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { PurchasesTransactionLockingGuard } from '@/modules/TransactionsLocking/guards/PurchasesTransactionLockingGuard';
import { ServiceError } from '@/modules/Items/ServiceError';
import { ERRORS as BILL_ERRORS } from '@/modules/Bills/Bills.constants';
import {
  OB_RECURRING_PREPARING,
  ObRecurringPreparingPayload,
} from '@/modules/ob/RecurringTransactions/RecurringTransactions.types';
import { billApprovalBypassReason } from './BillApprovals.context';
import { BillApprovalsSettingsService } from './BillApprovalsSettings.service';
import { BillApprovalsService, billTotals } from './BillApprovals.service';
import {
  approvalError,
  assertApprovalAmount,
  BILL_APPROVAL_ERRORS,
  canOpen,
  editDecision,
  needsApproval,
  thresholdMilli,
} from './BillApprovals.rules';

const STRICT = { suppressErrors: false } as const;

/**
 * Evenbooks M7.4b: the bill approval gate. The engine writes a bill's GL in its own subscribers on
 * `onCreated` / `onOpened` / `onEdited`; these handlers run earlier in the same transaction
 * (`onCreating`, `onEditing`, `onOpening`) and throw `BILL_APPROVAL_REQUIRED` when a bill would post
 * without the approval it needs. Imported historical bills (request flag set by the M1 importer)
 * bypass the gate and get a `bypassed` history row with the reason.
 */
@Injectable()
export class BillApprovalGateSubscriber {
  private readonly logger = new Logger(BillApprovalGateSubscriber.name);
  /** Recurring bill DTOs held as drafts because they need approval (submitted on create). */
  private readonly recurringHeld = new WeakMap<
    object,
    { templateId: number; requestedBy: number | null }
  >();

  constructor(
    private readonly cls: ClsService,
    private readonly settings: BillApprovalsSettingsService,
    private readonly approvals: BillApprovalsService,
    private readonly transformer: BillDTOTransformer,
    private readonly purchasesLocking: PurchasesTransactionLockingGuard,
    private readonly authorizationGuard: AuthorizationGuard,
    @Inject(Bill.name)
    private readonly billModel: TenantModelProxy<typeof Bill>,
    @Inject(Vendor.name)
    private readonly vendorModel: TenantModelProxy<typeof Vendor>,
  ) {}

  private bypassReason(): string | null {
    return billApprovalBypassReason();
  }

  /** The bill a DTO would produce (totals only; nothing is saved). */
  private async projected(
    billDTO: IBillCreatingPayload['billDTO'],
    trx: Knex.Transaction | undefined,
    oldBill?: Bill,
  ): Promise<Bill> {
    const vendor = await this.vendorModel()
      .query(trx)
      .findById(billDTO.vendorId)
      .throwIfNotFound();
    const obj = await this.transformer.billDTOToModel(billDTO, vendor, oldBill);
    return this.billModel().fromJson(
      {
        ...obj,
        ...(oldBill ? { id: oldBill.id } : {}),
        exchangeRate: obj.exchangeRate || 1,
        // The DTO may omit these; the column defaults are 0. Without them the model's `total`
        // getter is NaN (subtotal * undefined / 100).
        discount: obj.discount ?? 0,
        adjustment: obj.adjustment ?? 0,
      } as any,
      { skipValidation: true },
    );
  }

  private async actorMayApprove(allowSelf: boolean): Promise<boolean> {
    // Approving your own edit is self-approval.
    if (!allowSelf) return false;
    try {
      const ability = await this.authorizationGuard.getAbilityForUser();
      return !!ability?.can(BillAction.Approve, AbilitySubject.Bill);
    } catch (e) {
      this.logger.warn(`ability lookup failed: ${(e as Error).message}`);
      return false;
    }
  }

  @OnEvent(events.bill.onCreating, STRICT)
  async onCreating({ billDTO, trx }: IBillCreatingPayload) {
    const settings = await this.settings.read(trx);
    if (!settings.enabled) return;
    const bill = await this.projected(billDTO, trx);
    const totals = billTotals(bill, settings.baseCurrency);
    // Checked for drafts too, before anything is saved: an oversized or non-finite total could never
    // be submitted for approval (the history row can't hold it), so it is refused up front.
    assertApprovalAmount(totals.totalMilli, totals.baseTotalMilli);
    if (!billDTO.open || this.bypassReason()) return;
    if (needsApproval(settings, thresholdMilli(totals))) {
      throw approvalError(BILL_APPROVAL_ERRORS.REQUIRED);
    }
  }

  /**
   * B4 recurring bills: a generated bill that would need approval is saved as a draft and submitted
   * (pending) instead of failing the run with `BILL_APPROVAL_REQUIRED` (design: "recurring creates the
   * bill as draft + pending (no error)"). Runs before the engine transforms the DTO.
   */
  @OnEvent(OB_RECURRING_PREPARING, STRICT)
  async onRecurringPreparing({
    txnType,
    template,
    dto,
  }: ObRecurringPreparingPayload) {
    if (txnType !== 'bill' || !dto) return;
    const settings = await this.settings.read();
    if (!settings.enabled) return;
    const bill = await this.projected(dto as any, undefined);
    const totals = billTotals(bill, settings.baseCurrency);
    assertApprovalAmount(totals.totalMilli, totals.baseTotalMilli);
    if (!dto.open || !needsApproval(settings, thresholdMilli(totals))) return;
    dto.open = false;
    this.recurringHeld.set(dto, {
      templateId: template.id,
      requestedBy: template.createdBy ?? null,
    });
  }

  @OnEvent(events.bill.onCreated, STRICT)
  async onCreated({ bill, billDTO, trx }: IBillCreatedPayload) {
    const held = billDTO ? this.recurringHeld.get(billDTO) : undefined;
    if (held && bill && !bill.openedAt) {
      this.recurringHeld.delete(billDTO);
      await this.approvals.append(bill, 'pending', trx, {
        requestedBy: held.requestedBy ?? this.cls.get<number>('userId') ?? null,
        requestedAt: moment().format('YYYY-MM-DD HH:mm:ss'),
        note: `Created by recurring template ${held.templateId}; held for approval.`,
      });
      return;
    }
    const reason = this.bypassReason();
    if (!reason || !bill?.openedAt || !trx) return;
    const settings = await this.settings.read(trx);
    // With approvals on, every bill posted under the import bypass gets an audit row, whatever its
    // amount. Only users who may change the approval settings get the bypass (ImportedBillsService).
    if (!settings.enabled) return;
    const userId = this.cls.get<number>('userId') ?? null;
    const at = moment().format('YYYY-MM-DD HH:mm:ss');
    await this.approvals.append(bill, 'bypassed', trx, {
      requestedBy: userId,
      requestedAt: at,
      decidedBy: userId,
      decidedAt: at,
      note: `${reason} by user ${userId ?? 'unknown'}`.slice(0, 500),
    });
  }

  @OnEvent(events.bill.onEditing, STRICT)
  async onEditing({ oldBill, billDTO, trx }: IBillEditingPayload) {
    const oldOpen = !!oldBill.openedAt;
    let latest = await this.approvals.latest(oldBill.id, trx);
    const actor = this.cls.get<number>('userId') ?? null;
    const at = () => moment().format('YYYY-MM-DD HH:mm:ss');
    // An approval is given for what was submitted: editing a pending bill withdraws the request,
    // whether or not approvals are still on, and the bill must be submitted again.
    if (!oldOpen && latest?.status === 'pending') {
      latest = await this.approvals.append(oldBill, 'withdrawn', trx, {
        requestedBy: latest.requestedBy,
        requestedAt: latest.requestedAt,
        decidedBy: actor,
        decidedAt: at(),
        note: 'Withdrawn because the bill was edited.',
      });
    }
    // Edits never bypass approval (the import bypass applies to bills it creates only).
    const settings = await this.settings.read(trx);
    if (!settings.enabled) return;
    const newOpen = oldOpen || !!billDTO.open;
    const bill = await this.projected(billDTO, trx, oldBill);
    const next = billTotals(bill, settings.baseCurrency);
    assertApprovalAmount(next.totalMilli, next.baseTotalMilli);
    const decision = editDecision(settings, {
      oldOpen,
      newOpen,
      old: billTotals(oldBill, settings.baseCurrency),
      next,
      latest,
      actorMayApprove:
        oldOpen && (await this.actorMayApprove(settings.allowSelfApproval)),
    });
    if (decision === 'require') {
      throw approvalError(BILL_APPROVAL_ERRORS.REQUIRED);
    }
    if (decision === 'auto-approve') {
      const now = at();
      await this.approvals.append(bill, 'approved', trx, {
        requestedBy: actor,
        requestedAt: now,
        decidedBy: actor,
        decidedAt: now,
        note: 'Approved when the posted bill was edited (amount, vendor or currency).',
      });
    }
  }

  @OnEvent(events.bill.onOpening, STRICT)
  async onOpening({ oldBill, trx }: IBillOpeningPayload) {
    // Upstream OpenBill reads `oldBill` before its transaction and without a lock, so a concurrent
    // edit (PUT raising the amount) can commit in between. Re-read the bill row locked inside the
    // transaction and gate on that, never on the stale read.
    const bill = await this.billModel()
      .query(trx)
      .findById(oldBill.id)
      .forUpdate();
    if (!bill) throw new ServiceError(BILL_ERRORS.BILL_NOT_FOUND);
    if (bill.openedAt) throw new ServiceError(BILL_ERRORS.BILL_ALREADY_OPEN);
    // Closed-period rule: upstream does not check the lock when a draft is opened.
    await this.purchasesLocking.transactionLockingGuard(bill.billDate);
    const settings = await this.settings.read(trx);
    if (!settings.enabled) return;
    const latest = await this.approvals.latest(bill.id, trx);
    if (
      !canOpen(settings, {
        ...billTotals(bill, settings.baseCurrency),
        latest,
      })
    ) {
      throw approvalError(BILL_APPROVAL_ERRORS.REQUIRED);
    }
  }
}
