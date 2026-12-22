import { exceedsDocumentAmount } from '@/modules/ob/Fx/document-amount';
import { Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import { defaultTo, isUndefined, omitBy, pick } from 'lodash';
import { ERRORS } from '../Bills.constants';
import { Bill } from '../models/Bill';
import { ServiceError } from '@/modules/Items/ServiceError';
import { BillPaymentEntry } from '@/modules/BillPayments/models/BillPaymentEntry';
import { VendorCreditAppliedBill } from '@/modules/VendorCreditsApplyBills/models/VendorCreditAppliedBill';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { BillEntryDto } from '../dtos/Bill.dto';
import { BillLandedCostsBridge } from '../integrations/BillLandedCostsBridge';

/** The bill attributes its total is computed from. */
const BILL_TOTAL_FIELDS = [
  'amount',
  'isInclusiveTax',
  'taxAmountWithheld',
  'discount',
  'discountType',
  'adjustment',
] as const;

@Injectable()
export class BillsValidators {
  constructor(
    @Inject(Bill.name) private billModel: TenantModelProxy<typeof Bill>,

    @Inject(BillPaymentEntry.name)
    private billPaymentEntryModel: TenantModelProxy<typeof BillPaymentEntry>,

    @Inject(VendorCreditAppliedBill.name)
    private vendorCreditAppliedBillModel: TenantModelProxy<
      typeof VendorCreditAppliedBill
    >,

    private readonly landedCostsBridge: BillLandedCostsBridge,
  ) {}

  /**
   * Validates the bill existance.
   * @param {Bill | undefined | null} bill
   */
  public validateBillExistance(bill: Bill | undefined | null) {
    if (!bill) {
      throw new ServiceError(ERRORS.BILL_NOT_FOUND);
    }
  }

  /**
   * Validates the bill total, with its tax, discount and adjustment, is not
   * smaller than what is already settled: payments and applied vendor credits.
   * @param {Partial<Bill>} bill - Bill attributes, as built from the DTO.
   * @param {Bill} oldBill - The saved bill.
   */
  public validateBillAmountBiggerPaidAmount(
    bill: Partial<Bill>,
    oldBill: Bill,
  ) {
    if (
      exceedsDocumentAmount(
        oldBill.balance,
        this.getBillTotal(bill, oldBill),
        bill.currencyCode,
      )
    ) {
      throw new ServiceError(ERRORS.BILL_AMOUNT_SMALLER_THAN_PAID_AMOUNT);
    }
  }

  /**
   * The total of a bill that is built from the DTO and not saved yet. An edit
   * keeps the saved value of the fields it doesn't send.
   */
  private getBillTotal(bill: Partial<Bill>, oldBill?: Bill): number {
    const fields = {
      ...pick(oldBill, BILL_TOTAL_FIELDS),
      ...omitBy(pick(bill, BILL_TOTAL_FIELDS), isUndefined),
    } as Partial<Bill>;

    return Object.assign(new Bill(), {
      ...fields,
      discount: defaultTo(fields.discount, 0),
    }).total;
  }

  /**
   * Evenbooks: negative lines, a discount or an adjustment must not take the
   * bill total below zero; money owed back by the vendor is a vendor credit.
   * @param {Partial<Bill>} bill - Bill attributes, as built from the DTO.
   * @param {Bill} oldBill - The saved bill, on an edit.
   */
  public validateBillTotalNotNegative(bill: Partial<Bill>, oldBill?: Bill) {
    const total = this.getBillTotal(bill, oldBill);

    // Compared in whole cents, so float noise around zero is not refused.
    if (Math.round(total * 100) < 0) {
      throw new ServiceError(
        ERRORS.BILL_TOTAL_NEGATIVE,
        'The bill total cannot be below zero. Use a vendor credit instead.',
      );
    }
  }

  /**
   * Validates the vendor has no other bill with the given number. Two vendors
   * may use the same number, and a bill without a number never clashes.
   * @param {number} vendorId - Vendor id.
   * @param {string} billNumber - Bill number.
   * @param {number} notBillId - The bill that is edited.
   * @param {Knex.Transaction} trx
   */
  public async validateBillNumberExists(
    vendorId: number,
    billNumber?: string | number,
    notBillId?: number,
    trx?: Knex.Transaction,
  ) {
    if (!billNumber) return;

    // An Excel numeric cell arrives as a number; MySQL then compares the column
    // as a number and 1001 would clash with "1001-A".
    const billNumberText = String(billNumber);

    const foundBills = await this.billModel()
      .query(trx)
      .where('vendor_id', vendorId)
      .where('bill_number', billNumberText)
      .onBuild((builder) => {
        if (notBillId) {
          builder.whereNot('id', notBillId);
        }
      });

    if (foundBills.length > 0) {
      throw new ServiceError(
        ERRORS.BILL_NUMBER_EXISTS,
        'The bill number is not unique.',
      );
    }
  }

  /**
   * Validate the bill has no payment entries.
   * @param {number} billId - Bill id.
   * @param {Knex.Transaction} trx
   */
  public async validateBillHasNoEntries(
    billId: number,
    trx?: Knex.Transaction,
  ) {
    // Retrieve the bill associate payment made entries.
    const entries = await this.billPaymentEntryModel()
      .query(trx)
      .where('bill_id', billId);

    if (entries.length > 0) {
      throw new ServiceError(ERRORS.BILL_HAS_ASSOCIATED_PAYMENT_ENTRIES);
    }
    return entries;
  }

  /**
   * Validate the bill number require.
   * @param {string} billNo -
   */
  public validateBillNoRequire(billNo: string) {
    if (!billNo) {
      throw new ServiceError(ERRORS.BILL_NO_IS_REQUIRED);
    }
  }

  /**
   * Validate bill transaction has no associated allocated landed cost transactions.
   * @param {number} billId
   * @param {Knex.Transaction} trx
   */
  public async validateBillHasNoLandedCost(
    billId: number,
    trx?: Knex.Transaction,
  ) {
    await this.landedCostsBridge.validateBillHasNoLandedCosts(billId, trx);
  }

  /**
   * Validate transaction entries that have landed cost type should not be
   * inventory items.
   * @param {IItemEntryDTO[]} newEntriesDTO -
   */
  public async validateCostEntriesShouldBeInventoryItems(
    newEntriesDTO: BillEntryDto[],
  ) {
    await this.landedCostsBridge.validateBillEntries(newEntriesDTO);
  }

  /**
   *
   * @param {number} billId
   */
  public validateBillHasNoAppliedToCredit = async (
    billId: number,
    trx?: Knex.Transaction,
  ) => {
    const appliedTransactions = await this.vendorCreditAppliedBillModel()
      .query(trx)
      .where('billId', billId);

    if (appliedTransactions.length > 0) {
      throw new ServiceError(ERRORS.BILL_HAS_APPLIED_TO_VENDOR_CREDIT);
    }
  };

  /**
   * Validate the given vendor has no associated bills transactions.
   * @param {number} vendorId - Vendor id.
   */
  public async validateVendorHasNoBills(vendorId: number) {
    const bills = await this.billModel().query().where('vendor_id', vendorId);

    if (bills.length > 0) {
      throw new ServiceError(ERRORS.VENDOR_HAS_BILLS);
    }
  }
}
