import { Inject, Injectable, Scope } from '@nestjs/common';
import { isEmpty, groupBy } from 'lodash';
import { Customer } from '@/modules/Customers/models/Customer';
import { SaleInvoice } from '@/modules/SaleInvoices/models/SaleInvoice';
import { ModelObject } from 'objection';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { ARAgingSummaryQueryDto } from './ARAgingSummaryQuery.dto';
import {
  asOfDate,
  openDocumentsAsOf,
  splitByDueDate,
} from '@/modules/ob/Aging/openDocumentsAsOf';

@Injectable({ scope: Scope.REQUEST })
export class ARAgingSummaryRepository {
  @Inject(TenancyContext)
  private tenancyContext: TenancyContext;

  @Inject(Customer.name)
  private customerModel: TenantModelProxy<typeof Customer>;

  @Inject(SaleInvoice.name)
  private saleInvoiceModel: TenantModelProxy<typeof SaleInvoice>;

  /**
   * Filter.
   * @param {ARAgingSummaryQueryDto} filter
   */
  filter: ARAgingSummaryQueryDto;

  /**
   * Base currency.
   * @param {string} baseCurrency
   */
  baseCurrency: string;

  /**
   * Customers.
   * @param {ModelObject<Customer>[]} customers
   */
  customers: ModelObject<Customer>[];

  /**
   * Overdue sale invoices.
   * @param {ModelObject<SaleInvoice>[]} overdueSaleInvoices
   */
  overdueSaleInvoices: ModelObject<SaleInvoice>[];

  /**
   * Current sale invoices.
   * @param {ModelObject<SaleInvoice>[]} currentInvoices
   */
  currentInvoices: ModelObject<SaleInvoice>[];

  /**
   * Current sale invoices by contact id.
   * @param {Record<string, ModelObject<SaleInvoice>[]>} currentInvoicesByContactId
   */
  currentInvoicesByContactId: Record<string, ModelObject<SaleInvoice>[]>;

  /**
   * Overdue sale invoices by contact id.
   * @param {Record<string, ModelObject<SaleInvoice>[]>} overdueInvoicesByContactId
   */
  overdueInvoicesByContactId: Record<string, ModelObject<SaleInvoice>[]>;

  /**
   * Set the filter.
   * @param {ARAgingSummaryQueryDto} filter
   */
  setFilter(filter: ARAgingSummaryQueryDto) {
    this.filter = filter;
  }

  /**
   * Initialize the repository.
   */
  async load() {
    await this.initBaseCurrency();
    await this.initCustomers();
    await this.initOpenInvoices();
  }

  /**
   * Initialize the base currency.
   */
  async initBaseCurrency() {
    const tenantMetadata = await this.tenancyContext.getTenantMetadata();

    this.baseCurrency = tenantMetadata.baseCurrency;
  }

  /**
   * Initialize the customers.
   */
  async initCustomers() {
    // Retrieve all customers from the storage.
    const customers =
      this.filter.customersIds.length > 0
        ? await this.customerModel()
            .query()
            .whereIn('id', this.filter.customersIds)
        : await this.customerModel().query();

    this.customers = customers;
  }

  /**
   * Initialize the invoices open on the report date (Evenbooks: balances as of that date).
   */
  async initOpenInvoices() {
    const asDate = asOfDate(this.filter.asDate);
    const invoices = await openDocumentsAsOf<ModelObject<SaleInvoice>>(
      this.saleInvoiceModel(),
      'invoice',
      asDate,
      (query) => {
        if (!isEmpty(this.filter.branchesIds)) {
          query.modify('filterByBranches', this.filter.branchesIds);
        }
      },
    );
    const { current, overdue } = splitByDueDate(invoices, asDate);

    this.overdueSaleInvoices = overdue;
    this.overdueInvoicesByContactId = groupBy(overdue, 'customerId');
    this.currentInvoices = current;
    this.currentInvoicesByContactId = groupBy(current, 'customerId');
  }
}
