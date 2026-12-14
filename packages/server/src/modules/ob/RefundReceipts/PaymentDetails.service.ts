import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import { ServiceError } from '@/modules/Items/ServiceError';
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import {
  PAYMENT_DETAIL_TYPES,
  PaymentDetailsDto,
  PaymentDetailType,
} from './dtos/RefundReceipt.dto';

export const PAYMENT_DETAILS_DOCUMENT_VOIDED =
  'PAYMENT_DETAILS_DOCUMENT_VOIDED';

/** The document table each payment-details type belongs to. */
const DOCUMENT_TABLE: Record<PaymentDetailType, string> = {
  sale_receipt: 'sales_receipts',
  refund_receipt: 'ob_refund_receipts',
};

export interface PaymentDetails {
  referenceType: PaymentDetailType;
  referenceId: number;
  paymentMethod: string | null;
  checkNumber: string | null;
}

/**
 * Evenbooks P4b (D7): payment method and check no. of a sales receipt or refund receipt, in one
 * side table. Informational: nothing here posts to the ledger.
 */
@Injectable()
export class PaymentDetailsService {
  constructor(
    @Inject(TENANCY_DB_CONNECTION)
    private readonly tenantKnex: () => Knex,
  ) {}

  private assertType(type: string): asserts type is PaymentDetailType {
    if (!(PAYMENT_DETAIL_TYPES as readonly string[]).includes(type)) {
      throw new ServiceError(
        'PAYMENT_DETAILS_TYPE_INVALID',
        `Payment details are kept for ${PAYMENT_DETAIL_TYPES.join(', ')} only.`,
      );
    }
  }

  /** A voided refund receipt has `voided_at`; a voided sales receipt has an A1 void record. */
  private async isVoided(
    knex: Knex | Knex.Transaction,
    type: PaymentDetailType,
    id: number,
  ): Promise<boolean> {
    if (type === 'refund_receipt') {
      const row = await knex('ob_refund_receipts')
        .where('id', id)
        .first('voided_at');
      return !!(row?.voidedAt ?? row?.voided_at);
    }
    const voided = await knex('ob_document_voids')
      .where({ document_type: 'SaleReceipt', document_id: id })
      .first('id');
    return !!voided;
  }

  public async get(
    type: string,
    id: number,
    trx?: Knex.Transaction,
  ): Promise<PaymentDetails> {
    this.assertType(type);
    const row = await (trx ?? this.tenantKnex())('ob_document_payment_details')
      .where({ reference_type: type, reference_id: id })
      .first();
    return {
      referenceType: type,
      referenceId: id,
      paymentMethod: row?.paymentMethod ?? null,
      checkNumber: row?.checkNumber ?? null,
    };
  }

  /** Creates or replaces the row; the document must exist. */
  public async put(
    type: string,
    id: number,
    dto: PaymentDetailsDto,
    trx?: Knex.Transaction,
  ): Promise<PaymentDetails> {
    this.assertType(type);
    const knex = trx ?? this.tenantKnex();
    const doc = await knex(DOCUMENT_TABLE[type]).where('id', id).first('id');
    if (!doc) {
      throw new ServiceError(
        'PAYMENT_DETAILS_DOCUMENT_NOT_FOUND',
        'The document was not found.',
        null,
        HttpStatus.NOT_FOUND,
      );
    }
    if (await this.isVoided(knex, type, id)) {
      throw new ServiceError(
        PAYMENT_DETAILS_DOCUMENT_VOIDED,
        'This document is voided, so its payment details cannot change.',
      );
    }
    const values: Record<string, unknown> = {};
    if (dto.paymentMethod !== undefined) {
      values.payment_method = dto.paymentMethod;
    }
    if (dto.checkNumber !== undefined) {
      values.check_number = dto.checkNumber || null;
    }
    const now = new Date();
    // One statement, so two concurrent first writes cannot both insert (unique index).
    await knex('ob_document_payment_details')
      .insert({
        reference_type: type,
        reference_id: id,
        payment_method: null,
        check_number: null,
        ...values,
        created_at: now,
        updated_at: now,
      })
      .onConflict(['reference_type', 'reference_id'])
      .merge({ ...values, updated_at: now });
    return this.get(type, id, trx);
  }
}
