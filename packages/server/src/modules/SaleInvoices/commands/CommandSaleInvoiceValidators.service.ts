import { Inject, Injectable } from '@nestjs/common';
import type { Knex } from 'knex';
import { isUndefined, omitBy, pick } from 'lodash';
import { SaleInvoice } from '../models/SaleInvoice';
import { ServiceError } from '@/modules/Items/ServiceError';
import { ERRORS } from '../constants';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { exceedsDocumentAmount } from '@/modules/ob/Fx/document-amount';

/** The invoice attributes its total is computed from. */
const INVOICE_TOTAL_FIELDS = [
  'balance',
  'isInclusiveTax',
  'taxAmountWithheld',
  'discount',
  'discountType',
  'adjustment',
] as const;

@Injectable()
export class CommandSaleInvoiceValidators {
  constructor(
    @Inject(SaleInvoice.name)
    private readonly saleInvoiceModel: TenantModelProxy<typeof SaleInvoice>,
  ) {}

  /**
   * Validates the given invoice is existance.
   * @param {SaleInvoice | undefined} invoice
   */
  public validateInvoiceExistance(invoice: SaleInvoice | undefined) {
    if (!invoice) {
      throw new ServiceError(ERRORS.SALE_INVOICE_NOT_FOUND);
    }
  }

  /**
   * Validate whether sale invoice number unqiue on the storage.
   * @param {string} invoiceNumber -
   * @param {number} notInvoiceId -
   */
  public async validateInvoiceNumberUnique(
    invoiceNumber: string,
    notInvoiceId?: number,
    trx?: Knex.Transaction,
  ) {
    const saleInvoice = await this.saleInvoiceModel()
      .query(trx)
      .findOne('invoice_no', invoiceNumber)
      .onBuild((builder) => {
        if (notInvoiceId) {
          builder.whereNot('id', notInvoiceId);
        }
      });
    if (saleInvoice) {
      throw new ServiceError(ERRORS.INVOICE_NUMBER_NOT_UNIQUE);
    }
  }

  /**
   * Evenbooks: an edit must not take the invoice's total below what is already
   * settled (payments, applied credits and write-offs), or below zero. The total includes the discount, adjustment and tax.
   * @param {Partial<SaleInvoice>} invoice - Invoice attributes, as built from the DTO.
   * @param {SaleInvoice} oldInvoice - The saved invoice.
   */
  public validateInvoiceTotalCoversPayment(
    invoice: Partial<SaleInvoice>,
    oldInvoice: SaleInvoice,
  ) {
    // The edit keeps the saved value of the fields it doesn't send.
    const total = this.getInvoiceTotal({
      ...pick(oldInvoice, INVOICE_TOTAL_FIELDS),
      ...omitBy(pick(invoice, INVOICE_TOTAL_FIELDS), isUndefined),
    });

    if (
      exceedsDocumentAmount(
        oldInvoice.balanceAmount,
        total,
        invoice.currencyCode,
      )
    ) {
      throw new ServiceError(ERRORS.INVOICE_AMOUNT_SMALLER_THAN_PAYMENT_AMOUNT);
    }
  }

  /**
   * Evenbooks: negative lines, a discount or an adjustment must not take a new
   * invoice's total below zero; money owed to the customer is a credit note.
   * @param {Partial<SaleInvoice>} invoice - Invoice attributes, as built from the DTO.
   */
  public validateInvoiceTotalNotNegative(invoice: Partial<SaleInvoice>) {
    const total = this.getInvoiceTotal(invoice);

    // Compared in whole cents, so float noise around zero is not refused.
    if (Math.round(total * 100) < 0) {
      throw new ServiceError(ERRORS.INVOICE_AMOUNT_SMALLER_THAN_PAYMENT_AMOUNT);
    }
  }

  /** The total the model computes from the given invoice attributes. */
  private getInvoiceTotal(invoice: Partial<SaleInvoice>): number {
    return Object.assign(new SaleInvoice(), {
      ...pick(invoice, INVOICE_TOTAL_FIELDS),
      discount: invoice.discount ?? 0,
    }).total;
  }

  /**
   * Validate the invoice number require.
   * @param {ISaleInvoice} saleInvoiceObj
   */
  public validateInvoiceNoRequire(invoiceNo: string) {
    if (!invoiceNo) {
      throw new ServiceError(ERRORS.SALE_INVOICE_NO_IS_REQUIRED);
    }
  }

  /**
   * Validate the given customer has no sales invoices.
   * @param {number} customerId - Customer id.
   */
  public async validateCustomerHasNoInvoices(customerId: number) {
    const invoices = await this.saleInvoiceModel()
      .query()
      .where('customer_id', customerId);

    if (invoices.length > 0) {
      throw new ServiceError(ERRORS.CUSTOMER_HAS_SALES_INVOICES);
    }
  }
}
