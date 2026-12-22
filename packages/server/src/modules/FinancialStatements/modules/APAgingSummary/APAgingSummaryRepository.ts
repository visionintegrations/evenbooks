import { Inject, Injectable, Scope } from '@nestjs/common';
import { isEmpty, groupBy } from 'lodash';
import { ModelObject } from 'objection';
import { Bill } from '@/modules/Bills/models/Bill';
import { Vendor } from '@/modules/Vendors/models/Vendor';
import {
  AgingLedgerItem,
  UNASSIGNED_CONTACT_ID,
  UNASSIGNED_CONTACT_NAME,
  groupItemsByContact,
  loadAgingLedgerItems,
} from '@/modules/ob/Aging/agingLedgerItems';
import { Account } from '@/modules/Accounts/models/Account.model';
import { AccountTransaction } from '@/modules/Accounts/models/AccountTransaction.model';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { APAgingSummaryQueryDto } from './APAgingSummaryQuery.dto';
import {
  asOfDate,
  openDocumentsAsOf,
  splitByDueDate,
} from '@/modules/ob/Aging/openDocumentsAsOf';

@Injectable({ scope: Scope.REQUEST })
export class APAgingSummaryRepository {
  @Inject(Vendor.name)
  private readonly vendorModel: TenantModelProxy<typeof Vendor>;

  @Inject(Bill.name)
  private readonly billModel: TenantModelProxy<typeof Bill>;

  @Inject(TenancyContext)
  private readonly tenancyContext: TenancyContext;

  @Inject(Account.name)
  private readonly accountModel: TenantModelProxy<typeof Account>;

  @Inject(AccountTransaction.name)
  private readonly accountTransactionModel: TenantModelProxy<
    typeof AccountTransaction
  >;

  /**
   * Evenbooks: open credits, journal lines and other ledger amounts besides the open documents.
   */
  ledgerItemsByContactId: Record<number, AgingLedgerItem[]>;

  /**
   * A/P aging filter.
   * @param {APAgingSummaryQueryDto} filter
   */
  filter: APAgingSummaryQueryDto;

  /**
   * Due bills.
   * @param {Bill[]} dueBills
   */
  dueBills: Bill[];

  /**
   * Due bills by vendor id.
   * @param {Record<string, Bill[]>} dueBillsByVendorId
   */
  dueBillsByVendorId: Record<string, Bill[]>;

  /**
   * Overdue bills.
   * @param {Bill[]} overdueBills - overdue bills.
   */
  overdueBills: ModelObject<Bill>[];

  /**
   * Overdue bills by vendor id.
   * @param {Record<string, Bill[]>} overdueBillsByVendorId - Overdue bills by vendor id.
   */
  overdueBillsByVendorId: Record<string, Array<ModelObject<Bill>>>;

  /**
   * Vendors.
   * @param {Vendor[]} vendors
   */
  vendors: Vendor[];

  /**
   * Base currency.
   * @param {string} baseCurrency
   */
  baseCurrency: string;

  /**
   * Set the filter.
   * @param {APAgingSummaryQueryDto} filter
   */
  setFilter(filter: APAgingSummaryQueryDto) {
    this.filter = filter;
  }

  /**
   * Load the data.
   */
  async load() {
    await this.asyncBaseCurrency();
    await this.asyncVendors();
    await this.asyncOpenBills();
  }

  /**
   * Retrieve the base currency.
   * @returns {Promise<string>}
   */
  async asyncBaseCurrency() {
    const metadata = await this.tenancyContext.getTenantMetadata();

    this.baseCurrency = metadata.baseCurrency;
  }

  /**
   * Retrieve all vendors from the storage.
   */
  async asyncVendors() {
    // Retrieve all vendors from the storage.
    const vendors =
      this.filter.vendorsIds.length > 0
        ? await this.vendorModel().query().whereIn('id', this.filter.vendorsIds)
        : await this.vendorModel().query();

    this.vendors = vendors;
  }

  /**
   * Retrieve the bills open on the report date (Evenbooks: balances as of that date).
   */
  async asyncOpenBills() {
    const asDate = asOfDate(this.filter.asDate);
    const bills = await openDocumentsAsOf<Bill>(
      this.billModel(),
      'bill',
      asDate,
      (query) => {
        if (!isEmpty(this.filter.branchesIds)) {
          query.modify('filterByBranches', this.filter.branchesIds);
        }
      },
    );
    const { current, overdue } = splitByDueDate(bills, asDate);
    await this.initLedgerItems(asDate, bills);

    this.dueBills = current;
    this.dueBillsByVendorId = groupBy(current, 'vendorId');
    this.overdueBills = overdue;
    this.overdueBillsByVendorId = groupBy(overdue, 'vendorId');
  }

  /**
   * Evenbooks: the rest of the A/P ledger, so the report total equals the balance sheet. Amounts
   * without a vendor get a row of their own, unless the report is for chosen vendors.
   */
  private async initLedgerItems(asDate: string, documents: Bill[]) {
    const items = await loadAgingLedgerItems({
      kind: 'bill',
      asOf: asDate,
      documentModel: this.billModel(),
      accountModel: this.accountModel(),
      transactionModel: this.accountTransactionModel(),
      documents,
      branchesIds: this.filter.branchesIds,
    });
    this.ledgerItemsByContactId = groupItemsByContact(items, this.vendors);

    if (
      isEmpty(this.filter.vendorsIds) &&
      this.ledgerItemsByContactId[UNASSIGNED_CONTACT_ID]
    ) {
      this.vendors = [
        ...this.vendors,
        {
          id: UNASSIGNED_CONTACT_ID,
          displayName: UNASSIGNED_CONTACT_NAME,
        } as Vendor,
      ];
    }
  }
}
