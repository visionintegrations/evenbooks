import { Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import * as moment from 'moment';
import { ClsService } from 'nestjs-cls';
import { UnitOfWork } from '@/modules/Tenancy/TenancyDB/UnitOfWork.service';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { Bill } from '@/modules/Bills/models/Bill';
import { OpenBillService } from '@/modules/Bills/commands/OpenBill.service';
import { AuditLog } from '@/modules/EE/AuditLogs/models/AuditLog.model';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { ObBillApproval } from './models/ObBillApproval.model';
import { BillApprovalsSettingsService } from './BillApprovalsSettings.service';
import {
  approvalError,
  baseMilli,
  BILL_APPROVAL_ERRORS,
  BillApprovalStatus,
  BillScope,
  assertApprovalAmount,
  matchesPending,
  isSelfApproval,
  milliToDecimal,
  needsApproval,
  thresholdMilli,
  toMilli,
} from './BillApprovals.rules';

const now = () => moment().format('YYYY-MM-DD HH:mm:ss');

/**
 * A bill's approval scope: totals in thousandths, vendor and currency. A total that is not a finite
 * number fails closed: it reads as larger than any threshold or approved amount, so the bill needs
 * (re-)approval rather than slipping through as 0. The exchange rate is client-supplied (upstream
 * only checks it is positive), so a bill in the org's base currency is converted at rate 1.
 */
export const billTotals = (
  bill: Bill,
  baseCurrency?: string | null,
): BillScope => {
  const finite = Number.isFinite(Number(bill.total));
  const inBase =
    !!baseCurrency &&
    (!bill.currencyCode || bill.currencyCode === baseCurrency);
  return {
    totalMilli: finite ? toMilli(bill.total) : Number.MAX_SAFE_INTEGER,
    baseTotalMilli: finite
      ? baseMilli(bill.total, inBase ? 1 : bill.exchangeRate)
      : Number.MAX_SAFE_INTEGER,
    vendorId: bill.vendorId ?? null,
    currencyCode: bill.currencyCode ?? null,
  };
};

/**
 * Evenbooks M7.4b: bill approval commands and queries. Every command locks the bill row
 * (`SELECT ... FOR UPDATE`) first, so concurrent calls on one bill run one after another and the
 * append-only history stays consistent. Approving opens the bill through the engine's
 * OpenBillService in the same transaction (GL by the engine's own subscriber).
 */
@Injectable()
export class BillApprovalsService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly cls: ClsService,
    private readonly settings: BillApprovalsSettingsService,
    private readonly openBillService: OpenBillService,
    @Inject(Bill.name)
    private readonly billModel: TenantModelProxy<typeof Bill>,
    @Inject(ObBillApproval.name)
    private readonly approvalModel: TenantModelProxy<typeof ObBillApproval>,
    @Inject(AuditLog.name)
    private readonly auditLogModel: TenantModelProxy<typeof AuditLog>,
  ) {}

  /**
   * Who originally created the bill. `bills.user_id` holds the LAST editor (the engine rewrites it on
   * every save), so the creator comes from the bill's first `created` audit-log row, written in the
   * same transaction as the bill. Null for bills created before audit logging.
   */
  async creatorOf(
    billId: number,
    trx?: Knex.Transaction,
  ): Promise<number | null> {
    const row = await this.auditLogModel()
      .query(trx)
      .where({
        subject: AbilitySubject.Bill,
        subjectId: billId,
        action: 'created',
      })
      .orderBy('id', 'asc')
      .first();
    return row?.userId ?? null;
  }

  private actorId(): number | null {
    return this.cls.get<number>('userId') ?? null;
  }

  async latest(
    billId: number,
    trx?: Knex.Transaction,
  ): Promise<ObBillApproval | undefined> {
    return this.approvalModel()
      .query(trx)
      .where('billId', billId)
      .orderBy('id', 'desc')
      .first();
  }

  /** Appends one history row for the bill at its current totals. */
  async append(
    bill: Bill,
    status: BillApprovalStatus,
    trx: Knex.Transaction,
    extra: Partial<ObBillApproval> = {},
  ): Promise<ObBillApproval> {
    const { baseCurrency } = await this.settings.read(trx);
    const { totalMilli, baseTotalMilli } = billTotals(bill, baseCurrency);
    // billTotals fails closed with MAX_SAFE_INTEGER for a non-finite total; that (or any amount
    // beyond DECIMAL(13,3)) would overflow the row and surface as a 500. Refuse it, before any write.
    assertApprovalAmount(totalMilli, baseTotalMilli);
    return this.approvalModel()
      .query(trx)
      .insertAndFetch({
        billId: bill.id,
        vendorId: bill.vendorId ?? null,
        status,
        amount: milliToDecimal(totalMilli),
        currencyCode: bill.currencyCode ?? null,
        baseAmount: milliToDecimal(baseTotalMilli),
        ...extra,
      } as Partial<ObBillApproval>);
  }

  private async lockBill(billId: number, trx: Knex.Transaction) {
    return this.billModel()
      .query(trx)
      .findById(billId)
      .forUpdate()
      .throwIfNotFound();
  }

  private async state(billId: number, trx?: Knex.Transaction) {
    const bill = await this.billModel()
      .query(trx)
      .findById(billId)
      .throwIfNotFound();
    const settings = await this.settings.read(trx);
    const latest = await this.latest(billId, trx);
    return {
      billId,
      opened: !!bill.openedAt,
      status: latest?.status ?? null,
      requiresApproval:
        !bill.openedAt &&
        needsApproval(
          settings,
          thresholdMilli(billTotals(bill, settings.baseCurrency)),
        ),
      latest: latest ?? null,
    };
  }

  /** Approval state and full history of one bill (oldest first). */
  async history(billId: number) {
    const state = await this.state(billId);
    const rows = await this.approvalModel()
      .query()
      .where('billId', billId)
      .orderBy('id', 'asc');
    return { ...state, history: rows };
  }

  /** The latest approval row per bill (optionally of one status), with bill details. */
  async list(status?: string) {
    const latestIds = this.approvalModel().query().max('id').groupBy('billId');
    const query = this.approvalModel()
      .query()
      .alias('a')
      .select(
        'a.*',
        'b.billNumber',
        'b.billDate',
        'b.dueDate',
        'b.openedAt',
        'c.displayName as vendorName',
      )
      .join('bills as b', 'b.id', 'a.billId')
      .leftJoin('contacts as c', 'c.id', 'b.vendorId')
      .whereIn('a.id', latestIds)
      .orderBy('a.id', 'desc')
      .limit(1000);
    if (status) query.where('a.status', status);
    const rows = await query;
    return { data: rows };
  }

  async submit(billId: number) {
    return this.uow.withTransaction(async (trx) => {
      const bill = await this.lockBill(billId, trx);
      if (bill.openedAt) throw approvalError(BILL_APPROVAL_ERRORS.NOT_DRAFT);
      const latest = await this.latest(billId, trx);
      if (latest?.status !== 'pending') {
        await this.append(bill, 'pending', trx, {
          requestedBy: this.actorId(),
          requestedAt: now(),
        });
      }
      return this.state(billId, trx);
    });
  }

  /**
   * Approve and post. Idempotent: a repeat on an approved, open bill returns its state and posts
   * nothing (double-click, concurrent approvers).
   */
  async approve(billId: number, note?: string) {
    return this.uow.withTransaction(async (trx) => {
      const bill = await this.lockBill(billId, trx);
      const latest = await this.latest(billId, trx);
      if (bill.openedAt) {
        if (latest?.status === 'approved') {
          return { ...(await this.state(billId, trx)), alreadyApproved: true };
        }
        throw approvalError(BILL_APPROVAL_ERRORS.NOT_DRAFT);
      }
      if (latest?.status !== 'pending') {
        throw approvalError(BILL_APPROVAL_ERRORS.NOT_PENDING);
      }
      const settings = await this.settings.read(trx);
      // The approval is bound to what was submitted: refuse if the bill no longer matches it.
      if (!matchesPending(latest, billTotals(bill, settings.baseCurrency))) {
        throw approvalError(BILL_APPROVAL_ERRORS.STALE);
      }
      const actor = this.actorId();
      if (
        !settings.allowSelfApproval &&
        isSelfApproval(
          actor,
          bill.userId,
          latest.requestedBy,
          await this.creatorOf(billId, trx),
        )
      ) {
        throw approvalError(BILL_APPROVAL_ERRORS.SELF_FORBIDDEN);
      }
      await this.append(bill, 'approved', trx, {
        requestedBy: latest.requestedBy,
        requestedAt: latest.requestedAt,
        decidedBy: actor,
        decidedAt: now(),
        note: note?.trim() || null,
      });
      // Posts the bill: the gate (bill.onOpening) sees the approved row and runs the closing guard.
      await this.openBillService.openBill(billId, trx);
      return { ...(await this.state(billId, trx)), alreadyApproved: false };
    });
  }

  async reject(billId: number, note: string) {
    if (!note?.trim()) throw approvalError(BILL_APPROVAL_ERRORS.NOTE_REQUIRED);
    return this.uow.withTransaction(async (trx) => {
      const bill = await this.lockBill(billId, trx);
      const latest = await this.latest(billId, trx);
      if (bill.openedAt || latest?.status !== 'pending') {
        throw approvalError(BILL_APPROVAL_ERRORS.NOT_PENDING);
      }
      await this.append(bill, 'rejected', trx, {
        requestedBy: latest.requestedBy,
        requestedAt: latest.requestedAt,
        decidedBy: this.actorId(),
        decidedAt: now(),
        note: note.trim(),
      });
      return this.state(billId, trx);
    });
  }

  async withdraw(billId: number) {
    return this.uow.withTransaction(async (trx) => {
      const bill = await this.lockBill(billId, trx);
      const latest = await this.latest(billId, trx);
      if (bill.openedAt || latest?.status !== 'pending') {
        throw approvalError(BILL_APPROVAL_ERRORS.NOT_PENDING);
      }
      await this.append(bill, 'withdrawn', trx, {
        requestedBy: latest.requestedBy,
        requestedAt: latest.requestedAt,
        decidedBy: this.actorId(),
        decidedAt: now(),
      });
      return this.state(billId, trx);
    });
  }
}
