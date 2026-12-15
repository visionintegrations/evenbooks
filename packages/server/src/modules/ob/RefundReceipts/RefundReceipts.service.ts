import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { Knex } from 'knex';
import * as moment from 'moment';
import { ServiceError } from '@/modules/Items/ServiceError';
import { UnitOfWork } from '@/modules/Tenancy/TenancyDB/UnitOfWork.service';
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { CreditNote } from '@/modules/CreditNotes/models/CreditNote';
import { CreateCreditNoteService } from '@/modules/CreditNotes/commands/CreateCreditNote.service';
import { CreateCreditNoteDto } from '@/modules/CreditNotes/dtos/CreditNote.dto';
import { CreateRefundCreditNoteService } from '@/modules/CreditNoteRefunds/commands/CreateRefundCreditNote.service';
import { CreditNoteRefundDto } from '@/modules/CreditNoteRefunds/dto/CreditNoteRefund.dto';
import { VoidDocumentService } from '@/modules/ob/Void/VoidDocument.service';
import { VOID_DOCUMENTS_BY_TYPE } from '@/modules/ob/Void/VoidDocuments.registry';
import {
  isRefundAccount,
  REFUND_ACCOUNT_INVALID,
  REFUND_ACCOUNT_INVALID_MESSAGE,
} from '@/modules/ob/Refunds/RefundAccountGuard.subscriber';
import { PaymentDetailsService } from './PaymentDetails.service';
import {
  CreateRefundReceiptDto,
  EDITABLE_REFUND_RECEIPT_FIELDS,
  EditRefundReceiptDto,
  RefundReceiptsQueryDto,
} from './dtos/RefundReceipt.dto';

export const REFUND_RECEIPT_NOT_FOUND = 'REFUND_RECEIPT_NOT_FOUND';
export const REFUND_RECEIPT_VOIDED = 'REFUND_RECEIPT_VOIDED';
export const REFUND_RECEIPT_FIELD_READ_ONLY = 'REFUND_RECEIPT_FIELD_READ_ONLY';
export const REFUND_RECEIPT_ZERO_TOTAL = 'REFUND_RECEIPT_ZERO_TOTAL';

const ymd = (d: unknown) => moment(d as any).format('YYYY-MM-DD');

/**
 * Evenbooks P4b (D2-D4): a refund receipt is one open credit note plus one full refund of it,
 * created, changed (text only) and voided together in one transaction. Net GL: the credit note
 * takes income and tax back against A/R, the refund pays A/R out of the bank; A/R nets to zero.
 */
@Injectable()
export class RefundReceiptsService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly cls: ClsService,
    private readonly createCreditNote: CreateCreditNoteService,
    private readonly createRefund: CreateRefundCreditNoteService,
    private readonly voids: VoidDocumentService,
    private readonly paymentDetails: PaymentDetailsService,

    @Inject(TENANCY_DB_CONNECTION)
    private readonly tenantKnex: () => Knex,

    @Inject(CreditNote.name)
    private readonly creditNoteModel: TenantModelProxy<typeof CreditNote>,
  ) {}

  /** Creates the credit note, refunds its whole posted total and links both, or nothing. */
  public async create(
    dto: CreateRefundReceiptDto,
    outerTrx?: Knex.Transaction,
  ) {
    return this.uow.withTransaction(async (trx) => {
      const account = await trx('accounts')
        .where('id', dto.refundAccountId)
        .first('id', 'accountType', 'slug');
      if (!isRefundAccount(account)) {
        throw new ServiceError(
          REFUND_ACCOUNT_INVALID,
          REFUND_ACCOUNT_INVALID_MESSAGE,
        );
      }
      const { refundAccountId, paymentMethod, checkNumber, ...creditNoteDto } =
        dto;
      const created = await this.createCreditNote.creditCreditNote(
        { ...creditNoteDto, open: true } as CreateCreditNoteDto,
        trx,
      );
      // The posted total (D9) is what the credit took off A/R: refund all of it.
      const creditNote = await this.creditNoteModel()
        .query(trx)
        .findById(created.id)
        .forUpdate()
        .throwIfNotFound();
      const amount = creditNote.creditsRemaining;
      if (!(amount > 0)) {
        throw new ServiceError(
          REFUND_RECEIPT_ZERO_TOTAL,
          'A refund receipt needs a total above zero.',
        );
      }
      const refund = await this.createRefund.createCreditNoteRefund(
        creditNote.id,
        {
          fromAccountId: refundAccountId,
          amount,
          exchangeRate: Number(creditNote.exchangeRate) || 1,
          referenceNo: checkNumber || creditNote.creditNoteNumber || undefined,
          description: 'Refund receipt',
          date: creditNote.creditNoteDate,
          branchId: creditNote.branchId ?? undefined,
        } as CreditNoteRefundDto,
        trx,
      );
      const now = new Date();
      const [id] = await trx('ob_refund_receipts').insert({
        credit_note_id: creditNote.id,
        refund_credit_note_id: refund.id,
        customer_id: creditNote.customerId,
        refund_account_id: refundAccountId,
        amount,
        date: ymd(creditNote.creditNoteDate),
        created_by: this.cls.get('userId') ?? null,
        created_at: now,
        updated_at: now,
      });
      if (paymentMethod || checkNumber) {
        await this.paymentDetails.put(
          'refund_receipt',
          id,
          { paymentMethod, checkNumber },
          trx,
        );
      }
      return this.get(id, trx);
    }, outerTrx);
  }

  public async list(query: RefundReceiptsQueryDto) {
    const q = this.tenantKnex()('ob_refund_receipts as r')
      .leftJoin('credit_notes as c', 'c.id', 'r.credit_note_id')
      .leftJoin('contacts as k', 'k.id', 'r.customer_id')
      .select(
        'r.*',
        'c.credit_note_number as creditNoteNumber',
        // M8-FX fx-3b: the currency and rate of the refund (the credit note's).
        'c.currency_code as creditNoteCurrencyCode',
        'c.exchange_rate as creditNoteExchangeRate',
        'k.display_name as customerName',
      )
      .orderBy([
        { column: 'r.date', order: 'desc' },
        { column: 'r.id', order: 'desc' },
      ]);
    if (query.customerId) q.where('r.customer_id', query.customerId);
    if (query.fromDate) q.where('r.date', '>=', ymd(query.fromDate));
    if (query.toDate) q.where('r.date', '<=', ymd(query.toDate));
    if (!query.includeVoided) q.whereNull('r.voided_at');
    const rows = await q;
    return {
      data: rows.map((r: any) => ({
        id: r.id,
        refundReceiptNumber: r.creditNoteNumber,
        creditNoteId: r.creditNoteId,
        refundCreditNoteId: r.refundCreditNoteId,
        customerId: r.customerId,
        customerName: r.customerName,
        refundAccountId: r.refundAccountId,
        amount: Number(r.amount),
        currencyCode: r.creditNoteCurrencyCode ?? null,
        exchangeRate: Number(r.creditNoteExchangeRate) || 1,
        date: ymd(r.date),
        voided: !!r.voidedAt,
      })),
    };
  }

  public async get(id: number, trx?: Knex.Transaction) {
    const knex = trx ?? this.tenantKnex();
    const row = await knex('ob_refund_receipts').where('id', id).first();
    if (!row) {
      throw new ServiceError(
        REFUND_RECEIPT_NOT_FOUND,
        'The refund receipt was not found.',
        null,
        HttpStatus.NOT_FOUND,
      );
    }
    const creditNote = await this.creditNoteModel()
      .query(trx)
      .findById(row.creditNoteId)
      .withGraphFetched('entries');
    const refund = await knex('refund_credit_note_transactions')
      .where('id', row.refundCreditNoteId)
      .first('id', 'referenceNo', 'fromAccountId', 'date', 'amount');
    const details = await this.paymentDetails.get('refund_receipt', id, trx);
    return {
      id: row.id,
      refundReceiptNumber: creditNote?.creditNoteNumber ?? null,
      creditNoteId: row.creditNoteId,
      refundCreditNoteId: row.refundCreditNoteId,
      customerId: row.customerId,
      refundAccountId: row.refundAccountId,
      date: ymd(row.date),
      amount: Number(row.amount),
      referenceNo: refund?.referenceNo ?? null,
      note: (creditNote as any)?.note ?? null,
      termsConditions: (creditNote as any)?.termsConditions ?? null,
      branchId: creditNote?.branchId ?? null,
      currencyCode: creditNote?.currencyCode ?? null,
      exchangeRate: creditNote ? Number(creditNote.exchangeRate) || 1 : 1,
      subtotal: creditNote ? Number(creditNote.amount) : 0,
      discount: creditNote?.discount ?? null,
      discountType: creditNote?.discountType ?? null,
      adjustment: creditNote?.adjustment ?? null,
      isInclusiveTax: !!creditNote?.isInclusiveTax,
      taxAmountWithheld: creditNote ? Number(creditNote.taxAmountWithheld) : 0,
      total: creditNote ? creditNote.total : 0,
      entries: creditNote?.entries ?? [],
      paymentMethod: details.paymentMethod,
      checkNumber: details.checkNumber,
      voided: !!row.voidedAt,
      voidedAt: row.voidedAt ?? null,
      voidReason: row.voidReason ?? null,
    };
  }

  /**
   * Changes text only (D3): the credit note's message and memo, the refund's reference no. and
   * the payment details, written directly so no credit-note edit event fires. Any other field
   * (money, date, lines, accounts) is refused.
   */
  public async edit(id: number, dto: EditRefundReceiptDto, bodyKeys: string[]) {
    const readOnly = bodyKeys.filter(
      (k) => !EDITABLE_REFUND_RECEIPT_FIELDS.includes(k),
    );
    if (readOnly.length) {
      throw new ServiceError(
        REFUND_RECEIPT_FIELD_READ_ONLY,
        'To change amounts, void this refund receipt and enter a new one.',
        { fields: readOnly },
      );
    }
    return this.uow.withTransaction(async (trx) => {
      const row = await this.lockLive(id, trx);
      const creditNoteValues: Record<string, unknown> = {};
      if (dto.note !== undefined) creditNoteValues.note = dto.note;
      if (dto.termsConditions !== undefined) {
        creditNoteValues.terms_conditions = dto.termsConditions;
      }
      if (Object.keys(creditNoteValues).length) {
        await trx('credit_notes')
          .where('id', row.creditNoteId)
          .update(creditNoteValues);
      }
      // Create sets the refund's reference no. from the check no., so a new check no. moves it
      // too, unless the same request sets the reference no. itself.
      let referenceNo = dto.referenceNo;
      if (referenceNo === undefined && dto.checkNumber !== undefined) {
        const creditNote = await trx('credit_notes')
          .where('id', row.creditNoteId)
          .first('credit_note_number');
        referenceNo =
          dto.checkNumber ||
          (creditNote?.creditNoteNumber ?? creditNote?.credit_note_number) ||
          null;
      }
      if (referenceNo !== undefined) {
        await trx('refund_credit_note_transactions')
          .where('id', row.refundCreditNoteId)
          .update({ reference_no: referenceNo });
      }
      if (dto.paymentMethod !== undefined || dto.checkNumber !== undefined) {
        await this.paymentDetails.put(
          'refund_receipt',
          id,
          { paymentMethod: dto.paymentMethod, checkNumber: dto.checkNumber },
          trx,
        );
      }
      await trx('ob_refund_receipts')
        .where('id', id)
        .update({ updated_at: new Date() });
      return this.get(id, trx);
    });
  }

  /**
   * Voids both halves in one transaction (D4): mark the receipt voided (releasing the void
   * registry's `dependantRows`), void the refund, then the credit note. Any refusal (closed
   * date, reconciled bank row, filed tax period) rolls the whole void back.
   */
  public async void(id: number, reason?: string | null) {
    return this.uow.withTransaction(async (trx) => {
      const row = await this.lockLive(id, trx);
      await trx('ob_refund_receipts')
        .where('id', id)
        .update({
          voided_at: new Date(),
          voided_by: this.cls.get('userId') ?? null,
          void_reason: reason ?? null,
          updated_at: new Date(),
        });
      await this.voids.voidDocument(
        VOID_DOCUMENTS_BY_TYPE.get('RefundCreditNote')!,
        row.refundCreditNoteId,
        reason,
        trx,
      );
      await this.voids.voidDocument(
        VOID_DOCUMENTS_BY_TYPE.get('CreditNote')!,
        row.creditNoteId,
        reason,
        trx,
      );
      return this.get(id, trx);
    });
  }

  private async lockLive(id: number, trx: Knex.Transaction) {
    const row = await trx('ob_refund_receipts')
      .where('id', id)
      .forUpdate()
      .first();
    if (!row) {
      throw new ServiceError(
        REFUND_RECEIPT_NOT_FOUND,
        'The refund receipt was not found.',
        null,
        HttpStatus.NOT_FOUND,
      );
    }
    if (row.voidedAt) {
      throw new ServiceError(
        REFUND_RECEIPT_VOIDED,
        'This refund receipt is voided.',
      );
    }
    return row;
  }
}
